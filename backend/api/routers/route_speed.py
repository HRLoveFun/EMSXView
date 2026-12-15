"""Route 级实时执行速度端点（232）。

- ``GET /api/execution/route-speed``：所有活跃且 ``filled > 0`` 路由的实时速度/
  参与率/偏离快照（可选按算法族过滤）；
- 只读：路由来自订阅缓存快照（``get_cached_routes``），行情来自 ``intraday_quotes``
  与 ``mkt_vwap``；不触发连接、不等待 INIT_PAINT。
"""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from deps import get_bloomberg_service, get_repo_provider, verify_token
from platform_data.contracts.algo_taxonomy import ALGO_FAMILIES
from schemas import ApiResponse
from services import route_speed_service as svc

router = APIRouter(tags=["RouteSpeed"])

FAMILY_QUERY = (
    f"可选算法族过滤，取值见 {', '.join(ALGO_FAMILIES)}；默认不过滤（全部算法族）"
)
INCLUDE_ALL_QUERY = "true = 包含 filled=0 的活跃路由（默认只返回 filled > 0）"


@router.get("/api/execution/route-speed", response_model=ApiResponse)
async def get_route_speed(
    family: Optional[str] = Query(default=None, description=FAMILY_QUERY),
    include_all: bool = Query(default=False, description=INCLUDE_ALL_QUERY),
    user: dict = Depends(verify_token),
    bloomberg=Depends(get_bloomberg_service),
) -> ApiResponse:
    """活跃且 filled > 0 路由的实时执行速度快照（只读）。"""
    normalized = (family or "").strip().lower()
    if normalized and normalized not in ALGO_FAMILIES:
        raise HTTPException(
            status_code=400,
            detail=f"unsupported family {family!r}; expected one of {', '.join(ALGO_FAMILIES)}",
        )
    # 232：下单时持久化的策略参数只作券商字段缺失时的兜底；DB 不可用即空。
    persisted_params: dict[str, dict] = {}
    provider = get_repo_provider()
    if provider is not None and getattr(provider, "is_active", False):
        # 本进程首次请求时恢复基线，确保重启后仍从原 route 起点起算。
        if not svc.state_loaded():
            restored = await provider.load_route_speed_baselines()
            svc.restore_baselines(restored)
            svc.mark_state_loaded()
        rows = await provider.load_route_strategy_params()
        for row in rows:
            order_id, route_id = row.get("order_id"), row.get("route_id")
            if order_id is None or route_id is None:
                continue
            persisted_params[f"{order_id}.{route_id}"] = row

    snapshot = await asyncio.to_thread(
        svc.compute_snapshot,
        bloomberg,
        family=normalized or None,
        include_all=include_all,
        persisted_params=persisted_params,
    )
    if provider is not None and getattr(provider, "is_active", False):
        batch = svc.export_baselines()
        if batch:
            await provider.persist_route_speed_baselines(batch)
    summary = snapshot["summary"]
    return ApiResponse(
        success=True,
        data=snapshot,
        message=f"{summary['evaluated']} routes evaluated, {summary['flagged']} flagged",
    )
