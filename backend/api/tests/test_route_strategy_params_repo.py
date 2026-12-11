"""RouteStrategyParam 仓储测试（232）。"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from models.execution_state import Base  # noqa: E402
from repositories.route_strategy_params import RouteStrategyParamRepository  # noqa: E402


@pytest.mark.asyncio
async def test_upsert_roundtrip_and_overwrite(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'ops.db'}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with session_factory() as session:
            repo = RouteStrategyParamRepository(session)
            await repo.upsert(
                order_id="100",
                route_id=1,
                broker="EQ-JPM",
                strategy_name="VWAP",
                param_json={"strategyName": "VWAP"},
                part_rate1=10.0,
                start_time="09:30",
                end_time="16:00",
                source="route_order",
            )
            await session.commit()

            rows = await repo.list_by_order_ids(["100"])
            assert len(rows) == 1
            data = repo.to_dict(rows[0])
            assert data["part_rate1"] == 10.0
            assert data["start_time"] == "09:30"
            assert data["source"] == "route_order"

        # 同一 (order_id, route_id) 改单覆盖，不新增行（生产每次写用新会话）。
        async with session_factory() as session:
            repo = RouteStrategyParamRepository(session)
            await repo.upsert(
                order_id="100", route_id=1, part_rate1=12.0, source="modify_route",
            )
            await session.commit()

        async with session_factory() as session:
            repo = RouteStrategyParamRepository(session)
            rows = await repo.list_by_order_ids(["100"])
            assert len(rows) == 1
            data = repo.to_dict(rows[0])
            assert data["part_rate1"] == 12.0
            assert data["source"] == "modify_route"
            # 本次未提交窗口 → 覆盖为空，不保留旧值（改单载荷即当前全量）。
            assert data["start_time"] == ""
            assert await repo.list_by_order_ids([]) == []
    finally:
        await engine.dispose()
