"""RouteSpeedBaseline 仓储测试（232）。"""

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
from repositories.route_speed_baselines import RouteSpeedBaselineRepository  # noqa: E402


@pytest.mark.asyncio
async def test_bulk_upsert_and_list(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'ops.db'}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with session_factory() as session:
            repo = RouteSpeedBaselineRepository(session)
            await repo.upsert_many([
                {"route_key": "100.1", "epoch": 1_000.0, "cum_volume": 1_000_000,
                 "cum_vwap": 100.0, "filled": 0.0, "basis": "since_first_sample"},
                {"route_key": "101.1", "epoch": 1_100.0, "cum_volume": 2_000_000,
                 "cum_vwap": 50.0, "filled": 1_000.0, "basis": "since_route_start"},
            ])
            await session.commit()
            rows = await repo.list_all()
            assert {row.route_key for row in rows} == {"100.1", "101.1"}

        async with session_factory() as session:
            repo = RouteSpeedBaselineRepository(session)
            await repo.upsert_many([
                {"route_key": "100.1", "epoch": 1_500.0, "cum_volume": 1_100_000,
                 "cum_vwap": 101.0, "filled": 500.0, "basis": "since_route_start"},
            ])
            await session.commit()

        async with session_factory() as session:
            repo = RouteSpeedBaselineRepository(session)
            rows = {row.route_key: row for row in await repo.list_all()}
            assert rows["100.1"].epoch == 1_500.0
            assert rows["100.1"].filled == 500.0
            assert rows["100.1"].basis == "since_route_start"
    finally:
        await engine.dispose()
