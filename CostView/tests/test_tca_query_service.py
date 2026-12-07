"""
Unit tests for TcaQueryService.

Tests:
- Filter application (date, order_id, algo, broker, symbol)
- SQL injection safety
- Default date resolution
- fill_bdib empty â†’ data_source_warning
- fill_pct calculation
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest


from CostView.src.tca_query_service import TcaFilters, TcaQueryService
from CostView.src.tca_utils import (
    asset_class_from_ticker,
    bucket_liquidity,
    bucket_time_of_day,
    bucket_volatility,
    resolve_date_defaults,
    safe_percentile,
    std,
)
from CostView.src.tca_query_builder import (
    get_tca_route_summaries,
)


# â”€â”€â”€ Fixtures â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def _make_proc_fills_db(path: str) -> None:
    """Create a minimal processed_fills.db with test data."""
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS processed_fills (
            FillId TEXT, OrderId TEXT, RouteId TEXT,
            mkt_timestamp TEXT, order_as_of_date TEXT,
            local_fill_datetime TEXT, exchange_exec_time TEXT,
            route_as_of_time TEXT, DateTimeOfFill TEXT,
            Broker TEXT, StrategyType TEXT, algo TEXT,
            TraderName TEXT, Exchange TEXT,
            Amount REAL, RouteShares REAL, is_closing_auction INTEGER,
            ExecType TEXT, region TEXT, FillPrice REAL, FillShares REAL,
            PRIMARY KEY (OrderId, RouteId, FillId, order_as_of_date)
        );
        CREATE TABLE IF NOT EXISTS route_registry (
            OrderId TEXT, RouteId TEXT,
            equ_ticker TEXT, Exchange TEXT, ccy_ticker TEXT, Side TEXT,
            count_fill INTEGER, count_broker INTEGER,
            count_algo INTEGER, count_trader INTEGER,
            PRIMARY KEY (OrderId, RouteId)
        );
        CREATE TABLE IF NOT EXISTS order_history (
            OrderId TEXT, order_as_of_date TEXT,
            equ_ticker TEXT, ccy_ticker TEXT, Side TEXT,
            Broker TEXT, algo TEXT, TraderName TEXT, Exchange TEXT,
            route_count INTEGER, fill_count INTEGER,
            total_fill_shares REAL, order_amount REAL, average_fill_price REAL,
            first_fill_time TEXT, last_fill_time TEXT,
            primary_source TEXT, source_priority TEXT,
            refresh_strategy TEXT, source_refreshed_at TEXT, source_lineage TEXT,
            PRIMARY KEY (OrderId, order_as_of_date)
        );
        CREATE TABLE IF NOT EXISTS route_history (
            OrderId TEXT, RouteId TEXT, order_as_of_date TEXT,
            equ_ticker TEXT, ccy_ticker TEXT, Side TEXT,
            Broker TEXT, algo TEXT, TraderName TEXT, Exchange TEXT,
            fill_count INTEGER, total_fill_shares REAL,
            order_amount REAL, route_shares REAL, average_fill_price REAL,
            first_fill_time TEXT, last_fill_time TEXT,
            primary_source TEXT, source_priority TEXT,
            refresh_strategy TEXT, source_refreshed_at TEXT, source_lineage TEXT,
            PRIMARY KEY (OrderId, RouteId, order_as_of_date)
        );
        CREATE TABLE IF NOT EXISTS route_event_history (
            event_id TEXT PRIMARY KEY,
            OrderId TEXT, RouteId TEXT, FillId TEXT, order_as_of_date TEXT,
            event_timestamp TEXT, event_type TEXT, event_source TEXT,
            event_action TEXT, ExecType TEXT, Broker TEXT, algo TEXT,
            TraderName TEXT, Exchange TEXT, equ_ticker TEXT, ccy_ticker TEXT,
            Side TEXT, FillPrice REAL, FillShares REAL, Amount REAL, RouteShares REAL,
            source_refreshed_at TEXT, refresh_strategy TEXT, source_lineage TEXT
        );

        INSERT INTO processed_fills VALUES
            ('F1','O1','R1','20260418 10:00:00','20260418','2026-04-18 10:00:00',
             '10:00:00','10:00:00','2026-04-18T10:00:00',
             'BrokerA','VWAP','VWAP','Trader1','US',
             1000.0,500.0,0,'FILL','US',50.00,500.0),
            ('F2','O1','R1','20260418 10:10:00','20260418','2026-04-18 10:10:00',
             '10:10:00','10:10:00','2026-04-18T10:10:00',
             'BrokerA','VWAP','VWAP','Trader1','US',
             1000.0,500.0,0,'FILL','US',50.50,500.0),
            ('F3','O2','R2','20260418 11:00:00','20260418','2026-04-18 11:00:00',
             '11:00:00','11:00:00','2026-04-18T11:00:00',
             'BrokerB','TWAP','TWAP','Trader2','US',
             2000.0,1000.0,0,'FILL','US',100.00,1000.0);

        INSERT INTO route_registry VALUES
            ('O1','R1','AAPL US Equity','US','USD US Curncy','Buy',2,1,1,1),
            ('O2','R2','MSFT US Equity','US','USD US Curncy','Sell',1,1,1,1);

        INSERT INTO order_history VALUES
            ('O1','20260418','AAPL US Equity','USD US Curncy','Buy','BrokerA','VWAP','Trader1','US',1,2,1000.0,1000.0,50.25,'2026-04-18 10:00:00','2026-04-18 10:10:00','costview.fill-rollup','costview.fill-rollup > executionview.orders_projection','rebuild-per-processed-date','2026-04-23T12:00:00','processed_fills -> order_history'),
            ('O2','20260418','MSFT US Equity','USD US Curncy','Sell','BrokerB','TWAP','Trader2','US',1,1,1000.0,2000.0,100.0,'2026-04-18 11:00:00','2026-04-18 11:00:00','costview.fill-rollup','costview.fill-rollup > executionview.orders_projection','rebuild-per-processed-date','2026-04-23T12:00:00','processed_fills -> order_history');

        INSERT INTO route_history VALUES
            ('O1','R1','20260418','AAPL US Equity','USD US Curncy','Buy','BrokerA','VWAP','Trader1','US',2,1000.0,1000.0,500.0,50.25,'2026-04-18 10:00:00','2026-04-18 10:10:00','costview.fill-rollup','costview.fill-rollup > executionview.routes_projection','rebuild-per-processed-date','2026-04-23T12:00:00','processed_fills -> route_history'),
            ('O2','R2','20260418','MSFT US Equity','USD US Curncy','Sell','BrokerB','TWAP','Trader2','US',1,1000.0,2000.0,1000.0,100.0,'2026-04-18 11:00:00','2026-04-18 11:00:00','costview.fill-rollup','costview.fill-rollup > executionview.routes_projection','rebuild-per-processed-date','2026-04-23T12:00:00','processed_fills -> route_history');

        INSERT INTO route_event_history VALUES
            ('fill:O1:R1:F1:20260418','O1','R1','F1','20260418','2026-04-18 10:00:00','FILL','emsx.history:GetFills','FILL','FILL','BrokerA','VWAP','Trader1','US','AAPL US Equity','USD US Curncy','Buy',50.0,500.0,1000.0,500.0,'2026-04-23T12:00:00','append-per-fill','emsx.history:GetFills > executionview.audit_events'),
            ('fill:O1:R1:F2:20260418','O1','R1','F2','20260418','2026-04-18 10:10:00','FILL','emsx.history:GetFills','FILL','FILL','BrokerA','VWAP','Trader1','US','AAPL US Equity','USD US Curncy','Buy',50.5,500.0,1000.0,500.0,'2026-04-23T12:00:00','append-per-fill','emsx.history:GetFills > executionview.audit_events'),
            ('fill:O2:R2:F3:20260418','O2','R2','F3','20260418','2026-04-18 11:00:00','FILL','emsx.history:GetFills','FILL','FILL','BrokerB','TWAP','Trader2','US','MSFT US Equity','USD US Curncy','Sell',100.0,1000.0,2000.0,1000.0,'2026-04-23T12:00:00','append-per-fill','emsx.history:GetFills > executionview.audit_events');
    """)
    conn.commit()
    conn.close()


