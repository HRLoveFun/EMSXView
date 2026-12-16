"""Report / Health 缓存策略护栏：数据版本签名 + 显式长 TTL。"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

from CostView.api.routers import monitoring
from CostView.src.monitoring import resolve_scope
from CostView.src.tca_cache import (
    CacheConfig,
    TcaCacheManager,
    db_set_signature,
    sqlite_db_signature,
)


def _no_redis_cache() -> TcaCacheManager:
    return TcaCacheManager(CacheConfig(enable_redis=False))


def test_cache_set_accepts_explicit_ttl_override() -> None:
    cache = _no_redis_cache()
    asyncio.run(cache.set("short", {"v": 0}, ttl=60))
    asyncio.run(cache.set("short", {"v": 1}, ttl=0))
    assert asyncio.run(cache.get("short")) is None

    before = time.monotonic()
    asyncio.run(cache.set("long", {"v": 2}, ttl=3600))
    stored = cache._lru._cache["long"][1]  # type: ignore[union-attr]
    assert stored - before > 300


def test_sqlite_db_signature_tracks_main_and_wal(tmp_path: Path) -> None:
    db = tmp_path / "fill_bdib.db"
    db.write_bytes(b"db")
    sig_main = sqlite_db_signature(db)

    wal = tmp_path / "fill_bdib.db-wal"
    wal.write_bytes(b"wal-1")
    sig_wal = sqlite_db_signature(db)
    assert sig_wal != sig_main

    wal.write_bytes(b"wal-2-longer")
    assert sqlite_db_signature(db) != sig_wal


def test_report_signature_tracks_all_evaluation_sources(tmp_path: Path, monkeypatch) -> None:
    fill = tmp_path / "fill_bdib.db"
    processed = tmp_path / "processed_fills.db"
    raw = tmp_path / "raw_bdib.db"
    for path in (fill, processed, raw):
        path.write_bytes(b"db")
    monkeypatch.setattr(monitoring.Config, "FILL_BDIB_DB", fill)
    monkeypatch.setattr(monitoring.Config, "PROCESSED_FILLS_DB", processed)
    monkeypatch.setattr(monitoring.Config, "RAW_BDIB_DB", raw)

    before = monitoring._report_data_signature()
    Path(f"{raw}-wal").write_bytes(b"wal")
    after = monitoring._report_data_signature()
    assert after != before
    assert db_set_signature((fill, processed, raw)) == after


def test_report_cache_key_tracks_data_signature(monkeypatch) -> None:
    monkeypatch.setattr(monitoring, "_cache", _no_redis_cache())
    calls: list[dict] = []
    signature = {"value": "db:1"}

    def fake_build(params: dict) -> dict:
        calls.append(dict(params))
        return {"kpi": {"route_count": len(calls)}}

    monkeypatch.setattr(monitoring, "_report_data_signature", lambda: signature["value"])
    monkeypatch.setattr(monitoring, "_build_report_sync", fake_build)
    params = {"start": "20261207", "end": "20261213", "probe": "sig"}

    async def main():
        first = await monitoring._build_report_cached(dict(params))
        second = await monitoring._build_report_cached(dict(params))
        signature["value"] = "db:2"
        third = await monitoring._build_report_cached(dict(params))
        return first, second, third

    first, second, third = asyncio.run(main())

    assert first[1] is False and second[1] is True and third[1] is False
    assert len(calls) == 2
    # 数据签名仅用于缓存 key，不污染聚合器入参
    assert all("data_signature" not in item for item in calls)


def test_health_cache_key_tracks_data_signature(monkeypatch) -> None:
    monkeypatch.setattr(monitoring, "_cache", _no_redis_cache())
    calls = 0
    signature = {"value": "health:1"}

    def fake_load(*_args, **_kwargs) -> dict:
        nonlocal calls
        calls += 1
        return {"status": "ok", "dates": []}

    monkeypatch.setattr(monitoring, "_health_data_signature", lambda: signature["value"])
    monkeypatch.setattr(monitoring, "_load_health_appendix", fake_load)
    scope = resolve_scope(None)

    async def main():
        await monitoring._load_health_cached("20261207", "20261213", None, scope)
        await monitoring._load_health_cached("20261207", "20261213", None, scope)
        signature["value"] = "health:2"
        await monitoring._load_health_cached("20261207", "20261213", None, scope)

    asyncio.run(main())
    assert calls == 2


def test_health_timeout_returns_skipped_then_background_fills_cache(monkeypatch) -> None:
    monkeypatch.setattr(monitoring, "_cache", _no_redis_cache())
    monkeypatch.setattr(monitoring, "_HEALTH_WAIT_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(monitoring, "_health_data_signature", lambda: "health:bg")
    calls = 0

    def slow_load(*_args, **_kwargs) -> dict:
        nonlocal calls
        calls += 1
        time.sleep(0.2)
        return {"status": "ok", "dates": []}

    monkeypatch.setattr(monitoring, "_load_health_appendix", slow_load)
    scope = resolve_scope(None)

    async def main():
        first = await monitoring._load_health_cached("20261207", "20261213", None, scope)
        second = first
        for _ in range(50):
            await asyncio.sleep(0.02)
            second = await monitoring._load_health_cached(
                "20261207", "20261213", None, scope,
            )
            if second.get("status") == "ok":
                break
        return first, second

    first, second = asyncio.run(main())
    assert first == {"status": "skipped", "reason": "timeout"}
    assert second.get("status") == "ok"
    assert calls == 1
