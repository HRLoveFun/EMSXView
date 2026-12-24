"""
Bloomberg EMSX Service — Facade.

Orchestrates the four internal components:
  - BloombergConnectionManager    (session lifecycle, pools)
  - EMSXSubscriptionEngine        (order/route subscription, cache, parsing)
  - MarketDataEnrichmentService   (mktdata streaming, FX, currency, round lot)
  - EMSXRequestHandler            (modify/cancel/route, broker/strategy queries)

Provides backward-compatible BloombergEMSXService that satisfies the
BloombergEMSXAdapterInterface ABC from bloomberg_interface.py.
"""

from __future__ import annotations

import asyncio
import logging
import math
import threading
import time
from datetime import datetime
from typing import Optional, List, Dict, Any

from fastapi import HTTPException

from schemas import (
    Order, OrderFilters, StartupStatus,
    BatchUpdateRequest, BatchUpdateResponse,
    CancelRouteRequest, ModifyRouteRequest, RouteOrderRequest,
)

from services.order_projections import enrich_orders, filter_orders
from services.route_projections import enrich_routes

from .connection import BloombergConnectionManager, configure_connection
from .subscriptions import EMSXSubscriptionEngine
from .enrichment import MarketDataEnrichmentService
from .request_handler import EMSXRequestHandler, configure_handler

from .._bloomberg_parsing import derive_exchange

logger = logging.getLogger("main")

# Module-level dependencies — set by configure() before instantiation
settings = None          # type: Any
repo_provider = None     # type: Any


def configure(_settings, _repo_provider):
    """Inject module-level dependencies. Must be called before creating BloombergEMSXService."""
    global settings, repo_provider
    settings = _settings
    repo_provider = _repo_provider
    configure_connection(_settings)
    configure_handler(_settings)