def _make_fill_bdib_db(path: str, empty: bool = False) -> None:
    """Create a minimal fill_bdib.db with optional test data and tca_route_summary."""
    conn = sqlite3.connect(path)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS fill_bdib (
            OrderId TEXT, RouteId TEXT, order_as_of_date TEXT, mkt_timestamp TEXT,
            equ_ticker TEXT, ccy_ticker TEXT, fill_volume REAL, fill_px REAL,
            open REAL, high REAL, low REAL, close REAL,
            volume REAL, value REAL, vwap REAL, log_chg_pct_10s REAL,
            fx_rate REAL, cum_vwap REAL, cum_fill_vwap REAL,
            cum_slippage_bps REAL, cum_slippage_usd REAL,
            cum_volume_pct REAL, cum_tracking_error REAL,
            cum_info_ratio REAL, cum_interval_volatility REAL,
            standard_cum_interval_volatility REAL,
            PRIMARY KEY (OrderId, RouteId, order_as_of_date, mkt_timestamp)
        )
    """)
    if not empty:
        conn.execute("""
            INSERT INTO fill_bdib VALUES
                ('O1','R1','20260418','20260418 10:10:00',
                 'AAPL US Equity','USD US Curncy',500.0,50.25,
                 50.0,51.0,49.5,50.5,
                 1000000.0,50250000.0,50.1,0.001,
                 1.0,50.1,50.25,-30.0,-150.0,
                 0.02,-28.0,0.15,0.18,0.20)
        """)
    conn.commit()
    _make_tca_route_summary_table(conn, empty)
    conn.close()


def _make_tca_route_summary_table(conn: sqlite3.Connection, empty: bool) -> None:
    """Create tca_route_summary table in fill_bdib.db and insert fixture rows."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS tca_route_summary (
            OrderId TEXT, RouteId TEXT, order_as_of_date TEXT,
            Exchange TEXT, Account TEXT, equ_ticker TEXT, Currency TEXT,
            Side TEXT, Amount REAL, RouteShares REAL, Type TEXT,
            LimitPrice REAL, StopPrice REAL, Broker TEXT, StrategyType TEXT,
            algo TEXT, TraderName TEXT,
            fill_count INTEGER, fill REAL, fill_continuous REAL, fill_close REAL,
            par_rate REAL, par_rate_continuous REAL, par_rate_close REAL,
            p_avg REAL, p_avg_continuous REAL,
            pnl_vwap REAL, pnl_vwap_continuous REAL,
            RPM REAL, RPM_continuous REAL,
            pwp_5 REAL, pwp_10 REAL, pwp_15 REAL, pwp_20 REAL, pwp_25 REAL,
            PRIMARY KEY (OrderId, RouteId, order_as_of_date)
        )
    """)
    if empty:
        return
    conn.execute("""
        INSERT INTO tca_route_summary VALUES
            ('O1','R1','20260418','US',NULL,'AAPL US Equity','USD','Buy',
             1000.0,500.0,NULL,NULL,NULL,'BrokerA','VWAP','VWAP','Trader1',
             2,100.0,100.0,0.0,
             0.0002173913,0.0002173913,NULL,
             50.25,50.25,
             -28.0,-28.0,
             0.20,0.20,
             NULL,NULL,NULL,NULL,NULL),
            ('O2','R2','20260418','US',NULL,'MSFT US Equity','USD','Sell',
             2000.0,1000.0,NULL,NULL,NULL,'BrokerB','TWAP','TWAP','Trader2',
             1,50.0,50.0,0.0,
             NULL,NULL,NULL,
             100.0,100.0,
             NULL,NULL,
             NULL,NULL,
             NULL,NULL,NULL,NULL,NULL)
    """)
    conn.commit()



def _make_raw_bdib_db(path: str) -> None:
    """Create a minimal raw_bdib.db."""
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS raw_bdib (
            equ_ticker TEXT, order_as_of_date TEXT, mkt_timestamp TEXT,
            open REAL, high REAL, low REAL, close REAL,
            volume REAL, num_trds REAL, value REAL,
            fetched_at TEXT, source TEXT,
            PRIMARY KEY (equ_ticker, order_as_of_date, mkt_timestamp)
        );
        CREATE TABLE IF NOT EXISTS bdib_daily_summary (
            equ_ticker TEXT, trade_date TEXT,
            total_volume REAL, daily_vwap REAL, daily_volatility REAL,
            adv_5d REAL, adv_20d REAL, computed_at TEXT,
            daily_close REAL, intraday_volatility REAL,
            PRIMARY KEY (equ_ticker, trade_date)
        );

        INSERT INTO raw_bdib VALUES
            ('AAPL US Equity','20260418','20260418 09:50:00',49.5,50.0,49.0,49.8,500000.0,500,24900000.0,datetime('now'),'bloomberg'),
            ('AAPL US Equity','20260418','20260418 10:00:00',50.0,50.5,49.8,50.1,600000.0,600,30060000.0,datetime('now'),'bloomberg'),
            ('AAPL US Equity','20260418','20260418 10:10:00',50.1,51.0,50.0,50.5,700000.0,700,35350000.0,datetime('now'),'bloomberg');

        INSERT INTO bdib_daily_summary VALUES
            ('AAPL US Equity','20260418',5000000.0,50.1,0.20,4800000.0,4600000.0,datetime('now'),50.5,1.25);
    """)
    conn.commit()
    conn.close()


