"""盘中库跨文件读取与去重测试（232）。

同一 ``trade_date`` 的亚洲数据在 D 文件、美/欧数据在 D+1 文件；读侧必须
合并两个文件、按交易日过滤、按业务键去重。
"""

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

from data_access import IntradayStoreReader  # noqa: E402
from platform_data.contracts import TABLE_COLUMNS  # noqa: E402

TRADE_DATE = "20261210"
NEXT_DATE = "20261211"

TABLES = (
    "bars_10s_t0",
    "intraday_fills",
    "snapshot_t0",
    "intraday_order_snapshots",
    "intraday_raw_fills",
)


def _make_file(root: Path, trade_date: str) -> Path:
    db_dir = root / "intraday"
    db_dir.mkdir(parents=True, exist_ok=True)
    path = db_dir / f"intraday_{trade_date}.db"
    conn = sqlite3.connect(path)
    try:
        for table in TABLES:
            cols = ", ".join(f"{name} TEXT" for name in TABLE_COLUMNS[table])
            conn.execute(f"CREATE TABLE {table} ({cols})")
        conn.commit()
    finally:
        conn.close()
    return path


def _exec(path: Path, sql: str, params: tuple = ()) -> None:
    conn = sqlite3.connect(path)
    try:
        conn.execute(sql, params)
        conn.commit()
    finally:
        conn.close()


def _insert_bar(path: Path, ticker: str, date: str, ts: str, as_of: str,
                source: str = "intraday-j2") -> None:
    _exec(
        path,
        "INSERT INTO bars_10s_t0 "
        "(equ_ticker, order_as_of_date, mkt_timestamp, source, bar_state, as_of, watermark) "
        "VALUES (?,?,?,?,?,?,?)",
        (ticker, date, ts, source, "final", as_of, as_of),
    )


def _seed(root: Path) -> tuple[Path, Path]:
    d = _make_file(root, TRADE_DATE)
    d1 = _make_file(root, NEXT_DATE)

    # D 文件：亚洲时段；含一条同键旧版本，以及一条 D+1 日期的数据（应被过滤）。
    _insert_bar(d, "AAPL US Equity", TRADE_DATE, "09:30:00", "2026-12-10T01:00:00+00:00")
    _insert_bar(d, "AAPL US Equity", TRADE_DATE, "09:30:00", "2026-12-10T02:00:00+00:00")
    _insert_bar(d, "MSFT US Equity", TRADE_DATE, "09:30:00", "2026-12-10T01:00:00+00:00")
    _insert_bar(d, "AAPL US Equity", NEXT_DATE, "09:30:00", "2026-12-11T01:00:00+00:00")
    # D+1 文件：美/欧时段；同键最新版本。
    _insert_bar(d1, "NVDA US Equity", TRADE_DATE, "09:30:00", "2026-12-10T03:00:00+00:00")
    _insert_bar(d1, "AAPL US Equity", TRADE_DATE, "09:30:00", "2026-12-10T03:00:00+00:00")

    _exec(
        d,
        "INSERT INTO intraday_fills (OrderId, RouteId, FillId, order_as_of_date, "
        "source_run_id, ingested_at) VALUES (?,?,?,?,?,?)",
        ("1", "1", "1", TRADE_DATE, "run-old", "2026-12-10T01:00:00+00:00"),
    )
    _exec(
        d1,
        "INSERT INTO intraday_fills (OrderId, RouteId, FillId, order_as_of_date, "
        "source_run_id, ingested_at) VALUES (?,?,?,?,?,?)",
        ("1", "1", "1", TRADE_DATE, "run-new", "2026-12-10T03:00:00+00:00"),
    )
    _exec(
        d1,
        "INSERT INTO intraday_fills (OrderId, RouteId, FillId, order_as_of_date, "
        "source_run_id, ingested_at) VALUES (?,?,?,?,?,?)",
        ("1", "1", "2", TRADE_DATE, "run-new", "2026-12-10T03:00:00+00:00"),
    )

    _exec(
        d,
        "INSERT INTO snapshot_t0 (equ_ticker, trade_date, last_bar_time, volume) "
        "VALUES (?,?,?,?)",
        ("AAPL US Equity", TRADE_DATE, "15:00:00", "100"),
    )
    _exec(
        d1,
        "INSERT INTO snapshot_t0 (equ_ticker, trade_date, last_bar_time, volume) "
        "VALUES (?,?,?,?)",
        ("AAPL US Equity", TRADE_DATE, "16:00:00", "200"),
    )

    _exec(
        d,
        "INSERT INTO intraday_order_snapshots (sequence, trade_date, updated_at, collected_at) "
        "VALUES (?,?,?,?)",
        ("1", TRADE_DATE, "2026-12-10T01:00:00", "2026-12-10T01:00:00"),
    )
    _exec(
        d1,
        "INSERT INTO intraday_order_snapshots (sequence, trade_date, updated_at, collected_at) "
        "VALUES (?,?,?,?)",
        ("1", TRADE_DATE, "2026-12-10T03:00:00", "2026-12-10T03:00:00"),
    )

    _exec(
        d,
        "INSERT INTO intraday_raw_fills (OrderId, RouteId, FillId, order_as_of_date, "
        "source_date, ingested_at, fetched_at) VALUES (?,?,?,?,?,?,?)",
        ("1", "1", "1", TRADE_DATE, TRADE_DATE, "2026-12-10T01:00:00+00:00",
         "2026-12-10T01:00:00+00:00"),
    )
    _exec(
        d1,
        "INSERT INTO intraday_raw_fills (OrderId, RouteId, FillId, order_as_of_date, "
        "source_date, ingested_at, fetched_at) VALUES (?,?,?,?,?,?,?)",
        ("1", "1", "1", TRADE_DATE, TRADE_DATE, "2026-12-10T03:00:00+00:00",
         "2026-12-10T03:00:00+00:00"),
    )
    return d, d1


