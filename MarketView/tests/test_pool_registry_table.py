"""Pool registry: table-first with config fallback (index_constituent.db)."""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
REPO_ROOT = API_ROOT.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import pool_registry  # noqa: E402
from data_access.config import Config as DataConfig  # noqa: E402


def _make_db(path: Path, indexes: dict[str, list[str]]) -> None:
    con = sqlite3.connect(path)
    con.execute(
        "CREATE TABLE index_definition ("
        "index_id TEXT PRIMARY KEY, index_ticker TEXT UNIQUE, label TEXT, description TEXT,"
        "provider TEXT, base_currency TEXT, session_market TEXT, expected_member_count INTEGER,"
        "source TEXT, is_active INTEGER, updated_at TEXT)"
    )
    con.execute(
        "CREATE TABLE index_constituent ("
        "index_id TEXT, as_of_date TEXT, equ_ticker TEXT, vendor_member TEXT,"
        "vendor_exchange TEXT, member_name TEXT, exchange TEXT, session_market TEXT,"
        "currency TEXT, weight_pct REAL, source TEXT, resolved_by TEXT, loaded_at TEXT,"
        "PRIMARY KEY (index_id, as_of_date, equ_ticker))"
    )
    for index_id, tickers in indexes.items():
        con.execute(
            "INSERT INTO index_definition VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (index_id, f"{index_id} Index", index_id, "", "", "", "", len(tickers),
             "bloomberg", 1, "2026-12-02 00:00:00"),
        )
        con.executemany(
            "INSERT INTO index_constituent VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                (index_id, "20261202", ticker, ticker, ticker.split()[-2],
                 None, ticker.split()[-2], ticker.split()[-2], None, None,
                 "bloomberg", "mapping", "2026-12-02 00:00:00")
                for ticker in tickers
            ],
        )
    con.commit()
    con.close()


def _reset(path: Path, config_path: Path | None = None, monkeypatch=None) -> None:
    monkeypatch.setattr(DataConfig, "INDEX_CONSTITUENT_DB", path)
    if config_path is not None:
        monkeypatch.setattr(pool_registry, "CONFIG_PATH", config_path)
    pool_registry._load_table_pools.cache_clear()
    pool_registry._load_config_pools.cache_clear()


def test_table_source_and_preferred_order(tmp_path, monkeypatch):
    db = tmp_path / "index_constituent.db"
    _make_db(db, {
        "HSI": ["700 HK Equity"],
        "SPX": ["AAPL US Equity", "MSFT US Equity"],
    })
    _reset(db, monkeypatch=monkeypatch)

    pools = pool_registry.load_pools()
    assert [pool.pool_id for pool in pools] == ["SPX", "HSI"]
    assert pools[0].source == "table"
    assert pools[0].as_of == "20261202"
    assert len(pools[0].members) == 2
    assert pools[0].members[0].market_code == "US"

    default = pool_registry.get_pool()
    assert default.pool_id == "SPX"
    assert pool_registry.get_pool("HSI").members[0].equ_ticker == "700 HK Equity"


def test_missing_table_falls_back_to_config(tmp_path, monkeypatch):
    db = tmp_path / "missing.db"
    cfg = tmp_path / "index_pools.json"
    cfg.write_text(
        json.dumps({
            "updated_at": "2026-10-28",
            "pools": [{
                "pool_id": "dev-validation",
                "label": "Dev Validation",
                "description": "fallback",
                "members": [{"equ_ticker": "NVDA US Equity", "exchange": "US"}],
            }],
        }),
        encoding="utf-8",
    )
    _reset(db, config_path=cfg, monkeypatch=monkeypatch)

    pools = pool_registry.load_pools()
    assert [pool.pool_id for pool in pools] == ["dev-validation"]
    assert pools[0].source == "config"
    assert pools[0].members[0].market_code == "US"
    assert pool_registry.get_pool().pool_id == "dev-validation"
