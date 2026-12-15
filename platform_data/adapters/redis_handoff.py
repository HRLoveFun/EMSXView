"""Redis-backed handoff exchange adapter (cross-process).

Extracted from the formerly monolithic adapters.py (lines 1159-1471).
Implements the same interface as HandoffExchangeAdapter but uses Redis keys
so the exchange survives process restarts and works across microservice boundaries.

Keys:
  emsxview:handoff:mv-to-ev    (String — Market → Execution, single value)
  emsxview:handoff:ev-to-cv    (Hash  — Execution → Cost, by order_id)
  emsxview:handoff:cv-to-ev    (List  — Cost → Execution, capped at 200)
"""

from __future__ import annotations

import json
import logging
from typing import Any

from platform_data.adapters.handoff import _bounded_strategy_params
from platform_data.contracts.handoff_contracts import (
    HANDOFF_MAX_EXECUTION_TO_COST,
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
from platform_data.contracts.market_contracts import (
    MarketCandidatePayload,
    MarketCandidateRow,
    MarketSnapshotFilters,
    MarketSnapshotSort,
)

_log = logging.getLogger(__name__)


class RedisHandoffExchangeAdapter:
    """Redis-backed cross-module handoff exchange.

    Implements the same interface as HandoffExchangeAdapter but uses Redis keys
    so that the exchange survives process restarts and works across microservice
    boundaries.

    Keys:
      emsxview:handoff:mv-to-ev    (String — Market → Execution, single value)
      emsxview:handoff:ev-to-cv    (Hash  — Execution → Cost, by order_id)
      emsxview:handoff:cv-to-ev    (List  — Cost → Execution, capped at 200)
    """

    _MARKET_CONTRACT_VERSION = "v1"
    _EXECUTION_CONTRACT_VERSION = "v1"
    _COST_CONTRACT_VERSION = "v1"

    _KEY_MV_TO_EV = "emsxview:handoff:mv-to-ev"
    _KEY_EV_TO_CV = "emsxview:handoff:ev-to-cv"
    _KEY_CV_TO_EV = "emsxview:handoff:cv-to-ev"

    _MAX_CV_TO_EV = 200
    _MAX_EV_TO_CV = HANDOFF_MAX_EXECUTION_TO_COST

    # 条目过期时间（秒）— 与内存后端 _HANDOFF_TTL (7 天) 对齐。
    # 此前 Redis 后端三条通道均无 TTL，条目永久存活，消费方可能读到
    # 过期结论而无任何新鲜度信号（跨模块一致性缺陷）。
    _TTL_SECONDS = 7 * 24 * 3600

    # newest-wins 原子写脚本：比较 existing.metadata.generated_at 与 incoming 时间戳，
    # 仅当 incoming >= existing（相等覆盖，与内存后端一致）时写入。坏 JSON / 缺字段
    # 一律视为可覆盖；返回值 {1, payload} 写入成功 / {0, existing} 保留旧值。
    _LUA_SET_IF_NEWER = """
local existing = redis.call('GET', KEYS[1])
if existing then
  local ok, decoded = pcall(cjson.decode, existing)
  if ok and type(decoded) == 'table' then
    local meta = decoded['metadata']
    if type(meta) == 'table' then
      local ts = meta['generated_at']
      if type(ts) == 'string' and ts > ARGV[2] then
        return {0, existing}
      end
    end
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[3]))
return {1, ARGV[1]}
"""

    _LUA_HSET_IF_NEWER = """
local existing = redis.call('HGET', KEYS[1], ARGV[1])
if existing then
  local ok, decoded = pcall(cjson.decode, existing)
  if ok and type(decoded) == 'table' then
    local meta = decoded['metadata']
    if type(meta) == 'table' then
      local ts = meta['generated_at']
      if type(ts) == 'string' and ts > ARGV[3] then
        return {0, existing}
      end
    end
  end
end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
return {1, ARGV[2]}
"""

    def __init__(self, redis_url: str = "redis://localhost:6379/0") -> None:
        import redis
        self._redis = redis.from_url(
            redis_url,
            decode_responses=False,
            socket_connect_timeout=5,
            socket_timeout=5,
        )

    def describe(self) -> dict[str, str]:
        return {
            "domain": "handoff-exchange",
            "owner": "platform_data",
            "storage": "Redis",
            "entrypoint": "RedisHandoffExchangeAdapter",
        }

    # — Serialization helpers —

    def _serialize(self, obj: Any) -> bytes:
        """Serialize a dataclass or dict to JSON bytes."""
        import json
        from dataclasses import asdict
        payload = asdict(obj) if hasattr(obj, '__dataclass_fields__') else obj
        return json.dumps(payload, default=str, ensure_ascii=False).encode('utf-8')

    def _deserialize_handoff(self, raw: bytes | None) -> ExecutionCandidateHandoff | None:
        """Deserialize a Market→Execution handoff from JSON bytes."""
        import json
        if raw is None:
            return None
        data = json.loads(raw.decode('utf-8'))
        return self._rebuild_handoff(data)

    def _safe_deserialize_handoff(self, raw: Any) -> ExecutionCandidateHandoff | None:
        try:
            if isinstance(raw, str):
                raw = raw.encode("utf-8")
            return self._deserialize_handoff(raw)
        except Exception:  # noqa: BLE001 - 坏旧值视为可覆盖
            return None

    def _safe_deserialize_post_trade(self, raw: Any) -> ExecutionPostTradeHandoff | None:
        try:
            if isinstance(raw, str):
                raw = raw.encode("utf-8")
            return self._deserialize_post_trade(raw)
        except Exception:  # noqa: BLE001 - 坏旧值视为可覆盖
            return None

    def _rebuild_handoff(self, data: dict[str, Any]) -> ExecutionCandidateHandoff:
        """Rebuild an ExecutionCandidateHandoff from serialized JSON, mapping
        persisted keys back to the canonical MarketCandidatePayload dataclass fields.

        BUG2-FIX: Previously used ``rows`` (nonexistent) & ``generated_at`` (nonexistent)
        and omitted the required ``source``, ``handoff_target``, ``filters``, ``sort`` fields.
        """
        meta = HandoffMetadata(**data["metadata"])
        cp_data = data["candidate_payload"]
        filters_data = cp_data.get("filters") or {}
        filters = MarketSnapshotFilters(
            min_adv_20d=filters_data.get("min_adv_20d"),
            min_total_volume=filters_data.get("min_total_volume"),
            min_daily_volatility=filters_data.get("min_daily_volatility"),
            min_intraday_volatility=filters_data.get("min_intraday_volatility"),
            liquidity_alert=filters_data.get("liquidity_alert", "all"),
            volatility_alert=filters_data.get("volatility_alert", "all"),
        )
        sort_data = cp_data.get("sort") or {}
        sort_spec = MarketSnapshotSort(
            field=sort_data.get("field", "total_volume"),
            direction=sort_data.get("direction", "desc"),
        )
        cp = MarketCandidatePayload(
            source=cp_data.get("source", "marketview-candidate-v1"),
            handoff_target=cp_data.get("handoff_target", "ExecutionView"),
            trade_date=cp_data.get("trade_date"),
            pool_id=cp_data.get("pool_id", ""),
            pool_label=cp_data.get("pool_label"),
            filters=filters,
            sort=sort_spec,
            row_count=cp_data.get("row_count", 0),
            candidates=[MarketCandidateRow(**r) for r in cp_data.get("candidates", [])],
        )
        pretrade_items = data.get("pretrade_items")
        return ExecutionCandidateHandoff(
            metadata=meta,
            trade_date=data.get("trade_date"),
            pool_id=data.get("pool_id", ""),
            pool_label=data.get("pool_label"),
            candidate_payload=cp,
            execution_hint=data.get("execution_hint", {}),
            schema_version=str(data.get("schema_version") or ""),
            pretrade_items=(
                tuple(pretrade_items) if pretrade_items is not None else None
            ),
        )

    def _deserialize_post_trade(self, raw: bytes | None) -> ExecutionPostTradeHandoff | None:
        import json
        if raw is None:
            return None
        data = json.loads(raw.decode('utf-8'))
        meta = HandoffMetadata(**data["metadata"])
        return ExecutionPostTradeHandoff(
            metadata=meta,
            order_id=data["order_id"],
            parent_execution_id=data.get("parent_execution_id"),
            broker=data.get("broker"),
            strategy=data.get("strategy"),
            asset_class=data.get("asset_class"),
            urgency=data.get("urgency"),
            route_ids=data.get("route_ids", []),
            strategy_params=data.get("strategy_params"),
            candidate_trace_id=data.get("candidate_trace_id"),
        )

    def _deserialize_recommendation(self, data: dict[str, Any]) -> BrokerStrategyRecommendation:
        """BUG2-FIX: Map from persisted Redis keys to the canonical
        BrokerStrategyRecommendation dataclass fields.
        """
        meta = HandoffMetadata(**data["metadata"])
        cohort = data.get("cohort") or data.get("cohort_id") or ""
        strategy = data.get("strategy") or data.get("strategy_alias")
        severity = (
            data.get("severity")
            or data.get("recommendation_assessment")
            or "normal"
        )
        rationale = (
            data.get("rationale")
            or data.get("cross_reference_note")
            or ""
        )
        return BrokerStrategyRecommendation(
            metadata=meta,
            cohort=cohort,
            asset_class=data.get("asset_class"),
            broker=data.get("broker"),
            strategy=strategy,
            urgency=data.get("urgency"),
            sample_size=data.get("sample_size", 0),
            arrival_bps=data.get("arrival_bps"),
            implementation_bps=data.get("implementation_bps"),
            severity=severity,
            rationale=rationale,
            source_report_trace_id=data.get("source_report_trace_id"),
        )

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
        # newest-wins 守卫（与内存后端对齐）：Lua 原子比较并写入，避免并发
        # 发布时的 get+set 竞态穿透。
        payload = self._serialize(handoff)
        result = self._redis.eval(
            self._LUA_SET_IF_NEWER,
            1,
            self._KEY_MV_TO_EV,
            payload,
            handoff.metadata.generated_at,
            self._TTL_SECONDS,
        )
        written, returned = result[0], result[1]
        if not written:
            kept = self._safe_deserialize_handoff(returned)
            if kept is not None:
                _log.warning(
                    "handoff: 乱序发布检测 — 保留较新的 Market→Execution 条目 "
                    "(existing=%s incoming=%s)",
                    kept.metadata.generated_at, handoff.metadata.generated_at,
                )
                return kept
        return handoff

    def get_market_to_execution(self) -> ExecutionCandidateHandoff | None:
        raw = self._redis.get(self._KEY_MV_TO_EV)
        return self._deserialize_handoff(raw)

    def clear_market_to_execution(self) -> None:
        self._redis.delete(self._KEY_MV_TO_EV)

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
            route_ids=list(request.route_ids),
            strategy_params=_bounded_strategy_params(request.strategy_params),
            candidate_trace_id=request.candidate_trace_id,
        )
        # newest-wins 守卫（Lua 原子比较并写入）；Hash 级 TTL 同脚本内刷新。
        payload = self._serialize(handoff)
        result = self._redis.eval(
            self._LUA_HSET_IF_NEWER,
            1,
            self._KEY_EV_TO_CV,
            order_id,
            payload,
            handoff.metadata.generated_at,
            self._TTL_SECONDS,
        )
        written, returned = result[0], result[1]
        if not written:
            kept = self._safe_deserialize_post_trade(returned)
            if kept is not None:
                _log.warning(
                    "handoff: 乱序发布检测 — 保留 order %s 较新的 Execution→Cost 条目 "
                    "(existing=%s incoming=%s)",
                    order_id,
                    kept.metadata.generated_at, handoff.metadata.generated_at,
                )
                return kept
        else:
            try:
                self._trim_execution_to_cost()
            except Exception as exc:  # noqa: BLE001 - 裁剪失败只告警，不撤销已写入条目
                _log.warning("handoff: Redis ev→cv 容量裁剪失败: %s", exc)
            return handoff
        return handoff

    def _trim_execution_to_cost(self) -> None:
        """hash 超过 HANDOFF_MAX_EXECUTION_TO_COST 时按 generated_at 淘汰最旧条目。"""
        key = self._KEY_EV_TO_CV
        size = int(self._redis.hlen(key) or 0)
        if size <= self._MAX_EV_TO_CV:
            return
        raw = self._redis.hgetall(key) or {}
        entries: list[tuple[str, str]] = []
        for field, value in raw.items():
            order_key = field.decode("utf-8") if isinstance(field, bytes) else str(field)
            generated = ""
            try:
                text = value.decode("utf-8") if isinstance(value, bytes) else str(value)
                data = json.loads(text)
                generated = str((data.get("metadata") or {}).get("generated_at") or "")
            except Exception:  # noqa: BLE001 - 坏条目按最旧优先清理
                generated = ""
            entries.append((generated, order_key))
        entries.sort(key=lambda item: (item[0], item[1]))
        excess = size - self._MAX_EV_TO_CV
        for _, order_key in entries[:excess]:
            self._redis.hdel(key, order_key)
            _log.warning(
                "handoff: Redis Execution→Cost 映射达上限 %d, 淘汰最旧条目 %s",
                self._MAX_EV_TO_CV, order_key,
            )

    def list_execution_to_cost(self, limit: int = 50) -> list[ExecutionPostTradeHandoff]:
        raw = self._redis.hgetall(self._KEY_EV_TO_CV) or {}
        items: list[ExecutionPostTradeHandoff] = []
        for value in raw.values():
            restored = self._deserialize_post_trade(
                value if isinstance(value, bytes) else str(value).encode("utf-8")
            )
            if restored is not None:
                items.append(restored)
        items.sort(key=lambda h: h.metadata.generated_at, reverse=True)
        return items[:limit]

    def get_execution_to_cost(self, order_id: str) -> ExecutionPostTradeHandoff | None:
        raw = self._redis.hget(self._KEY_EV_TO_CV, order_id)
        return self._deserialize_post_trade(raw)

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
        # pipeline 原子写入 + 容量裁剪 + TTL，防止崩溃窗口留下无 TTL 条目
        pipe = self._redis.pipeline()
        pipe.rpush(self._KEY_CV_TO_EV, self._serialize(rec))
        pipe.ltrim(self._KEY_CV_TO_EV, -self._MAX_CV_TO_EV, -1)
        pipe.expire(self._KEY_CV_TO_EV, self._TTL_SECONDS)
        pipe.execute()
        return rec

    def list_cost_to_execution(
        self,
        *,
        asset_class: str | None = None,
        broker: str | None = None,
        limit: int = 20,
    ) -> list[BrokerStrategyRecommendation]:
        # 列表由 ltrim 限制在 200 条内；全量扫描避免过滤后不足 limit。
        raw_items = self._redis.lrange(self._KEY_CV_TO_EV, 0, -1)
        import json
        items: list[BrokerStrategyRecommendation] = []
        for raw in raw_items:
            data = json.loads(raw.decode('utf-8'))
            items.append(self._deserialize_recommendation(data))
        filtered = [
            r for r in items
            if (asset_class is None or (r.asset_class or "") == asset_class)
            and (broker is None or (r.broker or "") == broker)
        ]
        filtered.sort(key=lambda r: r.metadata.generated_at, reverse=True)
        return filtered[:limit]

    def clear_cost_to_execution(self) -> None:
        self._redis.delete(self._KEY_CV_TO_EV)