def _make_raw_fills_db(path: str) -> None:
    """Create a minimal raw_fills.db."""
    conn = sqlite3.connect(path)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS raw_fills (
            OrderId TEXT, Account TEXT, SecurityName TEXT, Ticker TEXT,
            Exchange TEXT, Currency TEXT, Side TEXT, Amount TEXT,
            NyOrderCreateAsOfDateTime TEXT, Type TEXT, LimitPrice REAL,
            Broker TEXT, StopPrice REAL, StrategyType TEXT,
            TraderName TEXT, TraderUuid TEXT, RouteId TEXT,
            NyTranCreateAsOfDateTime TEXT, RouteShares TEXT, FillId TEXT,
            ExecType TEXT, DateTimeOfFill TEXT, FillPrice TEXT,
            FillShares TEXT, LastCapacity TEXT, LastMarket TEXT,
            Liquidity TEXT, LocalExchangeSymbol TEXT,
            -- 5 个派生列自 v2 修复起停止写入，但保留列以避免破坏现有测试/查询
            order_as_of_date TEXT, order_as_of_time TEXT,
            exchange_exec_time TEXT, route_as_of_time TEXT,
            local_fill_datetime TEXT,
            source_date TEXT, fetched_at TEXT, ingested_at TEXT,
            PRIMARY KEY (OrderId, RouteId, FillId)
        )
    """)
    conn.executemany(
        "INSERT OR IGNORE INTO raw_fills (OrderId, RouteId, FillId, Amount, FillShares) VALUES (?,?,?,?,?)",
        [
            ("O1", "R1", "F1", "1000", "500"),
            ("O1", "R1", "F2", "1000", "500"),
            ("O2", "R2", "F3", "2000", "1000"),
        ],
    )
    conn.commit()
    conn.close()


@pytest.fixture
def tmp_dbs(tmp_path: Path):
    """创建 TCA 查询主路径实际用到的测试库，并返回全部路径。

    010-extract-pipeline 后现行主路径只读 ``tca_route_summary``（随
    ``processed_fills.db`` 建入）与 ``fill_bdib.db``；``raw_bdib.db`` /
    ``raw_fills.db`` 在本文件的用例上已无消费点，故不再建库——仅保留路径占位
    以维持 ``TcaQueryService`` 的构造参数契约（缺库 / 空库行为由另行自建完整
    夹具的用例显式覆盖）。``processed_fills.db`` 仍保留 ``route_registry`` 表：
    SQL 注入用例正是断言注入串未能破坏它。
    """
    proc = str(tmp_path / "processed_fills.db")
    bdib = str(tmp_path / "fill_bdib.db")
    raw_bdib = str(tmp_path / "raw_bdib.db")     # 不建库：主路径无消费方
    raw_fills = str(tmp_path / "raw_fills.db")   # 同上

    _make_proc_fills_db(proc)
    _make_fill_bdib_db(bdib)

    return proc, bdib, raw_bdib, raw_fills


def _make_service(tmp_dbs) -> TcaQueryService:
    proc, bdib, raw_bdib, raw_fills = tmp_dbs
    return TcaQueryService(
        proc_fills_db_path=proc,
        fill_bdib_db_path=bdib,
        raw_bdib_db_path=raw_bdib,
        raw_fills_db_path=raw_fills,
    )


# â”€â”€â”€ Tests â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

class TestTcaFilters:
    def test_default_date_resolution(self):
        """Empty filters should resolve to the last weekday."""
        from datetime import date, timedelta
        filters = TcaFilters()
        resolved = resolve_date_defaults(filters)
        assert resolved.start_date is not None
        assert resolved.end_date is not None
        # Resolved date should be a weekday â‰¤ today
        d = date.fromisoformat(
            f"{resolved.start_date[:4]}-{resolved.start_date[4:6]}-{resolved.start_date[6:]}"
        )
        assert d < date.today()
        assert d.weekday() < 5  # Mon-Fri

    def test_explicit_dates_not_overridden(self):
        filters = TcaFilters(start_date="20260401", end_date="20260415")
        resolved = resolve_date_defaults(filters)
        assert resolved.start_date == "20260401"
        assert resolved.end_date == "20260415"

    def test_order_id_filter_prevents_default(self):
        """When order_ids are set, date defaults should not apply."""
        filters = TcaFilters(order_ids=["O1"])
        resolved = resolve_date_defaults(filters)
        assert resolved.start_date is None
        assert resolved.end_date is None


class TestSqlInjectionSafety:
    """Verify that malicious filter values cannot execute arbitrary SQL."""

    INJECTION_STRINGS = [
        "'; DROP TABLE processed_fills; --",
        "\" OR 1=1 --",
        "1' UNION SELECT 1,2,3 --",
        "'; INSERT INTO route_registry VALUES('x','x','x','x','x','x',0,0,0,0); --",
    ]

    def test_order_id_injection(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        for payload in self.INJECTION_STRINGS:
            filters = TcaFilters(order_ids=[payload])
            rows, total = get_tca_route_summaries(svc._mgr, filters)
            # Must return 0 rows (payload doesn't match real data)
            assert total == 0, f"Injection payload returned rows: {payload!r}"

    def test_algo_injection(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        for payload in self.INJECTION_STRINGS:
            filters = TcaFilters(start_date="20260418", end_date="20260418", algo=payload)
            rows, total = get_tca_route_summaries(svc._mgr, filters)
            assert total == 0, f"Injection payload returned rows: {payload!r}"

    def test_broker_injection(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        for payload in self.INJECTION_STRINGS:
            filters = TcaFilters(start_date="20260418", end_date="20260418", broker=payload)
            rows, total = get_tca_route_summaries(svc._mgr, filters)
            assert total == 0

    def test_symbol_injection(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        for payload in self.INJECTION_STRINGS:
            filters = TcaFilters(start_date="20260418", end_date="20260418", symbol=payload)
            rows, total = get_tca_route_summaries(svc._mgr, filters)
            assert total == 0

    def test_route_summary_table_still_exists(self, tmp_dbs):
        """After injection attempts the table must still exist."""
        svc = _make_service(tmp_dbs)
        # Try the most aggressive payload
        filters = TcaFilters(order_ids=["'; DROP TABLE tca_route_summary; --"])
        try:
            get_tca_route_summaries(svc._mgr, filters)
        except Exception:
            pass
        # If table was dropped, this query would return 0 (table missing)
        rows, total = get_tca_route_summaries(
            svc._mgr, TcaFilters(start_date="20260418", end_date="20260418")
        )
        assert total == 2, "tca_route_summary was modified by injection attempt"


class TestFillBdibEmpty:
    def test_data_source_warning_when_empty(self, tmp_path: Path):
        """If tca_route_summary is empty, report must include data_source_warning."""
        proc = str(tmp_path / "processed_fills.db")
        bdib = str(tmp_path / "fill_bdib_empty.db")
        raw_bdib = str(tmp_path / "raw_bdib.db")
        raw_fills = str(tmp_path / "raw_fills.db")

        _make_proc_fills_db(proc)
        _make_fill_bdib_db(bdib, empty=True)
        _make_raw_bdib_db(raw_bdib)
        _make_raw_fills_db(raw_fills)

        svc = TcaQueryService(
            proc_fills_db_path=proc,
            fill_bdib_db_path=bdib,
            raw_bdib_db_path=raw_bdib,
            raw_fills_db_path=raw_fills,
        )
        filters = TcaFilters(start_date="20260418", end_date="20260418")
        report = svc.build_tca_report(filters)
        assert report.data_source_warning is not None
        assert "tca_route_summary" in report.data_source_warning.lower()

    def test_zero_match_warning_is_not_empty_table_message(self, tmp_dbs):
        """筛选零命中 ≠ 整表为空：不得误报 pipeline stage 5.5 未运行。"""
        svc = _make_service(tmp_dbs)
        report = svc.build_tca_report(
            TcaFilters(broker="NO_SUCH_BROKER", aggregation="per_order"),
            include_time_series=False,
        )
        assert report.total_orders == 0
        warning = report.data_source_warning or ""
        assert "no routes matched" in warning
        assert "pipeline stage 5.5" not in warning


class TestBuildTcaReport:
    def test_report_structure(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(
            start_date="20260418", end_date="20260418",
            order_ids=["O1"]
        )
        report = svc.build_tca_report(filters)
        assert report.total_orders == 1
        assert len(report.orders) == 1
        route = report.orders[0]
        assert route.OrderId == "O1"
        assert route.equ_ticker == "AAPL US Equity"
        assert route.fill == pytest.approx(100.0)
        # 新 schema 下 orders 直接是 TcaRouteSummary，不再嵌套 routes
        assert route.RouteId == "R1"


    def test_report_adv_from_summary(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(
            start_date="20260418", end_date="20260418",
            order_ids=["O1"]
        )
        report = svc.build_tca_report(filters)
        route = report.orders[0]
        # par_rate 替代旧 volume_pct_adv20，直接来自 tca_route_summary
        assert route.par_rate is not None
        assert route.par_rate_continuous is not None


    def test_report_uses_filled_volume_for_adv_percentages(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        report = svc.build_tca_report(
            TcaFilters(start_date="20260418", end_date="20260418", order_ids=["O1"])
        )

        route = report.orders[0]
        # par_rate 为 0-1 小数，旧百分比需乘以 100
        assert route.par_rate == pytest.approx(1000.0 / 4600000.0)


    def test_report_uses_rpm_for_daily_volatility_proxy(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        report = svc.build_tca_report(
            TcaFilters(start_date="20260418", end_date="20260418", order_ids=["O1"])
        )

        route = report.orders[0]
        # 新 schema 用 RPM 代理 daily_volatility（见 scorecard 聚合逻辑）
        assert route.RPM == pytest.approx(0.20)


    def test_report_filters_reflected(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(start_date="20260418", end_date="20260418", algo="VWAP")
        report = svc.build_tca_report(filters)
        assert report.filters["algo"] == "VWAP"
        assert report.filters["start_date"] == "20260418"



# --- Scorecard tests ---------------------------------------------------------

from CostView.src.tca_query_service import ScorecardFilters


class TestScorecardBucketing:
    def test_time_of_day_buckets(self):
        assert bucket_time_of_day("09:45:00")[0] == "open"
        assert bucket_time_of_day("10:30:00")[0] == "mid"
        assert bucket_time_of_day("15:30:00")[0] == "close"
        assert bucket_time_of_day(None)[0] == "unknown"

    def test_liquidity_buckets(self):
        assert bucket_liquidity(0.4)[0] == "low"
        assert bucket_liquidity(3.0)[0] == "mid"
        assert bucket_liquidity(9.0)[0] == "high"
        assert bucket_liquidity(None)[0] == "unknown"

    def test_volatility_buckets(self):
        # 028：入参为**年化百分比**（阈值 25/40，与 market.py 解读同一列的口径一致）
        assert bucket_volatility(20.0)[0] == "calm"
        assert bucket_volatility(30.0)[0] == "typical"
        assert bucket_volatility(50.0)[0] == "stressed"
        assert bucket_volatility(None)[0] == "unknown"

    def test_asset_class_derivation(self):
        assert asset_class_from_ticker("AAPL US Equity")[0] == "equity"
        assert asset_class_from_ticker("EURUSD Curncy")[0] == "fx"
        assert asset_class_from_ticker(None)[0] == "unknown"


class TestScorecardStatistics:
    def test_safe_percentile_handles_singletons(self):
        assert safe_percentile([5.0], 95) == 5.0
        assert safe_percentile([], 50) is None

    def test_safe_percentile_interpolates(self):
        values = [0.0, 10.0, 20.0, 30.0, 40.0]
        assert safe_percentile(values, 50) == pytest.approx(20.0)
        assert safe_percentile(values, 95) == pytest.approx(38.0)

    def test_safe_stddev_requires_multiple(self):
        assert std([5.0]) is None
        assert std([1.0, 3.0]) == pytest.approx(1.4142135, rel=1e-4)


class TestBuildScorecard:
    def test_invalid_cohort_raises(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        with pytest.raises(ValueError):
            svc.build_scorecard(ScorecardFilters(cohort="not_a_real_cohort"))

    def test_broker_strategy_cohort(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        report = svc.build_scorecard(
            ScorecardFilters(
                cohort="broker_strategy",
                start_date="20260418",
                end_date="20260418",
                min_sample_size=1,
            )
        )
        assert report.cohort == "broker_strategy"
        assert report.total_orders_considered == 2
        assert report.total_orders_capped is False
        labels = {c.cohort_label for c in report.cohorts}
        # Only O1 (BrokerA/VWAP) has fill_bdib metrics in the fixture; O2 is
        # silently skipped because it lacks both exec_price and tracking error.
        assert "BrokerA | VWAP" in labels
        assert all(c.sample_size == 1 for c in report.cohorts)
        assert all(c.sample_size_warning is False for c in report.cohorts)

    def test_broker_cohort_sample_warning(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        report = svc.build_scorecard(
            ScorecardFilters(
                cohort="broker",
                start_date="20260418",
                end_date="20260418",
                min_sample_size=5,
            )
        )
        assert all(c.sample_size_warning for c in report.cohorts)
        assert all("sample_size" in c.anomaly_flags for c in report.cohorts)

    def test_strategy_cohort_stats_match_order(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        report = svc.build_scorecard(
            ScorecardFilters(
                cohort="strategy",
                start_date="20260418",
                end_date="20260418",
                order_ids=["O1"],
                min_sample_size=1,
            )
        )
        assert len(report.cohorts) == 1
        cohort = report.cohorts[0]
        assert cohort.cohort_label == "VWAP"
        assert cohort.sample_size == 1
        # Median and avg of a single sample equal the sample value.
        assert cohort.median_tracking_error_bps == cohort.avg_tracking_error_bps
        # Stddev is undefined for a single sample.
        assert cohort.stddev_tracking_error_bps is None

    def test_empty_bdib_reports_warning(self, tmp_path: Path):
        proc = str(tmp_path / "processed_fills.db")
        bdib = str(tmp_path / "fill_bdib_empty.db")
        raw_bdib = str(tmp_path / "raw_bdib.db")
        raw_fills = str(tmp_path / "raw_fills.db")
        _make_proc_fills_db(proc)
        _make_fill_bdib_db(bdib, empty=True)
        _make_raw_bdib_db(raw_bdib)
        _make_raw_fills_db(raw_fills)
        svc = TcaQueryService(
            proc_fills_db_path=proc,
            fill_bdib_db_path=bdib,
            raw_bdib_db_path=raw_bdib,
            raw_fills_db_path=raw_fills,
        )
        report = svc.build_scorecard(
            ScorecardFilters(
                cohort="broker",
                start_date="20260418",
                end_date="20260418",
                min_sample_size=1,
            )
        )
        assert report.data_source_warning is not None
        assert report.cohorts == []

    def test_filters_serialized_in_report(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        report = svc.build_scorecard(
            ScorecardFilters(
                cohort="broker",
                start_date="20260418",
                end_date="20260418",
                min_sample_size=3,
            )
        )
        assert report.filters["cohort"] == "broker"
        assert report.filters["start_date"] == "20260418"
        assert report.min_sample_size == 3


# --- 多值维度筛选（与 Report / Trader / Brief 统一语义）-------------------------

class TestMultiValueDimensionFilters:
    """algo / broker / symbol 支持多值（IN），与 Report 侧 dimension_condition 同口径。

    共用筛选面板要求同一字段跨子模块逻辑统一：TCA 侧此前是单值 `=`,
    多选下会静默只取一个值（甚至整体不匹配），必须改为多值。
    """

    def test_algo_multi_value_matches_both(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(
            start_date="20260418", end_date="20260418", algo=["VWAP", "TWAP"],
        )
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 2

    def test_broker_multi_value_matches_both(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(
            start_date="20260418", end_date="20260418", broker=["BrokerA", "BrokerB"],
        )
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 2

    def test_symbol_multi_value_matches_both(self, tmp_dbs):
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(
            start_date="20260418", end_date="20260418",
            symbol=["AAPL US Equity", "MSFT US Equity"],
        )
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 2

    def test_multi_value_subset_narrows(self, tmp_dbs):
        """多值只命中其中一个时按 IN 收窄，不得退化为全量。"""
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(
            start_date="20260418", end_date="20260418", algo=["VWAP", "NOPE"],
        )
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 1
        assert rows[0]["algo"] == "VWAP"

    def test_single_string_still_supported(self, tmp_dbs):
        """单值字符串保持兼容（CLI / 脚本 / 旧前端仍传 str）。"""
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(start_date="20260418", end_date="20260418", algo="VWAP")
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 1

    def test_comma_string_is_multi_value(self, tmp_dbs):
        """逗号分隔字符串与 Report 侧同口径：按多值 IN 处理。"""
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(start_date="20260418", end_date="20260418", algo="VWAP,TWAP")
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 2

    def test_empty_list_does_not_filter(self, tmp_dbs):
        """空列表 = 不过滤（与「未设置」等价），不得变成 `IN ()` 语法错误或零匹配。"""
        svc = _make_service(tmp_dbs)
        filters = TcaFilters(start_date="20260418", end_date="20260418", algo=[])
        rows, total = get_tca_route_summaries(svc._mgr, filters)
        assert total == 2