class BloombergEMSXService:
    """Bloomberg EMSX API Service — Subscription Mode (Facade).

    Delegates to 4 internal classes:
      - _conn:    BloombergConnectionManager
      - _sub:     EMSXSubscriptionEngine
      - _enrich:  MarketDataEnrichmentService
      - _handler: EMSXRequestHandler
    """

    def __init__(self):
        # ── Sub-components ────────────────────────────────────────────
        self._conn = BloombergConnectionManager()
        self._sub = EMSXSubscriptionEngine(self._conn, repo_provider)
        self._enrich = MarketDataEnrichmentService(self._conn, self._sub, settings)
        self._sub.set_order_enricher(self._enrich_order_for_broadcast)
        self._handler = EMSXRequestHandler(self._conn, self._sub)

        # Backward-compatible async lock (kept for connect())
        self._lock = asyncio.Lock()

        # 日度 ADV5D 兜底缓存（mktdata 不推送 VOLUME_AVG_5D；见
        # docs/report-marketview-live-fields.md）。按标的节流查库，避免
        # /api/orders 轮询重复读取 bdib_daily_summary。
        self._daily_adv5d: Dict[str, float] = {}
        self._daily_adv5d_queried: set = set()
        self._daily_adv5d_loaded_at: Optional[float] = None
        self._daily_adv5d_ttl_s = 300.0
        self._daily_adv5d_lock = threading.Lock()

    def set_main_loop(self, loop) -> None:
        """注入主事件循环 (S4/034)：订阅线程的持久化/广播依赖此引用。"""
        self._sub.set_main_loop(loop)

    def restore_request_seq(self, last_seq: int) -> None:
        """恢复交易请求序号 (S16/056)：代理到 request handler。"""
        self._handler.restore_request_seq(last_seq)

    def set_seq_persister(self, persister) -> None:
        """注入序号持久化器 (S16/056)：代理到 request handler。"""
        self._handler.set_seq_persister(persister)

    def register_resync_callback(self, callback) -> None:
        """注册跳号重同步回调 (S16/056)：代理到订阅引擎。

        callback(stream) 应返回协程（经主 loop 调度执行）。
        """
        self._sub.register_resync_callback(callback)

    def register_order_callback(self, callback) -> None:
        """注册订单事件回调 (057 DL-22/214)：代理到订阅引擎。"""
        self._sub.register_order_callback(callback)

    def register_route_callback(self, callback) -> None:
        """注册路由事件回调 (057 DL-22/214)：代理到订阅引擎。"""
        self._sub.register_route_callback(callback)

    # ── Backward-compatible proxy properties (for tests) ──────────────
    # These attributes previously lived on BloombergEMSXService directly.
    # Now delegated to MarketDataEnrichmentService.

    @property
    def _fx_refdata_pending(self):
        return self._enrich._fx_refdata_pending

    @_fx_refdata_pending.setter
    def _fx_refdata_pending(self, value):
        self._enrich._fx_refdata_pending = value

    @property
    def _crncy_refdata_pending(self):
        return self._enrich._crncy_refdata_pending

    @_crncy_refdata_pending.setter
    def _crncy_refdata_pending(self, value):
        self._enrich._crncy_refdata_pending = value

    @property
    def _round_lot_refdata_pending(self):
        return self._enrich._round_lot_refdata_pending

    @_round_lot_refdata_pending.setter
    def _round_lot_refdata_pending(self, value):
        self._enrich._round_lot_refdata_pending = value

    def _mark_refdata_response_complete(self, correlation_values: set) -> None:
        self._enrich._mark_refdata_response_complete(correlation_values)

    def _log_fx_rate_discrepancy(self, ccy: str, direct_rate: float, inverse_rate: float) -> None:
        self._enrich._log_fx_rate_discrepancy(ccy, direct_rate, inverse_rate)

    # ── Backward-compatible proxy properties (subscription cache) ───────
    # _orders, _routes, _data_lock, _permfail_last_prices 被
    # batch_route_service、orders_crud、routes、route_plans 直接访问。
    # 重构后这些属性已迁移到 _sub / _enrich 中，此处通过代理保持兼容。

    @property
    def _orders(self):
        """代理到 EMSXSubscriptionEngine._orders（订单订阅缓存字典）。"""
        return self._sub._orders

    @property
    def _routes(self):
        """代理到 EMSXSubscriptionEngine._routes（路由订阅缓存字典）。"""
        return self._sub._routes

    @property
    def _init_paint_done(self) -> bool:
        """代理到 EMSXSubscriptionEngine.init_paint_done (045 实测修复)。

        orders_crud.get_orders_status 直接访问 svc._init_paint_done——
        facade 拆分重构后遗漏此代理，端点实测 500。
        """
        return self._sub.init_paint_done

    @property
    def _subscription_failed(self) -> bool:
        """代理到 EMSXSubscriptionEngine.subscription_failed (045 实测修复)。"""
        return self._sub.subscription_failed

    @property
    def _data_lock(self):
        """代理到 EMSXSubscriptionEngine._data_lock（线程安全锁）。"""
        return self._sub._data_lock

    @property
    def _permfail_last_prices(self):
        """代理到 MarketDataEnrichmentService._permfail_last_prices（永久失败 ticker 的最新价格缓存）。"""
        return self._enrich._permfail_last_prices

    # ── 实时行情缓存（057 DL-15/DL-29 读侧）──────────────────────────────
    # 交易日盘中状态服务（market_state_service）与 MarketView 实时列都从这里
    # 读取 mktdata 订阅结果。此前门面未暴露这些缓存，market_state_service 的
    # getattr(svc, "_intraday_quotes") 恒为 None → 实时列在生产环境永远是空的。

    @property
    def intraday_quotes(self) -> Dict[str, Dict[str, Any]]:
        """逐票盘中报价缓存（BID/ASK/LAST_PRICE/VOLUME/HIGH/LOW）。"""
        return self._enrich.intraday_quotes

    @property
    def _intraday_quotes(self) -> Dict[str, Dict[str, Any]]:
        """下划线别名：保持既有调用方（含测试替身）兼容。"""
        return self._enrich.intraday_quotes

    @property
    def price_changes(self) -> Dict[str, float]:
        """逐票实时涨跌幅（%，CHG_PCT_1D）。"""
        return self._enrich.price_changes

    @property
    def _price_changes(self) -> Dict[str, float]:
        """下划线别名（兼容既有调用方）。"""
        return self._enrich.price_changes

    @property
    def mkt_vwap(self) -> Dict[str, float]:
        """逐票累计 VWAP（Bloomberg ``VWAP`` 字段；覆盖率 partial，缺失即无键）。"""
        return self._enrich.mkt_vwap

    @property
    def _mkt_vwap(self) -> Dict[str, float]:
        """下划线别名（兼容既有调用方/测试替身）。"""
        return self._enrich.mkt_vwap

    @property
    def mkt_vwap_ts(self) -> Dict[str, str]:
        """逐票 VWAP 字段最后更新时间（字段级新鲜度用）。"""
        return self._enrich.mkt_vwap_ts

    @property
    def _mkt_vwap_ts(self) -> Dict[str, str]:
        """下划线别名（兼容既有调用方/测试替身）。"""
        return self._enrich.mkt_vwap_ts

    def add_mktdata_tickers(self, tickers, **kwargs):
        """代理到 MarketDataEnrichmentService（057 DL-29：池内标的实时价订阅）。"""
        return self._enrich.add_mktdata_tickers(tickers, **kwargs)

    def add_mktdata_tickers_with_stats(
        self, tickers, *, now=None, priorities=None, pool_id=None,
    ):
        """代理到 enrichment（DL-31/218：会话过滤 + 优先级截断统计）。"""
        return self._enrich.add_mktdata_tickers_with_stats(
            tickers, now=now, priorities=priorities, pool_id=pool_id,
        )

    @property
    def connected(self) -> bool:
        return self._conn.connected

    # ── Connection management (delegated to ConnectionManager) ────────

    async def connect(self) -> bool:
        async with self._lock:
            if self._conn.connected and self._conn.session:
                return True

            if not await self._conn.connect():
                return False

            # Reset subscription and enrichment state for fresh connection
            self._sub.reset()
            self._enrich.reset()

            # Start background threads
            self._sub.start()
            self._enrich.start()

            logger.info("Started EMSX subscription + mktdata subscription threads")
            return True

    def disconnect(self) -> None:
        """Disconnect from Bloomberg and cleanup all resources."""
        logger.info("Disconnecting from Bloomberg...")
        self._sub.stop()
        self._enrich.stop()
        self._conn.disconnect()

    async def disconnect_async(self) -> None:
        """事件循环内调用：同步 stop/断开移出主线程，避免阻塞事件循环。"""
        await asyncio.to_thread(self.disconnect)

    def get_status(self):
        return self._conn.get_status()

    def get_startup_status(self) -> StartupStatus:
        # Mark init paint complete if we have data (same as original logic)
        with self._sub.data_lock:
            if self._sub.orders and not self._sub.init_paint_done:
                self._sub.init_paint_done = True
            if self._sub.routes and not self._sub.route_init_paint_done:
                self._sub.route_init_paint_done = True

        result = self._conn.get_startup_status(
            init_paint_done=self._sub.init_paint_done,
            route_init_paint_done=self._sub.route_init_paint_done,
            subscription_failed=self._sub.subscription_failed,
            order_count=len(self._sub.orders),
            route_count=len(self._sub.routes),
        )

        # Auto-clear subscription failure if stuck > 5 min
        if self._sub.subscription_failed and self._sub.subscription_failed_at:
            stuck_seconds = (datetime.now() - self._sub.subscription_failed_at).total_seconds()
            if stuck_seconds > 300:
                logger.warning(
                    "Subscription failed for %.0fs — auto-clearing flag", stuck_seconds,
                )
                self._sub.subscription_failed = False
                self._sub.subscription_failed_at = None

        return result

    async def refresh_subscription(self) -> List[Order]:
        """强制重新订阅 EMSX 订单/路由，清空本地缓存并对齐 EMSX 最新状态。"""
        if not self._conn.connected or not self._conn.session:
            logger.info("Bloomberg 未连接，refresh 回退到正常连接流程")
            return await self.get_orders()

        logger.info("正在刷新 EMSX 订阅以重新对齐最新状态...")
        # 在后台线程停止订阅，避免阻塞事件循环
        await asyncio.to_thread(self._sub.stop)
        await asyncio.to_thread(self._enrich.stop)
        self._sub.reset()
        self._enrich.reset()
        self._sub.start()
        self._enrich.start()

        # 等待新的 INIT_PAINT 完成，最多 30 秒
        for _ in range(60):
            await asyncio.sleep(0.5)
            if self._sub.init_paint_done and self._sub.route_init_paint_done:
                logger.info(
                    "EMSX 订阅刷新完成 — orders=%d routes=%d",
                    len(self._sub.orders), len(self._sub.routes),
                )
                break
            if self._sub.subscription_failed:
                logger.warning("EMSX 订阅刷新失败 — 返回当前缓存")
                break

        return await self.get_orders()

    # ── Public API: Orders (combines subscription + enrichment) ───────

    def _daily_adv5d_for(self, symbols: set) -> Dict[str, float]:
        """订单标的日度 ADV5D（bdib_daily_summary.adv_5d；缺失不补 0）。"""
        with self._daily_adv5d_lock:
            now = time.monotonic()
            stale = (
                self._daily_adv5d_loaded_at is None
                or now - self._daily_adv5d_loaded_at >= self._daily_adv5d_ttl_s
            )
            if stale:
                self._daily_adv5d = {}
                self._daily_adv5d_queried = set()
                self._daily_adv5d_loaded_at = now
                pending = sorted(symbols)
            else:
                pending = sorted(symbols - self._daily_adv5d_queried)
            if pending:
                fetched = self._fetch_daily_adv5d(pending)
                if fetched is not None:
                    self._daily_adv5d.update(fetched)
                    self._daily_adv5d_queried.update(pending)
            return dict(self._daily_adv5d)

    def _fetch_daily_adv5d(self, pending: list) -> Optional[Dict[str, float]]:
        try:
            from platform_data.adapters import DailyBaselineAdapter

            return DailyBaselineAdapter().get_adv5d(pending)
        except Exception as exc:  # noqa: BLE001 - 基线缺失降级为无 ADV
            logger.warning(f"Daily ADV5D lookup failed: {exc}")
            return None

    def _effective_price_change_for(self, ticker: str) -> Optional[float]:
        """单标的实时涨跌幅（%）：CHG_PCT_1D 优先，缺失时用 LAST ÷ 前收回落。"""
        value = self._enrich.price_changes.get(ticker)
        try:
            number = float(value)
        except (TypeError, ValueError):
            number = math.nan
        if math.isfinite(number):
            return round(number, 2)
        quote = self._enrich.intraday_quotes.get(ticker) or {}
        try:
            last = float(quote.get("LAST_PRICE"))
            prev = float(quote.get("PREV_CLOSE_VALUE_REALTIME"))
        except (TypeError, ValueError):
            return None
        if math.isfinite(last) and math.isfinite(prev) and last > 0 and prev > 0:
            return round((last / prev - 1) * 100, 2)
        return None

    def _effective_price_changes(self) -> Dict[str, float]:
        """实时涨跌幅（%）：CHG_PCT_1D 优先，缺失时用 LAST ÷ 前收回落。"""
        merged: Dict[str, float] = {}
        for ticker in dict(self._enrich.price_changes):
            value = self._effective_price_change_for(ticker)
            if value is not None:
                merged[ticker] = value
        for ticker in dict(self._enrich.intraday_quotes):
            if ticker in merged:
                continue
            value = self._effective_price_change_for(ticker)
            if value is not None:
                merged[ticker] = value
        return merged

    def _order_last_price_from_routes(self, order_id: str) -> Optional[float]:
        """从订阅路由缓存中取该订单最新的正 lastPrice（与 get_orders 口径一致）。"""
        prefix = f"{order_id}."
        last_price: Optional[float] = None
        with self._sub.data_lock:
            for route_key, route in self._sub.routes.items():
                if not route_key.startswith(prefix):
                    continue
                if route.lastPrice and route.lastPrice > 0:
                    last_price = route.lastPrice
        return last_price

    def _market_last_price_for(self, symbol: str) -> Optional[float]:
        """实时行情缓存中的正 LAST_PRICE（用于未成交 MARKET 单的 $Value 估算）。"""
        quote = self._enrich.intraday_quotes.get(symbol) or {}
        try:
            last = float(quote.get("LAST_PRICE"))
        except (TypeError, ValueError):
            last = math.nan
        if math.isfinite(last) and last > 0:
            return last
        permfail_px = getattr(self._enrich, "permfail_last_prices", {}).get(symbol)
        try:
            permfail = float(permfail_px)
        except (TypeError, ValueError):
            return None
        return permfail if math.isfinite(permfail) and permfail > 0 else None

    def _enrich_order_for_broadcast(self, order: Order) -> Order:
        """给 WS 广播订单补齐当前行情字段，避免覆盖前端已有的增强值。

        仅按当前订单 symbol 读取单条缓存，保持 O(1)，不复制整份行情缓存；
        route lastPrice 与 permfail 价格口径与 get_orders 保持一致。
        """
        symbol = order.symbol
        adv5d_value = self._enrich.adv5d.get(symbol)
        if adv5d_value is not None and adv5d_value <= 0:
            adv5d_value = None
        if adv5d_value is None:
            with self._daily_adv5d_lock:
                adv5d_value = self._daily_adv5d.get(symbol)
        pct = self._effective_price_change_for(symbol)
        vwap = self._enrich.mkt_vwap.get(symbol)
        if vwap is not None and vwap <= 0:
            vwap = None
        last_price = self._order_last_price_from_routes(order.id)
        market_last = self._market_last_price_for(symbol)
        enriched = enrich_orders(
            [order],
            price_changes={symbol: pct} if pct is not None else {},
            adv5d={symbol: adv5d_value} if adv5d_value is not None else {},
            mkt_vwap={symbol: vwap} if vwap is not None else {},
            fx_rates=self._enrich.fx_rates,
            ticker_currencies=self._enrich.ticker_currencies,
            round_lot_sizes=self._enrich.round_lot_sizes,
            order_last_prices={order.id: last_price} if last_price is not None else {},
            odd_lot_markets=set(getattr(settings, "ODD_LOT_MARKETS", [])),
            derive_exchange=derive_exchange,
            market_last_prices={symbol: market_last} if market_last is not None else {},
        )
        result = enriched[0]
        permfail_px = self._enrich.permfail_last_prices.get(symbol)
        if permfail_px is not None and permfail_px > 0:
            result = result.model_copy(update={"lastPrice": permfail_px})
        return result

    async def get_orders(self, filters: Optional[OrderFilters] = None) -> List[Order]:
        """Return enriched orders from the live subscription cache."""
        if not await self.connect():
            raise HTTPException(503, "Failed to connect to Bloomberg")

        # Wait for INIT_PAINT
        if not self._sub.init_paint_done:
            with self._sub.data_lock:
                order_count = len(self._sub.orders)
            if order_count > 0:
                self._sub.init_paint_done = True
                logger.info("INIT_PAINT inferred complete — %d orders in cache", order_count)
            else:
                logger.info("Waiting for EMSX INIT_PAINT to complete...")
                for _ in range(60):
                    await asyncio.sleep(0.5)
                    with self._sub.data_lock:
                        has_orders = len(self._sub.orders) > 0
                        current_count = len(self._sub.orders)
                    if self._sub.init_paint_done or has_orders or self._sub.subscription_failed:
                        if has_orders and not self._sub.init_paint_done:
                            logger.info("Orders arriving: %d so far, waiting for more...", current_count)
                            await asyncio.sleep(2.0)
                        break
                with self._sub.data_lock:
                    order_count = len(self._sub.orders)
                if order_count > 0 and not self._sub.init_paint_done:
                    self._sub.init_paint_done = True
                    logger.info("INIT_PAINT inferred complete — %d orders in cache", order_count)
                if not self._sub.init_paint_done and not self._sub.subscription_failed:
                    logger.warning("INIT_PAINT not complete after 30s — returning partial snapshot")
            if self._sub.subscription_failed:
                logger.warning("Subscription failed — returning stale/empty cache. Bloomberg EMSX may be reconnecting.")
                self._conn.connected = False

        with self._sub.data_lock:
            snapshot_orders = list(self._sub.orders.values())
        orders = [o for o in snapshot_orders if o.symbol]
        snapshot_by_id = {o.id: o for o in orders}
        logger.info("Returning %d orders from subscription cache", len(orders))

        # Build order -> lastPrice map from route data
        order_last_prices: Dict[str, float] = {}
        with self._sub.data_lock:
            routes_snapshot = list(self._sub.routes.items())
        for _rkey, route in routes_snapshot:
            if route.lastPrice and route.lastPrice > 0:
                seq_str = str(route.sequence)
                order_last_prices[seq_str] = route.lastPrice

        odd_lot_mkts = set(settings.ODD_LOT_MARKETS)
        symbols = {o.symbol for o in orders if o.symbol}
        adv5d = await asyncio.to_thread(self._daily_adv5d_for, symbols)
        adv5d.update({
            ticker: value
            for ticker, value in self._enrich.adv5d.items()
            if value is not None and value > 0
        })  # mktdata 推送值优先（仅正值）
        market_last_prices = {
            symbol: price
            for symbol in symbols
            if (price := self._market_last_price_for(symbol)) is not None
        }
        enriched = enrich_orders(
            orders,
            price_changes=self._effective_price_changes(),
            adv5d=adv5d,
            mkt_vwap=dict(self._enrich.mkt_vwap),
            fx_rates=dict(self._enrich.fx_rates),
            ticker_currencies=dict(self._enrich.ticker_currencies),
            round_lot_sizes=dict(self._enrich.round_lot_sizes),
            order_last_prices=order_last_prices,
            odd_lot_markets=odd_lot_mkts,
            derive_exchange=derive_exchange,
            market_last_prices=market_last_prices,
        )

        # Save enriched data back to cache + inject permfail last-prices.
        # 仅当缓存对象仍是本次快照对象时回写，避免 await 期间 WS 更新被旧快照覆盖。
        with self._sub.data_lock:
            for order in enriched:
                permfail_px = self._enrich.permfail_last_prices.get(order.symbol)
                if permfail_px is not None and permfail_px > 0:
                    order.lastPrice = permfail_px
                if self._sub.orders.get(order.id) is not snapshot_by_id.get(order.id):
                    continue
                self._sub.orders[order.id] = order
        orders = enriched

        if filters:
            orders = filter_orders(
                orders,
                filters,
                round_lot_sizes=dict(self._enrich.round_lot_sizes),
                odd_lot_markets=odd_lot_mkts,
            )

        return orders

    def _cached_routes(self) -> List[dict]:
        """订阅缓存快照 + 父单富化（不连接、不等 INIT_PAINT）。"""
        with self._sub.data_lock:
            routes = list(self._sub.routes.values())
            orders_snapshot = dict(self._sub.orders)
        return enrich_routes(routes, orders_snapshot, derive_exchange=derive_exchange)

    def get_cached_routes(self) -> List[dict]:
        """只读路由快照：供实时监控端点使用，无副作用、不阻塞。

        与 :meth:`get_routes` 的区别：不触发 ``connect()``、不等 INIT_PAINT、
        不改连接状态；订阅缓存为空时直接返回空列表。
        """
        return self._cached_routes()

    async def get_routes(self) -> List[dict]:
        """Return enriched routes from the live subscription cache."""
        if not await self.connect():
            raise HTTPException(503, "Failed to connect to Bloomberg")

        if not self._sub.route_init_paint_done:
            with self._sub.data_lock:
                route_count = len(self._sub.routes)
            if route_count > 0:
                self._sub.route_init_paint_done = True
                logger.info("Route INIT_PAINT inferred complete — %d routes in cache", route_count)
            else:
                logger.info("Waiting for Route INIT_PAINT to complete...")
                for _ in range(30):
                    await asyncio.sleep(0.5)
                    with self._sub.data_lock:
                        has_routes = len(self._sub.routes) > 0
                    if self._sub.route_init_paint_done or has_routes or self._sub.subscription_failed:
                        break
                with self._sub.data_lock:
                    route_count = len(self._sub.routes)
                if route_count > 0 and not self._sub.route_init_paint_done:
                    self._sub.route_init_paint_done = True
                if self._sub.subscription_failed:
                    logger.warning("Route subscription failed — resetting for reconnect")
                    self._conn.connected = False

        routes = self._cached_routes()
        logger.info("Returning %d routes from subscription cache", len(routes))
        return routes

    # ── Public API: Order/Route operations (delegated to RequestHandler)

    async def modify_order(self, order_id: str, field: str, value: Any) -> bool:
        if not await self.connect():
            raise HTTPException(503, "Bloomberg not connected")
        return await self._handler.modify_order(order_id, field, value)

    async def cancel_order(self, order_id: str) -> bool:
        if not await self.connect():
            raise HTTPException(503, "Bloomberg not connected")
        return await self._handler.cancel_order(order_id)

    async def batch_update(self, request_data: BatchUpdateRequest) -> BatchUpdateResponse:
        if not await self.connect():
            raise HTTPException(503, "Bloomberg not connected")
        return await self._handler.batch_update(request_data, self)

    async def cancel_route(self, request_data: CancelRouteRequest) -> bool:
        if not await self.connect():
            raise HTTPException(503, "Bloomberg not connected")
        return await self._handler.cancel_route(request_data)

    async def modify_route(self, request_data: ModifyRouteRequest) -> bool:
        if not await self.connect():
            raise HTTPException(503, "Bloomberg not connected")
        return await self._handler.modify_route(request_data)

    async def route_order(self, request_data: RouteOrderRequest) -> dict:
        if not await self.connect():
            raise HTTPException(503, "Bloomberg not connected")
        return await self._handler.route_order(request_data, self)

    async def get_asset_class(self, ticker: str) -> str:
        if not await self.connect():
            logger.warning("Bloomberg not connected - defaulting asset class to EQTY for %s", ticker)
            return "EQTY"
        return await self._handler.get_asset_class(ticker)

    async def get_broker_strategies(self, broker: str, asset_class: str = "EQTY") -> List[str]:
        if not await self.connect():
            logger.error("Bloomberg not connected - cannot get strategies for %s", broker)
            raise HTTPException(
                503,
                f"Bloomberg not connected - last error: {self._conn.last_error or 'Unknown'}",
            )
        return await self._handler.get_broker_strategies(broker, asset_class)

    async def get_broker_strategy_info(
        self, broker: str, strategy: str, asset_class: str = "EQTY",
    ) -> List[dict]:
        if not await self.connect():
            logger.error("Bloomberg not connected - cannot get strategy info for %s/%s", broker, strategy)
            raise HTTPException(
                503,
                f"Bloomberg not connected - last error: {self._conn.last_error or 'Unknown'}",
            )
        return await self._handler.get_broker_strategy_info(broker, strategy, asset_class)

    async def get_brokers(self, asset_class: str = "EQTY") -> List[str]:
        if not await self.connect():
            logger.error("Bloomberg not connected - cannot get brokers")
            raise HTTPException(
                503,
                f"Bloomberg not connected - last error: {self._conn.last_error or 'Unknown'}",
            )
        return await self._handler.get_brokers(asset_class)

    def get_terminal_trader_name(self) -> str:
        if settings.EMSXVIEW_TRADER_NAME:
            return settings.EMSXVIEW_TRADER_NAME
        votes: Dict[str, int] = {}
        for order in self._sub.orders.values():
            t = order.trader
            if t:
                votes[t] = votes.get(t, 0) + 1
        if votes:
            best = max(votes, key=votes.get)
            logger.debug("Auto-detected trader (fallback): %s with %d orders", best, votes[best])
            return best
        return ""
