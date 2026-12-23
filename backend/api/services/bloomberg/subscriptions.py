"""
Bloomberg EMSX Subscription Engine — extracted from bloomberg_adapter.py.

Manages EMSX order/route subscriptions: background thread, message parsing,
in-memory cache maintenance, cross-enrichment, and DB write-through.

Threading: owns one background thread (emsx-subscription). Uses _data_lock
(threading.RLock) for all cache mutations.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import threading
from datetime import datetime
from typing import Optional, Dict, Any

import blpapi

from schemas import Order, Route

from services.realtime_gateway import realtime_gw

from ._constants import ORDER_FIELDS, ROUTE_FIELDS, STATUS_MAP, SIDE_MAP
from .connection import BloombergConnectionManager
from .._bloomberg_parsing import (
    msg_safe_int, msg_safe_float, msg_safe_str,
    format_strategy_time, derive_currency, derive_exchange,
)

logger = logging.getLogger("main")


def detect_seq_gap(last_seen: int, current: int) -> bool:
    """检测 API_SEQ_NUM 跳号 (S7/037)。

    跳号意味着订阅事件流可能漏事件——缓存与终端状态可能失配。
    纯函数便于离线测试边界（相邻/重复/回退均不算跳号）。
    """
    return current > last_seen + 1


def _prefer_truthy(new_value, cached_value):
    return new_value or cached_value


def _prefer_not_none(new_value, cached_value):
    return new_value if new_value is not None else cached_value


def _prefer_positive(new_value, cached_value):
    return new_value if new_value > 0 else cached_value


def _prefer_when(condition: bool, new_value, cached_value):
    return new_value if condition else cached_value


def _is_present(value) -> bool:
    return value is not None and value != "" and value != 0


class EMSXSubscriptionEngine:
    def __init__(
        self,
        connection: BloombergConnectionManager,
        repo_provider: Any,
    ):
        self._connection = connection
        self._repo_provider = repo_provider

        self._orders: Dict[str, Order] = {}
        self._init_paint_done: bool = False

        self._routes: Dict[str, Route] = {}
        self._route_init_paint_done: bool = False

        self._last_order_api_seq_num: int = 0
        self._last_route_api_seq_num: int = 0

        # 可选订单增强回调（由 adapter 注入），保证 WS 广播带最新行情字段
        self._order_enricher = None

        self._subscription_failed: bool = False
        self._subscription_failed_at: Optional[datetime] = None

        self._sub_thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()

        self._data_lock = threading.RLock()

        # 主事件循环引用 (S4/034)：由 lifespan startup 注入，供订阅线程
        # 把持久化/广播协程调度回主循环；未注入时 dispatch 记 ERROR
        self._main_loop: Optional[asyncio.AbstractEventLoop] = None

        # 缓存重同步回调 (S7/037)：跳号时触发；真实重同步回调由 facade
        # 在实盘连接建立后注册
        self._resync_callbacks: list = []

        # 成交反馈回调 (S9/039)：路由带成交量时触发调度驱动回填切片
        self._fill_callbacks: list = []

        # 影子运行回调（214）：订单/路由事件投递到主循环，供 shadow_run_service 旁路采集
        self._order_callbacks: list = []
        self._route_callbacks: list = []

    def set_main_loop(self, loop: Optional[asyncio.AbstractEventLoop]) -> None:
        """注入主事件循环引用（main.py lifespan startup 中调用）。"""
        self._main_loop = loop

    def _dispatch_to_main_loop(self, coro) -> None:
        """把协程调度到主事件循环执行（订阅线程专用）。

        修复 (S4/034)：原实现逐次调用 asyncio.get_event_loop()，在 blpapi
        回调线程中抛 RuntimeError 后静默 return，DB 写与 WebSocket 广播
        整体丢失且无任何日志。现改用注入的主 loop 引用；未注入或已关闭
        时记 ERROR（不静默），并关闭未消费的协程避免 RuntimeWarning。
        """
        loop = self._main_loop
        if loop is None or loop.is_closed():
            logger.error(
                "Main event loop unavailable — async dispatch skipped "
                "(persistence/broadcast dropped)"
            )
            coro.close()
            return
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        future.add_done_callback(self._log_dispatch_failure)

    @staticmethod
    def _log_dispatch_failure(fut) -> None:
        """协程执行失败可见化：此前 persist/broadcast 异常完全静默。"""
        exc = fut.exception()
        if exc is not None:
            logger.error("Async dispatch failed: %s: %s", type(exc).__name__, exc)

    # ── Public properties (read access for other components) ───────────

    @property
    def orders(self) -> Dict[str, Order]:
        return self._orders

    @property
    def routes(self) -> Dict[str, Route]:
        return self._routes

    @property
    def init_paint_done(self) -> bool:
        return self._init_paint_done

    @init_paint_done.setter
    def init_paint_done(self, value: bool) -> None:
        self._init_paint_done = value

    @property
    def route_init_paint_done(self) -> bool:
        return self._route_init_paint_done

    @route_init_paint_done.setter
    def route_init_paint_done(self, value: bool) -> None:
        self._route_init_paint_done = value

    @property
    def subscription_failed(self) -> bool:
        return self._subscription_failed

    @subscription_failed.setter
    def subscription_failed(self, value: bool) -> None:
        self._subscription_failed = value

    @property
    def subscription_failed_at(self) -> Optional[datetime]:
        return self._subscription_failed_at

    @subscription_failed_at.setter
    def subscription_failed_at(self, value: Optional[datetime]) -> None:
        self._subscription_failed_at = value

    @property
    def data_lock(self) -> threading.RLock:
        return self._data_lock

    @property
    def stop_event(self) -> threading.Event:
        return self._stop_event

    # ── Lifecycle ──────────────────────────────────────────────────────

    def start(self):
        """启动 EMSX 订阅线程（幂等：先停旧的再起新的，线程数恒为 1）。

        历史缺陷：``adapter.connect()`` 的重连路径是 reset→start，只 reset 不清线程，
        而这里每次调用都无条件新建 ``_sub_thread``。每次重连都会多留一个
        ``emsx-subscription`` 线程，多个线程争抢同一 session 的事件、重复消费
        订单/路由推送。与行情富化服务一致，收口为「先 stop 再 start」。
        """
        self.stop()
        if self._sub_thread is not None and self._sub_thread.is_alive():
            # stop 超时（join 5s）说明旧线程卡住：宁可少起一份也不叠加第二份
            logger.warning(
                "EMSX subscription thread still alive after stop — skip duplicate start"
            )
            return
        self._stop_event.clear()
        self._sub_thread = threading.Thread(
            target=self._subscription_loop,
            daemon=True,
            name="emsx-subscription",
        )
        self._sub_thread.start()
        logger.info("Started EMSX subscription thread")

    def stop(self):
        self._stop_event.set()
        if self._sub_thread and self._sub_thread.is_alive():
            self._sub_thread.join(timeout=5)
            if self._sub_thread.is_alive():
                logger.warning("EMSX subscription thread did not stop within timeout")
        if self._sub_thread is not None and not self._sub_thread.is_alive():
            self._sub_thread = None

    def reset(self):
        with self._data_lock:
            self._subscription_failed = False
            self._subscription_failed_at = None
            self._init_paint_done = False
            self._orders = {}
            self._routes = {}
            self._route_init_paint_done = False
            self._last_order_api_seq_num = 0
            self._last_route_api_seq_num = 0

    # ── Subscription loop ──────────────────────────────────────────────

    def _subscription_loop(self):
        try:
            order_fields_str = ",".join(ORDER_FIELDS)
            order_topic = f"{self._connection.active_service_name}/order?fields={order_fields_str}"
            logger.info(f"Subscribing to: {order_topic}")

            route_fields_str = ",".join(ROUTE_FIELDS)
            route_topic = f"{self._connection.active_service_name}/route?fields={route_fields_str}"
            logger.info(f"Subscribing to: {route_topic}")

            order_cid = blpapi.CorrelationId(98)
            route_cid = blpapi.CorrelationId(99)

            session = self._connection.session
            order_sub_list = blpapi.SubscriptionList()
            order_sub_list.add(topic=order_topic, correlationId=order_cid)
            session.subscribe(order_sub_list)

            route_sub_list = blpapi.SubscriptionList()
            route_sub_list.add(topic=route_topic, correlationId=route_cid)
            session.subscribe(route_sub_list)

            while not self._stop_event.is_set():
                event = session.nextEvent(2000)
                if not self._dispatch_subscription_event(event):
                    return

        except Exception as e:
            logger.exception(f"Subscription loop error: {e}")
            self._connection.connected = False

    def _dispatch_subscription_event(self, event) -> bool:
        """分派 EMSX 订阅事件；返回 False 表示循环应退出。"""
        etype = event.eventType()
        if etype == blpapi.Event.SUBSCRIPTION_DATA:
            for msg in event:
                cid = msg.correlationId()
                cid_val = cid.value() if cid else None
                if cid_val == 99:
                    self._process_route_message(msg)
                else:
                    self._process_subscription_message(msg)
        elif etype == blpapi.Event.SUBSCRIPTION_STATUS:
            return self._handle_subscription_status(event)
        elif etype == blpapi.Event.SESSION_STATUS:
            return self._handle_session_status(event)
        elif etype == blpapi.Event.ADMIN:
            self._handle_admin_event(event)
        return True

    def _handle_subscription_status(self, event) -> bool:
        for msg in event:
            mtype = str(msg.messageType())
            if "SubscriptionStarted" in mtype:
                logger.info("EMSX order subscription started")
            elif "SubscriptionFailure" in mtype or "SubscriptionTerminated" in mtype:
                logger.error(f"Subscription issue: {mtype}")
                try:
                    reason = msg.getElement("reason")
                    desc = reason.getElementAsString("description")
                    logger.error(f"Subscription error detail: {desc}")
                except Exception:
                    pass
                self._subscription_failed = True
                self._subscription_failed_at = datetime.now()
                self._connection.connected = False
                logger.warning(
                    f"Subscription failed for {self._connection.active_service_name}, "
                    "will retry with fallback service"
                )
                return False
        return True

    @staticmethod
    def _session_error_detail(msg) -> Optional[str]:
        try:
            if not msg.hasElement("reason"):
                return None
            reason = msg.getElement("reason")
            if reason.hasElement("description"):
                return reason.getElementAsString("description")
            return reason.getValueAsString()
        except Exception:
            return None

    def _handle_session_status(self, event) -> bool:
        for msg in event:
            mtype = str(msg.messageType())
            if "SessionTerminated" not in mtype and "SessionStartupFailure" not in mtype:
                continue
            logger.error(f"Bloomberg session event: {mtype}")
            desc = self._session_error_detail(msg)
            if desc is not None:
                logger.error(f"Session error detail: {desc}")
                self._connection.last_error = desc
            self._connection.connected = False
            return False
        return True

    def _handle_admin_event(self, event) -> None:
        for msg in event:
            mtype = str(msg.messageType())
            if "SlowConsumerWarningCleared" in mtype:
                logger.info("Bloomberg EMSX slow consumer warning cleared")
            elif "SlowConsumerWarning" in mtype:
                logger.warning("Bloomberg EMSX slow consumer warning raised")
            else:
                logger.info(f"Bloomberg EMSX ADMIN event: {mtype}")

    # ── Subscription message processing ────────────────────────────────

    def _process_subscription_message(self, msg):
        try:
            self._track_api_seq_num(msg, "order")

            event_status = self._msg_safe_int(msg, "EVENT_STATUS", -1)
            seq = self._msg_safe_int(msg, "EMSX_SEQUENCE", 0)
            if seq == 0:
                if event_status == 11:
                    self._handle_order_init_paint(control=True)
                return

            seq_key = str(seq)

            if event_status == 8:
                self._handle_order_delete(seq_key)
                return

            if event_status == 11:
                self._handle_order_init_paint(control=False)
                return

            order = self._parse_order_message(msg, seq)
            if not order:
                logger.warning(f"Failed to parse order for seq={seq}, event_status={event_status}")
                return

            with self._data_lock:
                if event_status == 7 and seq_key in self._orders:
                    self._merge_order_update(msg, seq_key, order)
                else:
                    self._store_new_order(
                        seq_key, order, event_status, is_update=event_status == 7,
                    )

            self._finalize_order(seq_key)

        except Exception as e:
            logger.warning(f"Error processing subscription message: {e}")

    def _handle_order_init_paint(self, *, control: bool) -> None:
        with self._data_lock:
            order_count = len(self._orders)
            self._init_paint_done = True
        if control:
            logger.warning(f"INIT_PAINT complete (control msg) — {order_count} orders loaded")
        else:
            logger.warning(f"INIT_PAINT complete — {order_count} orders loaded")

    def _handle_order_delete(self, seq_key: str) -> None:
        deleted_order = None
        with self._data_lock:
            if seq_key in self._orders:
                deleted_order = self._orders[seq_key]
                del self._orders[seq_key]
                logger.debug(f"Deleted order {seq_key}")
        # 向前端广播删除事件，避免 stream store 保留已删除订单
        if deleted_order:
            self._dispatch_to_main_loop(
                realtime_gw.broadcast_order(deleted_order.model_dump(), event_type="delete")
            )

    def _pick_by_field(self, msg, field: str, new_value, cached_value):
        """消息带该字段时用新值，否则保留缓存值。"""
        return new_value if self._msg_safe_str(msg, field) else cached_value

    def _build_merged_order(self, msg, order: Order, cached: Order) -> Order:
        return Order(
            id=cached.id,
            symbol=_prefer_truthy(order.symbol, cached.symbol),
            side=self._pick_by_field(msg, "EMSX_SIDE", order.side, cached.side),
            orderType=self._pick_by_field(msg, "EMSX_ORDER_TYPE", order.orderType, cached.orderType),
            account=_prefer_truthy(order.account, cached.account),
            portfolio=_prefer_truthy(order.portfolio, cached.portfolio),
            trader=_prefer_truthy(order.trader, cached.trader),
            exchange=_prefer_truthy(order.exchange, cached.exchange),
            currency=self._pick_by_field(msg, "EMSX_CURRENCY_PAIR", order.currency, cached.currency),
            createdAt=cached.createdAt,
            status=self._pick_by_field(msg, "EMSX_STATUS", order.status, cached.status),
            quantity=_prefer_positive(order.quantity, cached.quantity),
            filledQuantity=order.filledQuantity,
            remainingQuantity=order.remainingQuantity if order.quantity > 0 else cached.remainingQuantity,
            price=_prefer_not_none(order.price, cached.price),
            stopPrice=_prefer_truthy(order.stopPrice, cached.stopPrice),
            avgPrice=_prefer_truthy(order.avgPrice, cached.avgPrice),
            timeInForce=self._pick_by_field(msg, "EMSX_TIF", order.timeInForce, cached.timeInForce),
            updatedAt=datetime.now().isoformat(),
            notes=_prefer_truthy(order.notes, cached.notes),
            customNote1=_prefer_truthy(order.customNote1, cached.customNote1),
            customNote2=_prefer_truthy(order.customNote2, cached.customNote2),
            customNote3=_prefer_truthy(order.customNote3, cached.customNote3),
            customNote4=_prefer_truthy(order.customNote4, cached.customNote4),
            customNote5=_prefer_truthy(order.customNote5, cached.customNote5),
            traderNotes=_prefer_truthy(order.traderNotes, cached.traderNotes),
            execInstruction=_prefer_truthy(order.execInstruction, cached.execInstruction),
            percentRemain=_prefer_not_none(order.percentRemain, cached.percentRemain),
            percentFilled=_prefer_when(
                order.filledQuantity > 0, order.percentFilled, cached.percentFilled,
            ),
            strategyType=_prefer_truthy(order.strategyType, cached.strategyType),
            strategyPartRate=_prefer_not_none(order.strategyPartRate, cached.strategyPartRate),
            strategyStyle=_prefer_truthy(order.strategyStyle, cached.strategyStyle),
            strategyStartTime=_prefer_truthy(order.strategyStartTime, cached.strategyStartTime),
            strategyEndTime=_prefer_truthy(order.strategyEndTime, cached.strategyEndTime),
            broker=_prefer_truthy(order.broker, cached.broker),
            dayAvgPrice=_prefer_not_none(order.dayAvgPrice, cached.dayAvgPrice),
            arrivalPrice=_prefer_not_none(order.arrivalPrice, cached.arrivalPrice),
            lastPrice=_prefer_not_none(order.lastPrice, cached.lastPrice),
            basketName=_prefer_truthy(order.basketName, cached.basketName),
            basketNum=_prefer_not_none(order.basketNum, cached.basketNum),
            dollarValueUsd=_prefer_not_none(order.dollarValueUsd, cached.dollarValueUsd),
            fxRate=_prefer_not_none(order.fxRate, cached.fxRate),
            isOddLot=_prefer_not_none(order.isOddLot, cached.isOddLot),
            roundLotSize=_prefer_not_none(order.roundLotSize, cached.roundLotSize),
            adv5d=cached.adv5d,
            mktVwap=cached.mktVwap,
            pctChange=cached.pctChange,
        )

    def _merge_order_update(self, msg, seq_key: str, order: Order) -> None:
        cached = self._orders[seq_key]
        merged = self._build_merged_order(msg, order, cached)
        self._orders[seq_key] = merged
        logger.debug(f"Order update (7): {seq_key} {merged.symbol} -> {merged.status}")

    def _store_new_order(
        self, seq_key: str, order: Order, event_status: int, *, is_update: bool,
    ) -> None:
        self._orders[seq_key] = order
        if is_update:
            # 订UPDATE消息包含完整字段，即使缓存中无基础数据也直接入库。
            # 避免因 INIT_PAINT 消息被错过而导致订单永远不进入缓存。
            logger.warning(
                "订单 %s 首次通过 UPDATE 消息入库（INIT_PAINT 消息可能被错过），symbol='%s' status=%s",
                seq_key, order.symbol, order.status,
            )
        elif event_status == 4:
            logger.debug(f"INIT_PAINT order: {seq_key} {order.symbol} {order.side} {order.status}")
            if len(self._orders) <= 3:
                logger.warning(
                    f"INIT_PAINT order #{len(self._orders)}: seq={seq_key} "
                    f"symbol='{order.symbol}' exchange='{order.exchange}' side={order.side}"
                )
        elif event_status == 6:
            logger.debug(f"New order (6): {seq_key} {order.symbol} {order.side} {order.status}")
        self._enrich_routes_with_new_order(order)

    def _finalize_order(self, seq_key: str) -> None:
        # 在 data_lock 内完成读取→增强→写回，避免 get_orders/reset 并发覆盖或把已删除订单写回缓存。
        # data_lock 为 RLock，enricher 读取同一引擎的 routes 缓存可重入。
        with self._data_lock:
            final_order = self._orders.get(seq_key)
            if final_order is None:
                return
            if self._order_enricher is not None:
                try:
                    enriched = self._order_enricher(final_order)
                    if enriched is not None:
                        final_order = enriched
                        self._orders[seq_key] = enriched
                except Exception:
                    logger.warning(
                        "Order enrichment failed for seq=%s, broadcasting raw order",
                        seq_key, exc_info=True,
                    )
        if self._repo_provider and self._repo_provider.is_active:
            self._schedule_persist_order(final_order)
        # 214：影子运行器按订单版本去重，这里无需按 event_status 过滤
        self._notify_order_callbacks(final_order)

    def _process_route_message(self, msg):
        try:
            self._track_api_seq_num(msg, "route")

            event_status = self._msg_safe_int(msg, "EVENT_STATUS", -1)
            seq = self._msg_safe_int(msg, "EMSX_SEQUENCE", 0)
            route_id = self._msg_safe_int(msg, "EMSX_ROUTE_ID", 0)
            if seq == 0 or route_id == 0:
                if event_status == 11:
                    self._handle_route_init_paint()
                return

            route_key = f"{seq}.{route_id}"

            if event_status == 8:
                self._handle_route_delete(route_key)
                return

            if event_status == 11:
                self._handle_route_init_paint()
                return

            route = self._parse_route_message(msg, seq, route_id)
            if route:
                with self._data_lock:
                    if event_status == 7 and route_key in self._routes:
                        self._merge_route_update(msg, route_key, route, seq, route_id)
                    else:
                        self._store_new_route(
                            route_key, route, event_status, is_update=event_status == 7,
                        )
                self._finalize_route(route_key)

        except Exception as e:
            logger.warning(f"Error processing route message: {e}")

    def _handle_route_init_paint(self) -> None:
        with self._data_lock:
            route_count = len(self._routes)
            self._route_init_paint_done = True
        logger.info(f"Route INIT_PAINT complete — {route_count} routes loaded")

    def _handle_route_delete(self, route_key: str) -> None:
        deleted_route = None
        with self._data_lock:
            if route_key in self._routes:
                deleted_route = self._routes[route_key]
                del self._routes[route_key]
                logger.debug(f"Deleted route {route_key}")
        # 向前端广播路由删除事件，保持订单/路由一致性
        if deleted_route:
            self._dispatch_to_main_loop(
                realtime_gw.broadcast_route(deleted_route.model_dump(), event_type="delete")
            )

    def _merge_route_update(
        self, msg, route_key: str, route: Route, seq: int, route_id: int,
    ) -> None:
        cached = self._routes[route_key]
        update_dict = {}
        for field_name in route.model_fields:
            new_val = getattr(route, field_name)
            cached_val = getattr(cached, field_name)
            if _is_present(new_val):
                update_dict[field_name] = new_val
            elif _is_present(cached_val):
                update_dict[field_name] = cached_val

        enrichment_fields = ["ticker", "side", "portfolio", "trader", "traderUuid", "currency", "exchange"]
        for ef in enrichment_fields:
            cached_ef_val = getattr(cached, ef, None)
            if _is_present(cached_ef_val):
                update_dict[ef] = cached_ef_val

        update_dict["id"] = route_key
        update_dict["routeId"] = route_id
        update_dict["sequence"] = seq
        raw_status = self._msg_safe_str(msg, "EMSX_STATUS")
        if raw_status:
            update_dict["status"] = raw_status
        self._routes[route_key] = Route(**update_dict)
        logger.debug(
            f"Route update (7): {route_key} -> {self._routes[route_key].status}, "
            f"enrichment: ticker='{update_dict.get('ticker','')}', "
            f"exchange='{update_dict.get('exchange','')}'"
        )

    def _store_new_route(
        self, route_key: str, route: Route, event_status: int, *, is_update: bool,
    ) -> None:
        self._routes[route_key] = route
        self._enrich_route_from_parent(route_key, route)
        if is_update:
            # Route UPDATE 消息包含完整字段，即使缓存中无基础数据也直接入库
            logger.warning(
                "Route %s 首次通过 UPDATE 消息入库（INIT_PAINT 消息可能被错过），broker='%s' status=%s",
                route_key, route.broker, route.status,
            )
        elif event_status == 4:
            logger.debug(f"INIT_PAINT route: {route_key} {route.broker} {route.status}")
        elif event_status == 6:
            logger.debug(f"New route (6): {route_key} {route.broker} {route.status}")

    def _finalize_route(self, route_key: str) -> None:
        final_route = self._routes.get(route_key)
        if final_route and self._repo_provider and self._repo_provider.is_active:
            self._schedule_persist_route(final_route)
        # 成交反馈接线 (S9/039)：路由带成交量时通知调度驱动回填切片
        if final_route and getattr(final_route, "lastShares", 0):
            self._notify_fill_callbacks(final_route)
        # 214：实际路由事件 → 影子运行器关联
        if final_route:
            self._notify_route_callbacks(final_route)

    # ── Fill callbacks (S9/039) ────────────────────────────────────────

    def register_fill_callback(self, callback) -> None:
        """注册成交回调：callback(route_id, filled_qty) -> coroutine。

        回调经主 loop 调度（订阅线程无 loop）；未命中切片的成交由
        回调实现自行忽略。
        """
        self._fill_callbacks.append(callback)

    def _notify_fill_callbacks(self, route) -> None:
        # 实盘字段验证 (5.4) 结论：lastShares 是**最后一笔**成交量（增量），
        # dayFill 才是**累计**成交——调度回填的切片 filled_quantity 语义为
        # 累计（record_fill 以 dayFill >= planned 判定 FILLED），必须传 dayFill。
        cumulative = getattr(route, "dayFill", 0) or 0
        last_shares = getattr(route, "lastShares", 0) or 0
        route_id = getattr(route, "routeId", None)
        if route_id:
            logger.info(
                f"Fill event observed: route={route_id} dayFill={cumulative!r} "
                f"lastShares={last_shares!r} fill_callbacks={len(self._fill_callbacks)}"
            )
        if not route_id or cumulative <= 0:
            return
        for cb in self._fill_callbacks:
            self._dispatch_to_main_loop(cb(route_id, cumulative))

    # ── Shadow-run callbacks (214 / DL-22) ─────────────────────────────

    def set_order_enricher(self, enricher) -> None:
        """注入同步增强回调：order -> enriched Order（返回 None 表示保持原值）。"""
        self._order_enricher = enricher

    def register_order_callback(self, callback) -> None:
        """注册订单事件回调：callback(order) -> coroutine（影子运行触发）。"""
        self._order_callbacks.append(callback)

    def register_route_callback(self, callback) -> None:
        """注册路由事件回调：callback(route) -> coroutine（实际路由关联）。"""
        self._route_callbacks.append(callback)

    def _notify_order_callbacks(self, order) -> None:
        for callback in self._order_callbacks:
            try:
                self._dispatch_to_main_loop(callback(order))
            except Exception:
                logger.error("Order shadow callback dispatch failed", exc_info=True)

    def _notify_route_callbacks(self, route) -> None:
        for callback in self._route_callbacks:
            try:
                self._dispatch_to_main_loop(callback(route))
            except Exception:
                logger.error("Route shadow callback dispatch failed", exc_info=True)

    # ── Order parsing ──────────────────────────────────────────────────

    def _derive_order_side(self, msg) -> str:
        raw_side = self._msg_safe_str(msg, "EMSX_SIDE") or self._msg_safe_int(msg, "EMSX_SIDE")
        return SIDE_MAP.get(raw_side, "BUY") if raw_side else "BUY"

    def _derive_order_status(self, msg, seq: int) -> str:
        raw_status = self._msg_safe_str(msg, "EMSX_STATUS") or self._msg_safe_int(msg, "EMSX_STATUS")
        raw_status_key = str(raw_status).upper() if isinstance(raw_status, str) else raw_status
        status = STATUS_MAP.get(raw_status_key, None)
        if status is None:
            logger.warning(f"Unmapped EMSX_STATUS '{raw_status}' for seq={seq} — defaulting to NEW")
            return "NEW"
        return status

    def _parse_order_pricing(self, msg):
        """订单类型 / 限价 / 均价 / 止损价 / TIF。"""
        raw_type = self._msg_safe_str(msg, "EMSX_ORDER_TYPE", "LMT").upper()
        order_type_map = {
            "MKT": "MARKET", "MARKET": "MARKET",
            "LMT": "LIMIT",  "LIMIT": "LIMIT",
            "STP": "STOP",   "STOP": "STOP",
            "STPLMT": "STOP_LIMIT",
        }
        order_type = order_type_map.get(raw_type, "LIMIT")

        raw_price = self._msg_safe_float(msg, "EMSX_LIMIT_PRICE")
        price = raw_price if raw_price > 0 else None
        avg_price = self._optional_float(msg, "EMSX_AVG_PRICE")
        stop_price = self._optional_float(msg, "EMSX_STOP_PRICE")

        tif_raw = self._msg_safe_str(msg, "EMSX_TIF", "DAY").upper()
        tif_map = {"DAY": "DAY", "GTC": "GTC", "IOC": "IOC", "FOK": "FOK", "GTX": "GTX", "GTD": "GTD"}
        tif = tif_map.get(tif_raw, "DAY")
        return order_type, price, avg_price, stop_price, tif

    def _derive_order_exchange(self, msg, symbol: str, seq: int) -> str:
        exchange = self._msg_safe_str(msg, "EMSX_EXCHANGE")
        if not exchange and symbol:
            exchange = derive_exchange(symbol)
        logger.info(
            f"Order {seq}: EMSX_EXCHANGE='{self._msg_safe_str(msg, 'EMSX_EXCHANGE')}' "
            f"-> exchange='{exchange}'"
        )
        return exchange

    def _build_created_at(self, msg, fallback: str) -> str:
        """EMSX_DATE/TIME_STAMP → ISO；缺失或非法时沿用 fallback。"""
        emsx_date = self._msg_safe_int(msg, "EMSX_DATE")
        if emsx_date <= 0:
            return fallback
        try:
            y = emsx_date // 10000
            m = (emsx_date % 10000) // 100
            d = emsx_date % 100
            ts = self._msg_safe_int(msg, "EMSX_TIME_STAMP", 0)
            h = ts // 3600
            mn = (ts % 3600) // 60
            s = ts % 60
            return datetime(y, m, d, h, mn, s).isoformat()
        except Exception:
            return fallback

    def _parse_order_message(self, msg, seq: int) -> Optional[Order]:
        try:
            symbol = self._msg_safe_str(msg, "EMSX_TICKER")
            qty = self._msg_safe_int(msg, "EMSX_AMOUNT")
            filled = self._msg_safe_int(msg, "EMSX_FILLED")
            remain = qty - filled

            side = self._derive_order_side(msg)
            status = self._derive_order_status(msg, seq)
            order_type, price, avg_price, stop_price, tif = self._parse_order_pricing(msg)

            account = self._msg_safe_str(msg, "EMSX_ACCOUNT")
            portfolio = self._msg_safe_str(msg, "EMSX_PORT_NAME")
            trader = self._msg_safe_str(msg, "EMSX_TRADER")
            notes = self._msg_safe_str(msg, "EMSX_NOTES") or None
            currency_pair = self._msg_safe_str(msg, "EMSX_CURRENCY_PAIR")
            currency = derive_currency(currency_pair, symbol)
            logger.info(f"Order {seq}: CURRENCY_PAIR='{currency_pair}' ticker='{symbol}' -> currency='{currency}'")
            exchange = self._derive_order_exchange(msg, symbol, seq)

            custom_note1 = self._msg_safe_str(msg, "EMSX_CUSTOM_NOTE1")
            custom_note2 = self._msg_safe_str(msg, "EMSX_CUSTOM_NOTE2")
            custom_note3 = self._msg_safe_str(msg, "EMSX_CUSTOM_NOTE3")
            custom_note4 = self._msg_safe_str(msg, "EMSX_CUSTOM_NOTE4")
            custom_note5 = self._msg_safe_str(msg, "EMSX_CUSTOM_NOTE5")
            trader_notes = self._msg_safe_str(msg, "EMSX_TRADER_NOTES")
            exec_instruction = self._msg_safe_str(msg, "EMSX_EXEC_INSTRUCTION")
            strategy_type = self._msg_safe_str(msg, "EMSX_STRATEGY_TYPE")
            strategy_style = self._msg_safe_str(msg, "EMSX_STRATEGY_STYLE")
            strategy_part_rate_raw = self._msg_safe_float(msg, "EMSX_STRATEGY_PART_RATE1")
            strategy_part_rate = strategy_part_rate_raw if strategy_part_rate_raw > 0 else None
            strategy_start_time_raw = self._msg_safe_int(msg, "EMSX_STRATEGY_START_TIME", 0)
            strategy_start_time = format_strategy_time(strategy_start_time_raw)
            strategy_end_time_raw = self._msg_safe_int(msg, "EMSX_STRATEGY_END_TIME", 0)
            strategy_end_time = format_strategy_time(strategy_end_time_raw)
            percent_remain = self._optional_float(msg, "EMSX_PERCENT_REMAIN")
            broker = self._msg_safe_str(msg, "EMSX_BROKER")
            trader_uuid = self._msg_safe_int(msg, "EMSX_TRAD_UUID", 0)
            day_avg_price = self._optional_float(msg, "EMSX_DAY_AVG_PRICE")
            arrival_price_raw = self._msg_safe_float(msg, "EMSX_ARRIVAL_PRICE")
            arrival_price = arrival_price_raw if arrival_price_raw > 0 else None
            last_price_raw = self._msg_safe_float(msg, "EMSX_LAST_PRICE")
            last_price = last_price_raw if last_price_raw > 0 else None
            # Basket 归属：未挂篮子的订单 EMSX_BASKET_NUM 常回 0，统一归一为 None
            basket_name = self._msg_safe_str(msg, "EMSX_BASKET_NAME")
            basket_num_raw = self._msg_safe_int(msg, "EMSX_BASKET_NUM", 0)
            basket_num = basket_num_raw if basket_num_raw > 0 else None

            pct_filled = round((filled / qty) * 100, 1) if qty > 0 else 0.0
            if any([custom_note1, custom_note2, custom_note3, custom_note4, custom_note5,
                    trader_notes, notes, exec_instruction, strategy_type]):
                logger.debug(
                    f"Order {seq}: STRAT='{strategy_type}' STYLE='{strategy_style}' "
                    f"RATE={strategy_part_rate_raw} TIME={strategy_start_time}-{strategy_end_time} NOTES='{notes}'"
                )

            created_at = self._build_created_at(msg, datetime.now().isoformat())

            return Order(
                id=str(seq),
                symbol=symbol,
                side=side,
                status=status,
                orderType=order_type,
                quantity=qty,
                filledQuantity=filled,
                remainingQuantity=remain,
                price=price,
                stopPrice=stop_price,
                avgPrice=avg_price,
                timeInForce=tif,
                account=account,
                portfolio=portfolio,
                trader=trader,
                createdAt=created_at,
                updatedAt=created_at,
                notes=notes,
                currency=currency,
                exchange=exchange,
                customNote1=custom_note1,
                customNote2=custom_note2,
                customNote3=custom_note3,
                customNote4=custom_note4,
                customNote5=custom_note5,
                traderNotes=trader_notes,
                execInstruction=exec_instruction,
                percentRemain=percent_remain,
                percentFilled=pct_filled,
                strategyType=strategy_type,
                strategyPartRate=strategy_part_rate,
                strategyStyle=strategy_style,
                strategyStartTime=strategy_start_time,
                strategyEndTime=strategy_end_time,
                broker=broker,
                traderUuid=trader_uuid,
                dayAvgPrice=day_avg_price,
                arrivalPrice=arrival_price,
                lastPrice=last_price,
                basketName=basket_name,
                basketNum=basket_num,
            )
        except Exception as e:
            logger.warning(f"Error parsing order message for seq={seq}: {e}")
            return None

    # ── Route parsing ──────────────────────────────────────────────────

    def _optional_float(self, msg, field: str):
        """数值字段：0/缺失归一为 None。"""
        return self._msg_safe_float(msg, field) or None

    def _positive_int_or_none(self, msg, field: str):
        value = self._msg_safe_int(msg, field)
        return value if value > 0 else None

    def _positive_int_str(self, msg, field: str):
        value = self._msg_safe_int(msg, field)
        return str(value) if value > 0 else ""

    def _parse_route_message(self, msg, seq: int, route_id: int) -> Optional[Route]:
        try:
            route_key = f"{seq}.{route_id}"
            status = self._msg_safe_str(msg, "EMSX_STATUS")
            broker = self._msg_safe_str(msg, "EMSX_BROKER")
            amount = self._msg_safe_int(msg, "EMSX_AMOUNT")
            filled = self._msg_safe_int(msg, "EMSX_FILLED")
            working = self._msg_safe_int(msg, "EMSX_WORKING")
            remain_balance = self._msg_safe_int(msg, "EMSX_REMAIN_BALANCE")
            avg_price = self._optional_float(msg, "EMSX_AVG_PRICE")
            limit_price = self._optional_float(msg, "EMSX_LIMIT_PRICE")
            stop_price = self._optional_float(msg, "EMSX_STOP_PRICE")
            last_price = self._optional_float(msg, "EMSX_LAST_PRICE")
            last_shares = self._positive_int_or_none(msg, "EMSX_LAST_SHARES")
            day_avg_price = self._optional_float(msg, "EMSX_DAY_AVG_PRICE")
            day_fill = self._msg_safe_int(msg, "EMSX_DAY_FILL")
            bse_avg_price = self._optional_float(msg, "EMSX_BSE_AVG_PRICE")
            bse_filled = self._msg_safe_int(msg, "EMSX_BSE_FILLED")
            nse_avg_price = self._optional_float(msg, "EMSX_NSE_AVG_PRICE")
            nse_filled = self._msg_safe_int(msg, "EMSX_NSE_FILLED")

            order_type = self._msg_safe_str(msg, "EMSX_ORDER_TYPE")
            tif = self._msg_safe_str(msg, "EMSX_TIF")
            hand_instruction = self._msg_safe_str(msg, "EMSX_HAND_INSTRUCTION")
            exec_instruction = self._msg_safe_str(msg, "EMSX_EXEC_INSTRUCTION")
            notes = self._msg_safe_str(msg, "EMSX_NOTES")

            strategy_type = self._msg_safe_str(msg, "EMSX_STRATEGY_TYPE")
            strategy_style = self._msg_safe_str(msg, "EMSX_STRATEGY_STYLE")
            strategy_part_rate1 = self._optional_float(msg, "EMSX_STRATEGY_PART_RATE1")
            strategy_part_rate2 = self._optional_float(msg, "EMSX_STRATEGY_PART_RATE2")
            strategy_start_time_raw = self._msg_safe_int(msg, "EMSX_STRATEGY_START_TIME", 0)
            strategy_start_time = format_strategy_time(strategy_start_time_raw)
            strategy_end_time_raw = self._msg_safe_int(msg, "EMSX_STRATEGY_END_TIME", 0)
            strategy_end_time = format_strategy_time(strategy_end_time_raw)

            exchange_destination = self._msg_safe_str(msg, "EMSX_EXCHANGE_DESTINATION")
            execute_broker = self._msg_safe_str(msg, "EMSX_EXECUTE_BROKER")
            is_manual_route = self._msg_safe_int(msg, "EMSX_IS_MANUAL_ROUTE")
            route_ref_id = self._msg_safe_str(msg, "EMSX_ROUTE_REF_ID")
            currency_pair = self._msg_safe_str(msg, "EMSX_CURRENCY_PAIR")
            urgency_level = self._msg_safe_str(msg, "EMSX_URGENCY_LEVEL")

            route_create_date = self._positive_int_str(msg, "EMSX_ROUTE_CREATE_DATE")
            route_create_time = self._positive_int_str(msg, "EMSX_ROUTE_CREATE_TIME")
            last_fill_date = self._positive_int_str(msg, "EMSX_LAST_FILL_DATE")
            last_fill_time = self._positive_int_str(msg, "EMSX_LAST_FILL_TIME")
            time_stamp = self._positive_int_str(msg, "EMSX_TIME_STAMP")
            route_last_update_time = self._msg_safe_str(msg, "EMSX_ROUTE_LAST_UPDATE_TIME")

            fill_id = self._msg_safe_int(msg, "EMSX_FILL_ID")
            percent_remain = self._optional_float(msg, "EMSX_PERCENT_REMAIN")

            reason_code = self._msg_safe_str(msg, "EMSX_REASON_CODE")
            reason_desc = self._msg_safe_str(msg, "EMSX_REASON_DESC")
            broker_status = self._msg_safe_str(msg, "EMSX_BROKER_STATUS")

            settle_amount = self._optional_float(msg, "EMSX_SETTLE_AMOUNT")
            settle_date = self._msg_safe_str(msg, "EMSX_SETTLE_DATE")

            comm_rate = self._optional_float(msg, "EMSX_COMM_RATE")
            broker_comm = self._optional_float(msg, "EMSX_BROKER_COMM")
            user_comm_rate = self._optional_float(msg, "EMSX_USER_COMM_RATE")
            user_comm_amount = self._optional_float(msg, "EMSX_USER_COMM_AMOUNT")
            user_fees = self._optional_float(msg, "EMSX_USER_FEES")
            misc_fees = self._optional_float(msg, "EMSX_MISC_FEES")
            user_net_money = self._optional_float(msg, "EMSX_USER_NET_MONEY")
            principal = self._optional_float(msg, "EMSX_PRINCIPAL")
            route_price = self._optional_float(msg, "EMSX_ROUTE_PRICE")

            return Route(
                id=route_key,
                routeId=route_id,
                sequence=seq,
                status=status,
                broker=broker,
                amount=amount,
                filled=filled,
                working=working,
                remainBalance=remain_balance,
                avgPrice=avg_price,
                limitPrice=limit_price,
                stopPrice=stop_price,
                lastPrice=last_price,
                lastShares=last_shares,
                dayAvgPrice=day_avg_price,
                dayFill=day_fill,
                bseAvgPrice=bse_avg_price,
                bseFilled=bse_filled,
                nseAvgPrice=nse_avg_price,
                nseFilled=nse_filled,
                orderType=order_type,
                tif=tif,
                handInstruction=hand_instruction,
                execInstruction=exec_instruction,
                notes=notes,
                strategyType=strategy_type,
                strategyStyle=strategy_style,
                strategyPartRate1=strategy_part_rate1,
                strategyPartRate2=strategy_part_rate2,
                strategyStartTime=strategy_start_time,
                strategyEndTime=strategy_end_time,
                exchangeDestination=exchange_destination,
                executeBroker=execute_broker,
                isManualRoute=is_manual_route,
                routeRefId=route_ref_id,
                currencyPair=currency_pair,
                urgencyLevel=urgency_level,
                routeCreateDate=route_create_date,
                routeCreateTime=route_create_time,
                lastFillDate=last_fill_date,
                lastFillTime=last_fill_time,
                timeStamp=time_stamp,
                routeLastUpdateTime=route_last_update_time,
                fillId=fill_id,
                percentRemain=percent_remain,
                reasonCode=reason_code,
                reasonDesc=reason_desc,
                brokerStatus=broker_status,
                settleAmount=settle_amount,
                settleDate=settle_date,
                commRate=comm_rate,
                brokerComm=broker_comm,
                userCommRate=user_comm_rate,
                userCommAmount=user_comm_amount,
                userFees=user_fees,
                miscFees=misc_fees,
                userNetMoney=user_net_money,
                principal=principal,
                routePrice=route_price,
            )
        except Exception as e:
            logger.warning(f"Error parsing route message for {seq}.{route_id}: {e}")
            return None

    # ── Cross-enrichment (route ↔ order) ──────────────────────────────

    @staticmethod
    def _route_needs_enrichment(route: Route) -> bool:
        return not route.ticker or not route.exchange or not route.side

    @staticmethod
    def _enriched_route_payload(route: Route, parent) -> dict:
        """用父订单补齐路由缺失字段（ticker/side/组合/交易员/币种/交易所）。"""
        update_dict = route.model_dump()
        update_dict["ticker"] = route.ticker or parent.symbol or ""
        update_dict["side"] = route.side or parent.side or ""
        update_dict["portfolio"] = route.portfolio or parent.portfolio or ""
        update_dict["trader"] = route.trader or parent.trader or ""
        update_dict["traderUuid"] = route.traderUuid if route.traderUuid else (parent.traderUuid or 0)
        update_dict["currency"] = route.currency or parent.currency or ""
        update_dict["exchange"] = route.exchange or parent.exchange or ""
        return update_dict

    def _enrich_routes_with_new_order(self, order):
        seq_str = str(order.id)
        enriched_count = 0
        for route_key, route in self._routes.items():
            if str(route.sequence) != seq_str or not self._route_needs_enrichment(route):
                continue
            update_dict = self._enriched_route_payload(route, order)
            self._routes[route_key] = Route(**update_dict)
            enriched_count += 1
            logger.info(
                f"Delayed enrichment for route {route_key}: "
                f"ticker='{update_dict['ticker']}', exchange='{update_dict['exchange']}'"
            )
        if enriched_count > 0:
            logger.info(f"Enriched {enriched_count} routes for new order {seq_str}")

    def _enrich_route_from_parent(self, route_key, route):
        parent = self._orders.get(str(route.sequence))
        if not (parent and self._route_needs_enrichment(route)):
            return
        update_dict = self._enriched_route_payload(route, parent)
        self._routes[route_key] = Route(**update_dict)
        logger.debug(
            f"Enrich new route {route_key}: "
            f"ticker='{update_dict['ticker']}', exchange='{update_dict['exchange']}'"
        )

    # ── DB write-through ───────────────────────────────────────────────

    def _schedule_persist_order(self, order: Order) -> None:
        self._dispatch_to_main_loop(
            self._repo_provider.persist_order(
                sequence=int(order.id),
                order_id=order.id,
                status=order.status,
                trader=order.trader,
                payload=order.model_dump(),
            )
        )
        self._dispatch_to_main_loop(
            realtime_gw.broadcast_order(order.model_dump(), event_type="update")
        )

    def _schedule_persist_route(self, route: Route) -> None:
        self._dispatch_to_main_loop(
            self._repo_provider.persist_route(
                sequence=route.sequence,
                route_id=route.routeId,
                status=route.status,
                broker=route.broker,
                payload=route.model_dump(),
            )
        )
        self._dispatch_to_main_loop(
            realtime_gw.broadcast_route(route.model_dump(), event_type="update")
        )

    # ── Utilities ──────────────────────────────────────────────────────

    def _msg_safe_int(self, msg, name: str, default: int = 0) -> int:
        return msg_safe_int(msg, name, default)

    def _msg_safe_float(self, msg, name: str, default: float = 0.0) -> float:
        return msg_safe_float(msg, name, default)

    def _msg_safe_str(self, msg, name: str, default: str = "") -> str:
        return msg_safe_str(msg, name, default)

    def _track_api_seq_num(self, msg, stream: str) -> None:
        api_seq_num = self._msg_safe_int(msg, "API_SEQ_NUM", 0)
        if api_seq_num <= 0:
            return

        attr = "_last_order_api_seq_num" if stream == "order" else "_last_route_api_seq_num"
        last_seen = getattr(self, attr, 0)
        if last_seen and detect_seq_gap(last_seen, api_seq_num):
            # 跳号 = 可能漏事件 (S7/037)：升级为 ERROR 并触发重同步回调。
            # 此前仅 warning，无任何后续动作——缓存可能与终端失配而无人察觉。
            logger.error(
                f"{stream.upper()} API_SEQ_NUM gap detected: expected {last_seen + 1}, "
                f"got {api_seq_num} — scheduling cache resync"
            )
            self._schedule_resync(stream)
        setattr(self, attr, api_seq_num)

    # ── Cache resync (S7/037) ──────────────────────────────────────────

    def register_resync_callback(self, callback) -> None:
        """注册缓存重同步回调（重发 REQUEST_ORDERS/ROUTES 初始快照）。

        真实重同步依赖实盘会话（session open + subscription start），
        由 facade 在连接建立后注册；离线/测试环境可注入任意可观测回调。
        """
        self._resync_callbacks.append(callback)

    def _schedule_resync(self, stream: str) -> None:
        """调度缓存重同步：逐个执行已注册回调，异常可见不中断。"""
        if not self._resync_callbacks:
            logger.error(
                f"{stream.upper()} resync requested but no resync callback "
                f"registered — cache may be stale until manual refresh"
            )
            return
        for cb in self._resync_callbacks:
            try:
                result = cb(stream)
                if inspect.isawaitable(result):
                    # async 回调（facade.refresh_subscription）必须调度回主循环，
                    # 直接丢弃返回值会让重同步永不执行并留下未 await 协程。
                    self._dispatch_to_main_loop(result)
            except Exception as exc:
                logger.error("Resync callback failed: %s: %s", type(exc).__name__, exc)
