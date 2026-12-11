"""把下单/改单时提交的策略参数写入运营库（232）。

纪律：持久化失败绝不影响已提交的路由；没有 ``strategyParams`` 或拿不到
``routeId`` 时直接跳过（不猜、不生成占位行）。
"""

from __future__ import annotations

import logging
from typing import Any, Mapping, Optional

from services.strategy_params import extract_strategy_params

logger = logging.getLogger("main")


async def persist_route_strategy(
    provider: Any,
    *,
    order_id: Any,
    route_id: Any,
    broker: str = "",
    strategy_type: str = "",
    strategy_params: Optional[Mapping[str, Any]] = None,
    source: str = "route_order",
) -> bool:
    """保存策略参数快照；返回是否真正写入。"""
    if provider is None or not getattr(provider, "is_active", False):
        return False
    if not strategy_params or route_id is None:
        return False
    try:
        route_id_int = int(route_id)
    except (TypeError, ValueError):
        logger.debug("route strategy params skipped: non-numeric routeId=%r", route_id)
        return False
    if not str(order_id or "").strip():
        return False

    extracted = extract_strategy_params(strategy_params)
    try:
        return bool(await provider.persist_route_strategy_params(
            order_id=str(order_id),
            route_id=route_id_int,
            broker=broker or "",
            strategy_name=extracted.strategy_name,
            strategy_type=strategy_type or extracted.strategy_name,
            param_json=dict(strategy_params),
            part_rate1=extracted.part_rate1,
            part_rate2=extracted.part_rate2,
            start_time=extracted.start_time,
            end_time=extracted.end_time,
            source=source,
        ))
    except Exception:  # noqa: BLE001 - 持久化失败不阻断已提交路由
        logger.warning(
            "persist route strategy params failed for %s.%s", order_id, route_id,
            exc_info=True,
        )
        return False


__all__ = ["persist_route_strategy"]
