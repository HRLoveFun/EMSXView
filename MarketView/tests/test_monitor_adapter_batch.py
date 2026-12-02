"""Batch monitor quotes: one connection + grouped SQL instead of N+1."""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
REPO_ROOT = API_ROOT.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from data_access import ConnectionManager  # noqa: E402
from data_access.config import DB_RAW_BDIB  # noqa: E402
from platform_data.adapters.monitor import MarketMonitorAdapter  # noqa: E402
from platform_data.contracts.monitor_contracts import MonitorPoolMember  # noqa: E402


def _manager(tmp_path) -> ConnectionManager:
    db = tmp_path / "raw_bdib.db"
    con = sqlite3.connect(db)
    con.execute(
        "CREATE TABLE raw_bdib (equ_ticker TEXT, order_as_of_date TEXT, "
        "mkt_timestamp TEXT, open REAL, high REAL, low REAL, close REAL, volume REAL)"
    )
    con.execute(
        "CREATE TABLE bdib_daily_summary (equ_ticker TEXT, trade_date TEXT, "
        "daily_close REAL, total_volume REAL, adv_5d REAL, adv_20d REAL, "
        "daily_volatility REAL, intraday_volatility REAL)"
    )
    con.executemany(
        "INSERT INTO raw_bdib VALUES (?,?,?,?,?,?,?,?)",
        [
            ("AAA US Equity", "20261128", "15:59:50", 97, 99, 96, 98, 900),
            ("AAA US Equity", "20261201", "09:30:00", 100, 101, 99, 100, 400),
            ("AAA US Equity", "20261201", "15:59:50", 101, 103, 101, 102, 600),
            ("CCC US Equity", "20261201", "10:00:00", 10, 10, 10, 10, 50),
        ],
    )
    con.executemany(
        "INSERT INTO bdib_daily_summary VALUES (?,?,?,?,?,?,?,?)",
        [
            ("AAA US Equity", "20261201", 102, 1000, 900, 800, 30, 0.03),
            ("BBB US Equity", "20261130", 49, 900, 850, 700, 20, 0.02),
            ("BBB US Equity", "20261201", 50, 950, 860, 720, 21, 0.025),
        ],
    )
    con.commit()
    con.close()
    return ConnectionManager(path_overrides={DB_RAW_BDIB: db})


def _member(ticker: str) -> MonitorPoolMember:
    return MonitorPoolMember(
        equ_ticker=ticker, name=None, exchange=ticker.split()[-2], market_code="US",
    )


def test_batch_quotes_match_expected_values(tmp_path):
    adapter = MarketMonitorAdapter(connection_manager=_manager(tmp_path))
    resolved, rows = adapter.get_quotes(
        [_member("AAA US Equity"), _member("BBB US Equity"), _member("CCC US Equity")],
        "20261201",
    )
    assert resolved == "20261201"
    by_ticker = {row.equ_ticker: row for row in rows}

    aaa = by_ticker["AAA US Equity"]
    assert aaa.bar_count == 2
    assert aaa.open == 100
    assert aaa.last == 102
    assert aaa.prev_close == 98  # prior bar close, not baseline
    assert aaa.total_volume == 1000
    assert aaa.adv_20d == 800
    assert aaa.vol_vs_adv20 == 125
    assert aaa.baseline_date == "20261201"

    bbb = by_ticker["BBB US Equity"]
    assert bbb.bar_count == 0
    assert bbb.last is None
    assert bbb.baseline_date == "20261201"
    assert bbb.prev_close == 49  # baseline fallback
    assert "bars" in bbb.gaps

    ccc = by_ticker["CCC US Equity"]
    assert ccc.bar_count == 1
    assert ccc.last == 10
    assert ccc.baseline_date is None
    assert "baseline" in ccc.gaps
    assert "adv20" in ccc.gaps