def test_bars_merge_both_files_and_filter_trade_date(tmp_path):
    _seed(tmp_path)
    reader = IntradayStoreReader(TRADE_DATE, data_dir=tmp_path)
    assert reader.available() is True
    assert [p.name for p in reader.db_paths()] == [
        f"intraday_{TRADE_DATE}.db", f"intraday_{NEXT_DATE}.db",
    ]

    aapl = reader.read_bars_window("AAPL US Equity", "09:30:00", "09:31:00")
    assert len(aapl) == 1  # 两个文件同键 → 去重
    assert aapl[0]["as_of"] == "2026-12-10T03:00:00+00:00"  # 保留最新

    nvda = reader.read_bars_window("NVDA US Equity", "09:30:00", "09:31:00")
    assert len(nvda) == 1  # D+1 文件里的美/欧数据可见

    msft = reader.read_bars_window("MSFT US Equity", "09:30:00", "09:31:00")
    assert len(msft) == 1

    next_day = reader.read_bars_window("AAPL US Equity", "09:30:00", "09:31:00")
    assert all(row["order_as_of_date"] == TRADE_DATE for row in next_day)


def test_bars_prefer_j3_over_j2_at_same_timestamp_only(tmp_path):
    d = _make_file(tmp_path, TRADE_DATE)
    # J2 覆盖更早时段；同一时间戳 J2 与 J3 共存时保留 J3，但不得删除 J3 未覆盖的 J2 行。
    _insert_bar(d, "AAPL US Equity", TRADE_DATE, "09:30:00",
                "2026-12-10T01:00:00+00:00", source="intraday-j2")
    _insert_bar(d, "AAPL US Equity", TRADE_DATE, "09:30:10",
                "2026-12-10T01:00:00+00:00", source="intraday-bar-request-v1")
    _insert_bar(d, "AAPL US Equity", TRADE_DATE, "09:30:10",
                "2026-12-10T02:00:00+00:00", source="intraday-j2")
    rows = IntradayStoreReader(TRADE_DATE, data_dir=tmp_path).read_bars_window(
        "AAPL US Equity", "09:30:00", "09:31:00",
    )
    assert [(row["source"], row["mkt_timestamp"]) for row in rows] == [
        ("intraday-j2", "09:30:00"),
        ("intraday-bar-request-v1", "09:30:10"),
    ]


def test_fills_deduped_across_files(tmp_path):
    _seed(tmp_path)
    rows = IntradayStoreReader(TRADE_DATE, data_dir=tmp_path).read_intraday_fills()
    assert len(rows) == 2
    first = next(row for row in rows if row["FillId"] == "1")
    assert first["source_run_id"] == "run-new"
    assert first["ingested_at"] == "2026-12-10T03:00:00+00:00"


def test_snapshots_and_raw_fills_prefer_latest(tmp_path):
    _seed(tmp_path)
    reader = IntradayStoreReader(TRADE_DATE, data_dir=tmp_path)
    snap = reader.read_snapshot_t0()
    assert len(snap) == 1
    assert snap[0]["volume"] == "200"
    assert snap[0]["last_bar_time"] == "16:00:00"

    orders = reader.read_order_snapshots()
    assert len(orders) == 1
    assert orders[0]["updated_at"] == "2026-12-10T03:00:00"

    raw = reader.read_raw_fills()
    assert len(raw) == 1
    assert raw[0]["ingested_at"] == "2026-12-10T03:00:00+00:00"


def test_dataset_status_counts_across_files(tmp_path):
    d, d1 = _seed(tmp_path)
    reader = IntradayStoreReader(TRADE_DATE, data_dir=tmp_path)
    assert reader.dataset_status("bars_10s_t0") == "ok"
    assert reader.dataset_status("intraday_fills") == "ok"
    # 两个文件都只有表、没有该交易日行 → empty
    _exec(d, "DELETE FROM bars_10s_t0")
    _exec(d1, "DELETE FROM bars_10s_t0")
    assert reader.dataset_status("bars_10s_t0") == "empty"
    # D+1 文件仍有订单快照 → ok
    assert reader.dataset_status("intraday_order_snapshots") == "ok"


def test_available_uses_next_day_file(tmp_path):
    db_dir = tmp_path / "intraday"
    db_dir.mkdir(parents=True)
    (db_dir / f"intraday_{NEXT_DATE}.db").touch()
    assert IntradayStoreReader(TRADE_DATE, data_dir=tmp_path).available() is True
    assert IntradayStoreReader("20261212", data_dir=tmp_path).available() is False
