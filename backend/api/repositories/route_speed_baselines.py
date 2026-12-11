"""Route Speed 基线仓储（232）。

按 ``route_key`` 唯一；批量 upsert，保留基线绝对快照。读侧只返回 dict，
由 ``route_speed_service.restore_baselines`` 恢复为进程内 ``Baseline``。
"""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from models.execution_state import RouteSpeedBaseline, utc_now


class RouteSpeedBaselineRepository:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def upsert_many(self, rows: list[dict[str, Any]]) -> None:
        values = []
        now = utc_now()
        for row in rows:
            route_key = str(row.get("route_key") or "").strip()
            if not route_key:
                continue
            values.append({
                "route_key": route_key,
                "epoch": float(row["epoch"]),
                "cum_volume": row.get("cum_volume"),
                "cum_vwap": row.get("cum_vwap"),
                "filled": float(row.get("filled") or 0.0),
                "basis": str(row.get("basis") or "since_first_sample"),
                "updated_at": now,
            })
        if not values:
            return
        stmt = insert(RouteSpeedBaseline).values(values)
        stmt = stmt.on_conflict_do_update(
            index_elements=[RouteSpeedBaseline.route_key],
            set_={
                "epoch": stmt.excluded.epoch,
                "cum_volume": stmt.excluded.cum_volume,
                "cum_vwap": stmt.excluded.cum_vwap,
                "filled": stmt.excluded.filled,
                "basis": stmt.excluded.basis,
                "updated_at": stmt.excluded.updated_at,
            },
        )
        await self.session.execute(stmt)

    async def list_all(self, limit: int = 10000) -> list[RouteSpeedBaseline]:
        stmt = (
            select(RouteSpeedBaseline)
            .order_by(RouteSpeedBaseline.updated_at.desc())
            .limit(max(1, int(limit)))
        )
        result = await self.session.execute(stmt)
        return list(result.scalars().all())

    @staticmethod
    def to_dict(row: RouteSpeedBaseline) -> dict[str, Any]:
        return {
            "route_key": row.route_key,
            "epoch": row.epoch,
            "cum_volume": row.cum_volume,
            "cum_vwap": row.cum_vwap,
            "filled": row.filled,
            "basis": row.basis,
            "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        }
