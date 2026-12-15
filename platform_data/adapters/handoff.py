"""Handoff exchange adapter (in-memory) — cross-module handoff exchange.

Extracted from the formerly monolithic adapters.py (lines 968-1157, 1473-1502).
Contains HandoffExchangeAdapter and get_shared_handoff_exchange() singleton factory.
"""

from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Any

from platform_data.config import HANDOFF_BACKEND, REDIS_URL
from platform_data.contracts.handoff_contracts import (
    HANDOFF_MAX_EXECUTION_TO_COST,
    HANDOFF_MAX_STRATEGY_PARAMS_BYTES,
    SOURCE_MODULE_MATURITY,
    BrokerStrategyRecommendation,
    CostToExecutionHandoffRequest,
    ExecutionCandidateHandoff,
    ExecutionPostTradeHandoff,
    ExecutionToCostHandoffRequest,
    HandoffMetadata,
    _new_trace_id,
    _now_iso,
)
from platform_data.contracts.market_contracts import MarketCandidatePayload

_log = logging.getLogger(__name__)

# 防护 (H4): 内存后端的容量边界 — 防止无界写入撑爆进程内存
_MAX_EXECUTION_TO_COST = HANDOFF_MAX_EXECUTION_TO_COST  # Execution→Cost 映射条目上限
_MAX_COST_TO_EXECUTION = 200        # Cost→Execution 列表上限 (与既有实现对齐)
_HANDOFF_TTL = timedelta(days=7)    # 条目过期时间, 读取/写入时惰性清理

# 防护 (M3): 跨模块策略参数载荷大小上限 — 数值真相源在契约
# HANDOFF_MAX_STRATEGY_PARAMS_BYTES (64KB)，此处仅为别名（API schema 校验
# 为主拦截层，adapter 为双保险）。
_MAX_STRATEGY_PARAMS_BYTES = HANDOFF_MAX_STRATEGY_PARAMS_BYTES


