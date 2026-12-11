"""下单策略参数快照仓储（232）。

按 ``(order_id, route_id)`` 唯一；同一路由重复下单/改单时覆盖最新参数，
``created_at`` 保留首次写入时间，``updated_at`` 随每次 upsert 更新。
"""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from models.execution_state import RouteStrategyParam, utc_now


class RouteStrategyParamRepository:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def upsert(
        self,
        *,
        order_id: str,
        route_id: int,
        broker: str = "",
        strategy_name: str = "",
        strategy_type: str = "",
        param_json: Optional[dict] = None,
        part_rate1: Optional[float] = None,
        part_rate2: Optional[float] = None,
        start_time: str = "",
        end_time: str = "",
        source: str = "route_order",
    ) -> None:
        stmt = insert(RouteStrategyParam).values(
            order_id=str(order_id),
            route_id=int(route_id),
            broker=broker or "",
            strategy_name=strategy_name or "",
            strategy_type=strategy_type or "",
            param_json=param_json or {},
            part_rate1=part_rate1,
            part_rate2=part_rate2,
            start_time=start_time or "",
            end_time=end_time or "",
            source=source,
        )
        stmt = stmt.on_conflict_do_update(
            constraint="uq_route_strategy_params_order_route",
            set_={
                "broker": stmt.excluded.broker,
                "strategy_name": stmt.excluded.strategy_name,
                "strategy_type": stmt.excluded.strategy_type,
                "param_json": stmt.excluded.param_json,
                "part_rate1": stmt.excluded.part_rate1,
                "part_rate2": stmt.excluded.part_rate2,
                "start_time": stmt.excluded.start_time,
                "end_time": stmt.excluded.end_time,
                "source": stmt.excluded.source,
                "updated_at": utc_now(),
            },
        )
        await self.session.execute(stmt)

    async def list_by_order_ids(
        self, order_ids: list[str], limit: int = 5000,
    ) -> list[RouteStrategyParam]:
        if not order_ids:
            return []
        stmt = (
            select(RouteStrategyParam)
            .where(RouteStrategyParam.order_id.in_([str(item) for item in order_ids]))
            .order_by(RouteStrategyParam.updated_at.desc())
            .limit(max(1, int(limit)))
        )
        result = await self.session.execute(stmt)
        return list(result.scalars().all())

    async def list_recent(self, limit: int = 5000) -> list[RouteStrategyParam]:
        stmt = (
            select(RouteStrategyParam)
            .order_by(RouteStrategyParam.updated_at.desc())
            .limit(max(1, int(limit)))
        )
        result = await self.session.execute(stmt)
        return list(result.scalars().all())

    @staticmethod
    def to_dict(row: RouteStrategyParam) -> dict[str, Any]:
        return {
            "order_id": row.order_id,
            "route_id": row.route_id,
            "broker": row.broker,
            "strategy_name": row.strategy_name,
            "strategy_type": row.strategy_type,
            "param_json": row.param_json,
            "part_rate1": row.part_rate1,
            "part_rate2": row.part_rate2,
            "start_time": row.start_time,
            "end_time": row.end_time,
            "source": row.source,
            "created_at": row.created_at.isoformat() if row.created_at else None,
            "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        }