def _bounded_strategy_params(strategy_params: dict[str, Any] | None) -> dict[str, Any]:
    """校验并复制策略参数, 超限抛 ValueError。

    字节口径与 API schema 校验一致（UTF-8 序列化字节，非字符数），
    错误信息携带 actual/max 供 422 结构化错误码使用。
    """
    params = dict(strategy_params or {})
    try:
        size = len(json.dumps(params, default=str, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        raise ValueError("strategy_params 无法序列化") from None
    if size > _MAX_STRATEGY_PARAMS_BYTES:
        raise ValueError(
            f"strategy_params 大小超限: actual_bytes={size} "
            f"max_bytes={_MAX_STRATEGY_PARAMS_BYTES}"
        )
    return params


class HandoffExchangeAdapter:
    """In-memory cross-module handoff exchange.

    Holds the latest version of each of the three handoff contracts. The
    store is intentionally small and process-local; persistence is the
    responsibility of the owner domain (MarketView snapshots, ExecutionView
    parent execution records, CostView scorecards), not of the exchange
    itself.
    """

    _MARKET_CONTRACT_VERSION = "v1"
    _EXECUTION_CONTRACT_VERSION = "v1"
    _COST_CONTRACT_VERSION = "v1"

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._market_to_execution: ExecutionCandidateHandoff | None = None
        self._execution_to_cost: dict[str, ExecutionPostTradeHandoff] = {}
        self._cost_to_execution: list[BrokerStrategyRecommendation] = []

    def describe(self) -> dict[str, str]:
        return {
            "domain": "handoff-exchange",
            "owner": "platform_data",
            "storage": "in-memory process-local store",
            "entrypoint": "HandoffExchangeAdapter",
        }

    # — 容量防护 (H4) —

    @staticmethod
    def _expired(handoff: ExecutionPostTradeHandoff) -> bool:
        """判定条目是否超过 TTL (解析失败按过期处理, 保守清理)。"""
        try:
            generated = datetime.fromisoformat(handoff.metadata.generated_at)
        except (TypeError, ValueError):
            return True
        if generated.tzinfo is None:
            generated = generated.replace(tzinfo=timezone.utc)
        else:
            generated = generated.astimezone(timezone.utc)
        return datetime.now(timezone.utc) - generated > _HANDOFF_TTL

    def _prune_execution_to_cost(self) -> None:
        """惰性清理过期条目 (调用方需持有 _lock)。"""
        expired_keys = [
            oid for oid, h in self._execution_to_cost.items() if self._expired(h)
        ]
        for oid in expired_keys:
            del self._execution_to_cost[oid]
        if expired_keys:
            _log.debug("handoff: 清理 %d 条过期 Execution→Cost 条目", len(expired_keys))

    # — Market → Execution —

    def publish_market_to_execution(
        self,
        candidate_payload: MarketCandidatePayload,
        *,
        execution_hint: dict[str, Any] | None = None,
        origin_trace_id: str | None = None,
        schema_version: str = "",
        pretrade_items: tuple[dict[str, Any], ...] | None = None,
    ) -> ExecutionCandidateHandoff:
        metadata = HandoffMetadata(
            contract_version=self._MARKET_CONTRACT_VERSION,
            source="MarketView",
            handoff_target="ExecutionView",
            generated_at=_now_iso(),
            trace_id=_new_trace_id("mv-ev"),
            origin_trace_id=origin_trace_id,
            source_maturity=SOURCE_MODULE_MATURITY.get("MarketView"),
        )
        handoff = ExecutionCandidateHandoff(
            metadata=metadata,
            trade_date=candidate_payload.trade_date,
            pool_id=candidate_payload.pool_id,
            pool_label=candidate_payload.pool_label,
            candidate_payload=candidate_payload,
            execution_hint=dict(execution_hint or {}),
            schema_version=str(schema_version or ""),
            pretrade_items=tuple(pretrade_items) if pretrade_items is not None else None,
        )
        with self._lock:
            # newest-wins 守卫（P3 整改）：blind last-write-wins 会因乱序发布
            # 用旧快照覆盖新快照；仅当旧条目更新时保留旧条目并告警。
            current = self._market_to_execution
            if (
                current is not None
                and current.metadata.generated_at > handoff.metadata.generated_at
            ):
                _log.warning(
                    "handoff: 乱序发布检测 — 保留较新的 Market→Execution 条目 "
                    "(existing=%s incoming=%s)",
                    current.metadata.generated_at, handoff.metadata.generated_at,
                )
                return current
            self._market_to_execution = handoff
        return handoff

    def get_market_to_execution(self) -> ExecutionCandidateHandoff | None:
        with self._lock:
            return self._market_to_execution

    def clear_market_to_execution(self) -> None:
        with self._lock:
            self._market_to_execution = None

    # — Execution → Cost —

    def publish_execution_to_cost(
        self, request: ExecutionToCostHandoffRequest,
    ) -> ExecutionPostTradeHandoff:
        order_id = request.order_id
        metadata = HandoffMetadata(
            contract_version=self._EXECUTION_CONTRACT_VERSION,
            source="ExecutionView",
            handoff_target="CostView",
            generated_at=_now_iso(),
            trace_id=_new_trace_id("ev-cv"),
            origin_trace_id=request.origin_trace_id,
            source_maturity=SOURCE_MODULE_MATURITY.get("ExecutionView"),
        )
        handoff = ExecutionPostTradeHandoff(
            metadata=metadata,
            order_id=str(request.order_id),
            parent_execution_id=request.parent_execution_id,
            broker=request.broker,
            strategy=request.strategy,
            asset_class=request.asset_class,
            urgency=request.urgency,
            route_ids=[str(rid) for rid in request.route_ids],
            strategy_params=_bounded_strategy_params(request.strategy_params),
            candidate_trace_id=request.candidate_trace_id,
        )
        with self._lock:
            self._prune_execution_to_cost()
            # newest-wins 守卫：同一订单的乱序发布保留较新条目
            existing = self._execution_to_cost.get(str(order_id))
            if (
                existing is not None
                and existing.metadata.generated_at > handoff.metadata.generated_at
            ):
                _log.warning(
                    "handoff: 乱序发布检测 — 保留 order %s 较新的 Execution→Cost "
                    "条目 (existing=%s incoming=%s)",
                    order_id,
                    existing.metadata.generated_at, handoff.metadata.generated_at,
                )
                return existing
            if len(self._execution_to_cost) >= _MAX_EXECUTION_TO_COST:
                # 容量上限: 按 generated_at 淘汰最旧条目, 防止无界增长
                oldest = min(
                    self._execution_to_cost,
                    key=lambda oid: self._execution_to_cost[oid].metadata.generated_at,
                )
                del self._execution_to_cost[oldest]
                _log.warning(
                    "handoff: Execution→Cost 映射达上限 %d, 淘汰最旧条目 %s",
                    _MAX_EXECUTION_TO_COST, oldest,
                )
            self._execution_to_cost[str(order_id)] = handoff
        return handoff

    def get_execution_to_cost(self, order_id: str) -> ExecutionPostTradeHandoff | None:
        with self._lock:
            self._prune_execution_to_cost()
            return self._execution_to_cost.get(str(order_id))

    def list_execution_to_cost(self, limit: int = 50) -> list[ExecutionPostTradeHandoff]:
        with self._lock:
            self._prune_execution_to_cost()
            values = list(self._execution_to_cost.values())
        values.sort(key=lambda h: h.metadata.generated_at, reverse=True)
        return values[:limit]

    # — Cost → Execution —

    def publish_cost_to_execution(
        self, request: CostToExecutionHandoffRequest,
    ) -> BrokerStrategyRecommendation:
        metadata = HandoffMetadata(
            contract_version=self._COST_CONTRACT_VERSION,
            source="CostView",
            handoff_target="ExecutionView",
            generated_at=_now_iso(),
            trace_id=_new_trace_id("cv-ev"),
            origin_trace_id=request.origin_trace_id,
            source_maturity=SOURCE_MODULE_MATURITY.get("CostView"),
        )
        rec = BrokerStrategyRecommendation(
            metadata=metadata,
            cohort=request.cohort,
            asset_class=request.asset_class,
            broker=request.broker,
            strategy=request.strategy,
            urgency=request.urgency,
            sample_size=request.sample_size,
            arrival_bps=request.arrival_bps,
            implementation_bps=request.implementation_bps,
            severity=request.severity,
            rationale=request.rationale,
            source_report_trace_id=request.source_report_trace_id,
        )
        with self._lock:
            self._cost_to_execution.append(rec)
            if len(self._cost_to_execution) > _MAX_COST_TO_EXECUTION:
                self._cost_to_execution = self._cost_to_execution[-_MAX_COST_TO_EXECUTION:]
        return rec

    def list_cost_to_execution(
        self,
        *,
        asset_class: str | None = None,
        broker: str | None = None,
        limit: int = 20,
    ) -> list[BrokerStrategyRecommendation]:
        with self._lock:
            items = list(self._cost_to_execution)
        items = [
            r
            for r in items
            if (asset_class is None or (r.asset_class or "") == asset_class)
            and (broker is None or (r.broker or "") == broker)
        ]
        items.sort(key=lambda r: r.metadata.generated_at, reverse=True)
        return items[:limit]

    def clear_cost_to_execution(self) -> None:
        with self._lock:
            self._cost_to_execution.clear()


# ── Exchange singleton — configurable backend ─────────────────────────────────

_EXCHANGE: HandoffExchangeAdapter | None = None
_EXCHANGE_LOCK = threading.Lock()


def is_handoff_redis_unavailable(exc: BaseException) -> bool:
    """判断异常是否属于 handoff Redis 连接/超时不可用（用于路由转 503）。

    仅识别连接/超时/Redis 协议错误；ValueError 等业务校验错误返回 False，
    避免掩盖参数错误。redis 包未安装时退化为 OSError 判定。
    """
    try:
        import redis as _redis
        redis_errors: tuple[type[BaseException], ...] = (_redis.exceptions.RedisError,)
    except Exception:  # noqa: BLE001
        redis_errors = ()
    if isinstance(exc, (ConnectionError, TimeoutError, OSError) + redis_errors):
        return True
    return False


def get_shared_handoff_exchange():
    """Return the process-wide handoff exchange singleton.

    Backend is controlled by EMSXVIEW_HANDOFF_BACKEND env var:
      - "memory" (default): in-process HandoffExchangeAdapter
      - "redis": cross-process RedisHandoffExchangeAdapter
    """
    global _EXCHANGE
    if _EXCHANGE is not None:
        return _EXCHANGE
    with _EXCHANGE_LOCK:
        if _EXCHANGE is not None:
            return _EXCHANGE
        if HANDOFF_BACKEND == "redis":
            from platform_data.adapters.redis_handoff import RedisHandoffExchangeAdapter
            _log.info("Handoff exchange: Redis backend at %s", REDIS_URL)
            _EXCHANGE = RedisHandoffExchangeAdapter(redis_url=REDIS_URL)
        else:
            _log.info("Handoff exchange: in-memory backend (single-process mode)")
            _EXCHANGE = HandoffExchangeAdapter()
    return _EXCHANGE
