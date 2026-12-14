"""监控与报告服务层测试。

覆盖：
- time_range：互斥校验、预设解析、last day 数据日期注入
- metric_coverage：18 指标白名单、覆盖率聚合 SQL、表缺失降级
- bdib_health：双源合并、四级分级（ok/partial/missing/unrecoverable）
- report_aggregator：KPI / 排行 / 直方图 / PWP 曲线
- monitoring router：互斥 422、metrics 白名单 422、响应包装
"""

from __future__ import annotations

import sqlite3
from datetime import date
from pathlib import Path

import pytest

from CostView.src.monitoring import (
    BdibHealthService,
    MetricCoverageService,
    TcaReportAggregator,
    fetch_latest_tca_date,
    get_filter_options,
    resolve_time_range,
    validate_metrics,
)
from CostView.src.monitoring import report_measure as rm
from CostView.src.monitoring.metric_coverage import COMPUTED_METRICS
from data_access.storage.connection import AccessTier, ConnectionManager


# ── Fixtures ──────────────────────────────────────────────────────────────

_TCA_DDL = """
    CREATE TABLE tca_route_summary (
        OrderId TEXT, RouteId TEXT, order_as_of_date TEXT, Exchange TEXT,
        Account TEXT, equ_ticker TEXT, Currency TEXT, Side TEXT,
        Amount REAL, RouteShares REAL, Type TEXT, LimitPrice REAL,
        StopPrice REAL, Broker TEXT, StrategyType TEXT, algo TEXT,
        TraderName TEXT,
        fill_count INTEGER, fill REAL, fill_continuous REAL, fill_close REAL,
        par_rate REAL, par_rate_continuous REAL, par_rate_close REAL,
        p_avg REAL, p_avg_continuous REAL,
        pnl_vwap REAL, pnl_vwap_continuous REAL,
        RPM REAL, RPM_continuous REAL,
        pwp_5 REAL, pwp_10 REAL, pwp_15 REAL, pwp_20 REAL, pwp_25 REAL,
        -- 003-tca-core-benchmarks: Phase 0 核心基准
        p_arrival REAL, p_close REAL, arrival_cost_bps REAL, close_cost_bps REAL,
        opportunity_cost REAL,
        -- 003-tca-core-benchmarks: Phase 1 Wagner IS / 风险 / 冲击
        p_decision REAL, delay_cost REAL, trading_cost REAL, wagner_is REAL,
        wagner_is_bps REAL, cost_stddev REAL, cost_p95 REAL, cost_cvar REAL,
        order_duration_sec REAL, exec_rate_shares_per_min REAL,
        temp_impact_5min_bps REAL, temp_impact_10min_bps REAL,
        temp_impact_30min_bps REAL, perm_impact_bps REAL,
        recovery_truncated INTEGER,
        PRIMARY KEY (OrderId, RouteId, order_as_of_date)
    )
"""


def _insert_route(conn: sqlite3.Connection, order_id: str, oad: str, **overrides) -> None:
    """插入一条最小 tca_route_summary 记录，指标默认有值，可用 overrides 置 None。

    fill 为成交股数（FillShares 口径，非百分比）；par_rate 为 0-1 小数。
    """
    values = {
        "OrderId": order_id, "RouteId": "R1", "order_as_of_date": oad,
        "Exchange": "US", "equ_ticker": "AAPL US Equity", "Side": "BUY",
        "RouteShares": 1000.0, "Broker": "BROKERA", "algo": "VWAP",
        "fill_count": 3, "fill": 900.0, "par_rate": 0.15, "p_avg": 150.0,
        "pnl_vwap": -2.5, "RPM": 0.3,
        "pwp_5": -10.0, "pwp_10": -11.0, "pwp_15": -12.0,
        "pwp_20": -13.0, "pwp_25": -14.0,
    }
    values.update(overrides)
    cols = ", ".join(values)
    placeholders = ", ".join(["?"] * len(values))
    conn.execute(
        f"INSERT INTO tca_route_summary ({cols}) VALUES ({placeholders})",
        list(values.values()),
    )


@pytest.fixture()
def fill_bdib_db(tmp_path: Path) -> Path:
    """含 tca_route_summary 的临时 fill_bdib.db（附 fill_bdib 时序空表）。"""
    db_path = tmp_path / "fill_bdib.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(_TCA_DDL)
    # analyze 完整链路会查 fill_bdib 时序表，建空表满足查询
    conn.execute("""
        CREATE TABLE fill_bdib (
            OrderId TEXT, RouteId TEXT, order_as_of_date TEXT, mkt_timestamp TEXT,
            equ_ticker TEXT, close REAL, fill_px REAL, fill_volume REAL,
            volume REAL, cum_volume_pct REAL, cum_fill_vwap REAL, cum_vwap REAL,
            cum_slippage_bps REAL, cum_tracking_error REAL
        )
    """)
    # 20260803：两条完整记录
    _insert_route(conn, "O1", "20260803")
    _insert_route(conn, "O2", "20260803", Broker="BROKERB", algo="TWAP",
                  equ_ticker="0700 HK Equity", Exchange="HK", pnl_vwap=1.5)
    # 20260804：一条 pnl_vwap/par_rate 为 NULL（模拟 BDIB 缺失）
    _insert_route(conn, "O3", "20260804", pnl_vwap=None, par_rate=None,
                  pwp_5=None, pwp_10=None, pwp_15=None, pwp_20=None, pwp_25=None)
    conn.commit()
    conn.close()
    return db_path


@pytest.fixture()
def mgr(fill_bdib_db: Path, tmp_path: Path) -> ConnectionManager:
    """指向临时数据库的 ConnectionManager。"""
    return ConnectionManager(path_overrides={
        "fill_bdib": fill_bdib_db,
        "processed_fills": tmp_path / "processed_fills.db",
        "raw_bdib": tmp_path / "raw_bdib.db",
    })


# ── 包导出契约 ────────────────────────────────────────────────────────────


class TestPackageExports:
    """__all__ 与 import 必须严格对应（防写侧迁出后残留幽灵导出）。"""

    def test_dunder_all_symbols_resolve(self):
        import CostView.src.monitoring as monitoring

        missing = [name for name in monitoring.__all__ if not hasattr(monitoring, name)]
        assert missing == [], f"__all__ 含不可解析符号（import * 会抛错）: {missing}"
        assert len(monitoring.__all__) == len(set(monitoring.__all__))

    def test_dim_writer_symbols_not_exported(self):
        """维度表写侧符号随 010-extract-pipeline 迁出本仓库，不得再导出。"""
        import CostView.src.monitoring as monitoring

        for ghost in ("DIM_COLUMNS", "ensure_schema", "refresh_dim_values"):
            assert ghost not in monitoring.__all__

    def test_scope_api_exported(self):
        import CostView.src.monitoring as monitoring

        assert monitoring.ReportScope is rm.ReportScope
        assert monitoring.resolve_scope is rm.resolve_scope


# ── time_range ────────────────────────────────────────────────────────────

class TestResolveTimeRange:
    def test_explicit_range(self):
        tr = resolve_time_range("20260101", "20260131")
        assert (tr.start_date, tr.end_date, tr.preset) == ("20260101", "20260131", None)

    def test_conflict_rejected(self):
        with pytest.raises(ValueError, match="不能同时使用"):
            resolve_time_range("20260101", "20260131", "week")

    def test_unpaired_rejected(self):
        with pytest.raises(ValueError, match="必须同时提供"):
            resolve_time_range("20260101", None)

    def test_inverted_range_rejected(self):
        with pytest.raises(ValueError, match="起始日期晚于截止日期"):
            resolve_time_range("20260131", "20260101")

    def test_unknown_preset_rejected(self):
        with pytest.raises(ValueError, match="未知 --last 预设"):
            resolve_time_range(last="bogus")

    def test_default_is_last_day(self):
        tr = resolve_time_range(today=date(2026, 8, 5), latest_data_date="20260803")
        assert (tr.start_date, tr.end_date, tr.preset) == ("20260803", "20260803", "day")

    def test_last_day_requires_data(self):
        with pytest.raises(ValueError, match="tca_route_summary"):
            resolve_time_range(last="day", today=date(2026, 8, 5))

    def test_preset_dates(self):
        today = date(2026, 8, 5)  # 周三
        assert resolve_time_range(last="week", today=today).start_date == "20260727"
        assert resolve_time_range(last="week", today=today).end_date == "20260802"
        assert resolve_time_range(last="month", today=today).start_date == "20260701"
        assert resolve_time_range(last="month", today=today).end_date == "20260731"
        assert resolve_time_range(last="quarter", today=today).start_date == "20260401"
        assert resolve_time_range(last="quarter", today=today).end_date == "20260630"
        assert resolve_time_range(last="year", today=today).start_date == "20250101"
        assert resolve_time_range(last="year", today=today).end_date == "20251231"


# ── metric_coverage ───────────────────────────────────────────────────────

class TestValidateMetrics:
    def test_default_all(self):
        assert validate_metrics(None) == list(COMPUTED_METRICS)
        assert validate_metrics([]) == list(COMPUTED_METRICS)

    def test_subset_keeps_whitelist_order(self):
        assert validate_metrics(["pnl_vwap", "par_rate"]) == ["par_rate", "pnl_vwap"]

    def test_unknown_rejected(self):
        with pytest.raises(ValueError, match="未知指标"):
            validate_metrics(["pnl_vwap", "bogus"])


class TestMetricCoverageService:
    def test_coverage_aggregation(self, mgr: ConnectionManager):
        result = MetricCoverageService(mgr).get_coverage("20260803", "20260804")
        assert len(result["rows"]) == 2
        day1 = result["rows"][0]
        assert day1["date"] == "20260803"
        assert day1["total_routes"] == 2
        assert day1["coverage"]["pnl_vwap"] == 100.0
        day2 = result["rows"][1]
        # 20260804：pnl_vwap 为 NULL → 覆盖率 0
        assert day2["coverage"]["pnl_vwap"] == 0.0
        assert day2["coverage"]["fill"] == 100.0
        assert day2["null_counts"]["pnl_vwap"] == 1

    def test_metrics_subset(self, mgr: ConnectionManager):
        result = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260804", metrics=["pnl_vwap"],
        )
        assert result["metrics"] == ["pnl_vwap"]
        assert "pnl_vwap" in result["bdib_dependent_metrics"]
        assert set(result["rows"][0]["coverage"]) == {"pnl_vwap"}

    def test_credibility_payload_shape(self, mgr: ConnectionManager):
        """210 §4.12：四类检查始终随覆盖率 payload 返回，顺序与声明一致。"""
        result = MetricCoverageService(mgr).get_coverage("20260803", "20260804")
        credibility = result["credibility"]

        assert [c["id"] for c in credibility["checks"]] == [
            "quantity", "participation", "cost_missing", "fill_quality",
        ]
        assert credibility["checked_count"] == 3      # 逐笔质量在报告层恒不检查
        fill_quality = credibility["checks"][3]
        assert fill_quality["checked"] is False
        assert fill_quality["triggered"] is None      # 不用 0 冒充「无问题」
        # 夹具三条路由的 arrival/opportunity/wagner 均为 NULL → 成本缺失全量触发
        assert credibility["checks"][2]["triggered"] == 3

    def test_credibility_payload_when_table_missing(self, tmp_path: Path):
        """表缺失 → 四类全部「未检查」并说明原因（无数据不等于检查通过）。"""
        db_path = tmp_path / "empty_fill_bdib.db"
        sqlite3.connect(str(db_path)).close()
        mgr = ConnectionManager(path_overrides={"fill_bdib": db_path})

        credibility = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803",
        )["credibility"]

        assert credibility["checked_count"] == 0
        assert credibility["triggered_count"] == 0
        assert len(credibility["checks"]) == 4
        assert all(c["checked"] is False and c["note"] for c in credibility["checks"])

    def test_out_of_scope_exchange_excluded_and_sla_exemption(self, tmp_path: Path):
        """P3 口径对齐：白名单外交易所剔除分母；SLA 口径豁免结构内 NULL。

        场景（20260803，白名单内 4 条 + 白名单外 CN 1 条）：
        - O1/O2：多笔非竞价（fill_count>=2，continuous/single_fill 指标有值）
        - O6：纯竞价路由（fill_close >= fill）→ closing_auction 类结构内 NULL
        - O7：单笔路由（fill_count=1）→ single_fill 类结构内 NULL
        - O5(CN)：白名单外 out-of-scope → 从分母剔除
        """
        db_path = tmp_path / "fill_bdib_sla.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        _insert_route(conn, "O1", "20260803",
                      par_rate_continuous=0.2, cost_stddev=0.1)
        _insert_route(conn, "O2", "20260803", fill_count=2,
                      par_rate_continuous=0.2, cost_stddev=0.1)
        _insert_route(conn, "O5", "20260803", Exchange="CN", fill_count=1,
                      par_rate=None, pnl_vwap=None, par_rate_continuous=None)
        _insert_route(conn, "O6", "20260803", fill_count=2, fill=500.0, fill_close=500.0,
                      par_rate_continuous=None)
        _insert_route(conn, "O7", "20260803", fill_count=1,
                      cost_stddev=None, order_duration_sec=None)
        conn.commit()
        conn.close()
        sla_mgr = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })

        result = MetricCoverageService(sla_mgr).get_coverage(
            "20260803", "20260803",
            metrics=["par_rate", "par_rate_continuous", "cost_stddev"],
        )
        row = result["rows"][0]
        # 白名单外 CN 路由不计入分母：4 条而非 5 条
        assert row["total_routes"] == 4
        # par_rate（bdib_cutoff → total 分母）：全有值 → coverage = sla = 100
        assert row["coverage"]["par_rate"] == 100.0
        assert row["sla_coverage"]["par_rate"] == 100.0
        # par_rate_continuous（closing_auction → 分母剔除纯竞价 O6）
        # coverage = 2/4 = 50；sla = 2/3 = 66.67
        assert row["coverage"]["par_rate_continuous"] == 50.0
        assert row["sla_coverage"]["par_rate_continuous"] == 66.67
        # cost_stddev（single_fill → 分母 = fill_count>=2 的 O1/O2/O6）
        # coverage = 2/4 = 50；sla = 2/3 = 66.67
        assert row["coverage"]["cost_stddev"] == 50.0
        assert row["sla_coverage"]["cost_stddev"] == 66.67

    def test_group_by_exchange(self, mgr: ConnectionManager):
        result = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", group_by_exchange=True,
        )
        exchanges = {r["exchange"] for r in result["rows"]}
        assert exchanges == {"US", "HK"}

    def test_missing_table_returns_warning(self, tmp_path: Path):
        empty_mgr = ConnectionManager(path_overrides={
            "fill_bdib": tmp_path / "fill_bdib.db",  # 空库无表
        })
        result = MetricCoverageService(empty_mgr).get_coverage("20260803", "20260804")
        assert result["rows"] == []
        assert "data_source_warning" in result

    def test_latest_date(self, mgr: ConnectionManager):
        assert fetch_latest_tca_date(mgr) == "20260804"


# ── bdib_health ───────────────────────────────────────────────────────────

@pytest.fixture()
def health_dbs(tmp_path: Path) -> dict[str, Path]:
    """构造 processed_fills + raw_bdib 双库场景。

    - 20260803：2 个成交 ticker，raw_bdib 全覆盖 → ok
    - 20260804：2 个成交 ticker，raw_bdib 只有 1 个 → partial
    - 20260805：2 个成交 ticker，raw_bdib 无数据 → missing
    """
    proc_path = tmp_path / "processed_fills.db"
    conn = sqlite3.connect(str(proc_path))
    conn.execute(
        "CREATE TABLE processed_fills (order_as_of_date TEXT, equ_ticker TEXT)"
    )
    conn.executemany(
        "INSERT INTO processed_fills VALUES (?, ?)",
        [
            ("20260803", "AAPL US Equity"), ("20260803", "MSFT US Equity"),
            ("20260804", "AAPL US Equity"), ("20260804", "MSFT US Equity"),
            ("20260805", "AAPL US Equity"), ("20260805", "MSFT US Equity"),
        ],
    )
    conn.commit()
    conn.close()

    bdib_path = tmp_path / "raw_bdib.db"
    conn = sqlite3.connect(str(bdib_path))
    conn.execute(
        "CREATE TABLE raw_bdib (order_as_of_date TEXT, equ_ticker TEXT, close REAL)"
    )
    conn.executemany(
        "INSERT INTO raw_bdib VALUES (?, ?, ?)",
        [
            ("20260803", "AAPL US Equity", 150.0), ("20260803", "MSFT US Equity", 400.0),
            ("20260804", "AAPL US Equity", 151.0),
        ],
    )
    conn.commit()
    conn.close()
    return {"processed_fills": proc_path, "raw_bdib": bdib_path}


class TestBdibHealthService:
    def _service(self, health_dbs: dict[str, Path], tmp_path: Path) -> BdibHealthService:
        mgr = ConnectionManager(path_overrides=health_dbs)
        # parquet_dir 指向不存在目录 → 仅 SQLite 源
        return BdibHealthService(mgr, parquet_dir=tmp_path / "nonexistent_parquet")

    def test_four_level_classification(self, health_dbs, tmp_path: Path):
        service = self._service(health_dbs, tmp_path)
        result = service.get_health("20260803", "20260805", today=date(2026, 8, 5))
        status_by_date = {d["date"]: d["status"] for d in result["dates"]}
        assert status_by_date == {
            "20260803": "ok",
            "20260804": "partial",
            "20260805": "missing",
        }
        summary = result["summary"]
        assert summary["total_dates"] == 3
        assert summary["ok_dates"] == 1
        assert summary["partial_dates"] == 1
        assert summary["missing_dates"] == 1
        assert summary["latest_gap_date"] == "20260805"

    def test_unrecoverable_beyond_retention(self, health_dbs, tmp_path: Path):
        service = self._service(health_dbs, tmp_path)
        # today 远超保留窗口（180 天）→ 缺口全部不可回补
        result = service.get_health("20260803", "20260805", today=date(2027, 6, 1))
        for d in result["dates"]:
            if d["status"] != "ok":
                assert d["status"] == "unrecoverable"
                assert d["retention_days_left"] < 0

    def test_missing_tickers_listed(self, health_dbs, tmp_path: Path):
        service = self._service(health_dbs, tmp_path)
        result = service.get_health("20260804", "20260804", today=date(2026, 8, 5))
        entry = result["dates"][0]
        assert entry["missing_tickers"] == ["MSFT US Equity"]
        assert entry["coverage_pct"] == 50.0

    def test_no_fills_returns_warning(self, health_dbs, tmp_path: Path):
        service = self._service(health_dbs, tmp_path)
        result = service.get_health("20270101", "20270131", today=date(2027, 2, 1))
        assert result["dates"] == []
        assert "data_source_warning" in result

    def test_scope_narrows_scan_to_selected_market(self, tmp_path: Path):
        """健康扫描接受报告作用域：按市场过滤后不再报出其他市场的缺口。

        缺 Exchange 列的历史库仍退化为全量 ticker（见 _load_fill_tickers），
        此处覆盖有列场景：默认白名单含 HK → 缺口；用户口径仅 US → 无缺口。
        """
        proc = tmp_path / "processed_fills_scope.db"
        conn = sqlite3.connect(str(proc))
        conn.execute(
            "CREATE TABLE processed_fills "
            "(order_as_of_date TEXT, equ_ticker TEXT, Exchange TEXT)"
        )
        conn.executemany(
            "INSERT INTO processed_fills VALUES (?, ?, ?)",
            [
                ("20260803", "AAPL US Equity", "US"),
                ("20260803", "0700 HK Equity", "HK"),
            ],
        )
        conn.commit()
        conn.close()

        bdib = tmp_path / "raw_bdib_scope.db"
        conn = sqlite3.connect(str(bdib))
        conn.execute(
            "CREATE TABLE raw_bdib (order_as_of_date TEXT, equ_ticker TEXT, close REAL)"
        )
        # 只有 US 有行情 → 白名单口径下 HK ticker 构成缺口
        conn.execute("INSERT INTO raw_bdib VALUES ('20260803', 'AAPL US Equity', 150.0)")
        conn.commit()
        conn.close()

        service = BdibHealthService(
            ConnectionManager(path_overrides={
                "processed_fills": proc, "raw_bdib": bdib,
                "fill_bdib": tmp_path / "absent_fill_bdib.db",
            }),
            parquet_dir=tmp_path / "nonexistent_parquet",
        )
        today = date(2026, 8, 4)
        default = service.get_health("20260803", "20260803", today=today)
        assert default["dates"][0]["fill_tickers"] == 2
        assert default["dates"][0]["status"] == "partial"
        assert default["scope"]["mode"] == rm.WHITELIST_MODE

        us_only = service.get_health(
            "20260803", "20260803", today=today, scope=rm.resolve_scope("US"),
        )
        assert us_only["scope"]["exchanges"] == ["US"]
        assert us_only["dates"][0]["fill_tickers"] == 1
        assert us_only["dates"][0]["status"] == "ok"


# ── report_aggregator ─────────────────────────────────────────────────────

class TestTcaReportAggregator:
    def test_kpi_and_series(self, mgr: ConnectionManager):
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        kpi = report["kpi"]
        assert kpi["route_count"] == 3
        assert kpi["total_route_shares"] == 3000.0
        assert kpi["weighted_pnl_vwap"] is not None
        assert len(report["daily_series"]) == 2
        assert len(report["pwp_curve"]) == 5

    def test_rankings_grouped(self, tmp_path: Path):
        """排行按 broker/algo 分组（D4：组样本达门槛才上榜，meta 携带门槛口径）。"""
        db_path = tmp_path / "fill_bdib_rank.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        for i in range(6):
            _insert_route(conn, f"RA{i}", "20260803")
            _insert_route(conn, f"RB{i}", "20260803", Broker="BROKERB", algo="TWAP",
                          equ_ticker="0700 HK Equity", Exchange="HK", pnl_vwap=1.5)
        conn.commit()
        conn.close()
        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        broker_names = {r["name"] for r in report["rankings"]["by_broker"]}
        assert broker_names == {"BROKERA", "BROKERB"}
        algo_names = {r["name"] for r in report["rankings"]["by_algo"]}
        assert algo_names == {"VWAP", "TWAP"}
        meta = report["rankings"]["meta"]
        assert meta["min_sample"] == 5
        assert meta["excluded_by_broker"] == 0
        # 双侧输出（D4）：最优/最差列表均存在
        assert report["rankings"]["by_broker_worst"]
        assert report["rankings"]["by_algo_worst"]

    def test_histogram_buckets(self, mgr: ConnectionManager):
        """直方图返回 buckets + 样本量 meta（014：区分样本与全量路由）。"""
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        histogram = report["pnl_vwap_histogram"]
        assert histogram["buckets"]
        assert sum(b["count"] for b in histogram["buckets"]) == 2
        assert histogram["n_used"] == 2
        assert histogram["n_total"] >= histogram["n_used"]

    def test_filters_applied(self, mgr: ConnectionManager):
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", exchange="HK",
        )
        assert report["kpi"]["route_count"] == 1
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", broker="BROKERA",
        )
        assert report["kpi"]["route_count"] == 2

    def test_multivalue_filters(self, mgr: ConnectionManager):
        """逗号分隔多值 → IN 匹配（007 前端多选）。"""
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", exchange="US,HK",
        )
        assert report["kpi"]["route_count"] == 3
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", broker="BROKERA,BROKERB",
        )
        assert report["kpi"]["route_count"] == 3
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", algo="VWAP,TWAP",
        )
        assert report["kpi"]["route_count"] == 3
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", broker="BROKERA,BROKERB", exchange="HK",
        )
        assert report["kpi"]["route_count"] == 1

    def test_kpi_notional(self, mgr: ConnectionManager):
        """总成交金额：notional（本币）+ notional_usd + fx_coverage（007）。

        fixture 无 fx_rate 列 → notional_usd/fx_coverage 为 None（向后兼容）。
        """
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        kpi = report["kpi"]
        # O1(900×150) + O2(900×150) + O3(900×150) = 405000；O2 fill=900? 见 _insert_route 默认 fill=900
        assert kpi["notional"] == pytest.approx(3 * 900.0 * 150.0)
        assert kpi["notional_usd"] is None  # 无 fx_rate 列
        assert kpi["fx_coverage"] is None

    def test_kpi_notional_usd(self, tmp_path: Path):
        """含 fx_rate 列时计算 USD notional 与 fx 覆盖率（007）。"""
        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        # 两条：JP(JPY, fx_rate=0.006) + US(USD, fx_rate=1.0)
        _insert_route(conn, "JP1", "20260803", Exchange="JP", Currency="JPY",
                      fill=1000.0, p_avg=1000.0, fx_rate=0.006)
        _insert_route(conn, "US1", "20260803", Exchange="US", Currency="USD",
                      fill=1000.0, p_avg=100.0, fx_rate=1.0)
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        kpi = report["kpi"]
        # notional 本币 = 1000×1000 + 1000×100 = 1,100,000
        assert kpi["notional"] == pytest.approx(1_100_000.0)
        # notional_usd = 1000×1000×0.006 + 1000×100×1.0 = 6000 + 100000 = 106000
        assert kpi["notional_usd"] == pytest.approx(106_000.0)
        # fx_coverage：USD 换算成功率（两条均可换算）→ 2/2 = 1.0
        # （不再把「USD 本币天然为 1.0」误算为缺汇率而拉低覆盖率）
        assert kpi["fx_coverage"] == pytest.approx(1.0)
        assert kpi["notional_usd_excluded"] is None  # 无被排除路由

    def test_kpi_notional_usd_minor_unit(self, tmp_path: Path):
        """小计价单位货币（GBp/ILs/ZAr）USD 成交金额 ÷100（008）。

        本币 notional 不做修正；仅 USD 换算时对 GBp/ILs/ZAr 乘 0.01。
        注：市场用白名单内的 Bloomberg 代码（LN/IM/SJ/US）—— 报告作用域统一为
        BDIB 白名单后，白名单外市场（如意大利的 IT 写法）不进任何小节的分母。
        """
        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        # GBp：1000×100×1.30×0.01 = 1300；ILs：1000×100×0.28×0.01 = 280
        # ZAr：1000×100×0.055×0.01 = 55；USD：1000×100×1.0 = 100000（不修正）
        _insert_route(conn, "G1", "20260803", Exchange="LN", Currency="GBp",
                      fill=1000.0, p_avg=100.0, fx_rate=1.30)
        _insert_route(conn, "I1", "20260803", Exchange="IM", Currency="ILs",
                      fill=1000.0, p_avg=100.0, fx_rate=0.28)
        _insert_route(conn, "Z1", "20260803", Exchange="SJ", Currency="ZAr",
                      fill=1000.0, p_avg=100.0, fx_rate=0.055)
        _insert_route(conn, "U1", "20260803", Exchange="US", Currency="USD",
                      fill=1000.0, p_avg=100.0, fx_rate=1.0)
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        kpi = report["kpi"]
        # notional_usd = 1300 + 280 + 55 + 100000 = 101635
        assert kpi["notional_usd"] == pytest.approx(101_635.0)
        # 本币 notional 不做 ÷100 修正：1000×100×4 = 400000
        assert kpi["notional"] == pytest.approx(400_000.0)

    def test_kpi_notional_usd_non_usd_missing_fx_excludes_route(self, tmp_path: Path):
        """非 USD 币种 fx_rate 缺失时该 route 贡献被排除（不虚高、不整体置空）。

        KS 市场根因回归：KRW 本币金额若被当作 USD 会虚高 3 个数量级
        （16.74B vs 真实 12M）。修复前 gap sentinel 把整个 KPI 的 notional_usd
        置 NULL（导致「总成交金额(美元)无法计算」）；修复后缺汇率的 route 仅其
        自身贡献为 NULL（SUM 忽略），其余 route 正常计入（此处仅 US 有汇率）。
        """
        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        # KS(KRW, fx_rate=NULL) + US(USD, fx_rate=1.0)：KRW 缺汇率 → 仅该 route 不计入
        _insert_route(conn, "K1", "20260803", Exchange="KS", Currency="KRW",
                      fill=1000.0, p_avg=1000.0, fx_rate=None)
        _insert_route(conn, "U1", "20260803", Exchange="US", Currency="USD",
                      fill=1000.0, p_avg=100.0, fx_rate=1.0)
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        kpi = report["kpi"]
        # 本币 notional 不受影响
        assert kpi["notional"] == pytest.approx(1000 * 1000.0 + 1000 * 100.0)
        # KRW 缺汇率 → 该 route 不计入，仅 US 部分计入（而非整组 NULL）
        assert kpi["notional_usd"] == pytest.approx(100_000.0)
        # fx_coverage：USD 换算成功率 → 1/2 = 0.5（KRW 缺汇率不可换算）
        assert kpi["fx_coverage"] == pytest.approx(0.5)
        # 被排除金额显式可见（KRW 本币 1000×1000），不再静默从总额消失
        assert kpi["notional_usd_excluded"] == pytest.approx(1_000_000.0)

    def test_kpi_notional_usd_usd_missing_fx_defaults_one(self, tmp_path: Path):
        """USD/未知币种 fx_rate 缺失时仍按 1.0 兜底（USD 无需换算）。"""
        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        _insert_route(conn, "U1", "20260803", Exchange="US", Currency="USD",
                      fill=1000.0, p_avg=100.0, fx_rate=None)
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        kpi = report["kpi"]
        # USD 缺汇率 → 1.0 兜底，notional_usd = 本币
        assert kpi["notional_usd"] == pytest.approx(100_000.0)

    def test_market_ranking_non_usd_missing_fx_falls_back_notional(self, tmp_path: Path):
        """有 fx_rate 列但非 USD 缺汇率时，市场排名排序回退到本币 notional。"""
        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        # KS(KRW, fx_rate=NULL, 本币大) + US(USD, fx_rate=1.0, 本币小)
        _insert_route(conn, "K1", "20260803", Exchange="KS", Currency="KRW",
                      fill=1000.0, p_avg=1000.0, fx_rate=None)
        _insert_route(conn, "U1", "20260803", Exchange="US", Currency="USD",
                      fill=1000.0, p_avg=100.0, fx_rate=1.0)
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        ranking = report["market_notional_ranking"]
        # KS 本币成交额更大；notional_usd 因缺汇率排序回退本币 → KS 排第一
        assert [r["exchange"] for r in ranking] == ["KS", "US"]
        assert ranking[0]["notional_usd"] is None
        assert ranking[1]["notional_usd"] == pytest.approx(100_000.0)

    def test_markets_listed(self, mgr: ConnectionManager):
        """markets 清单列出全部市场（忽略 exchange 过滤），按 route 数降序。"""
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        exchanges = {m["exchange"] for m in report["markets"]}
        assert exchanges == {"US", "HK"}
        # US 有 2 条（O1/O3），HK 1 条（O2），US 在前
        assert report["markets"][0]["exchange"] == "US"

    def test_markets_respect_exchange_filter(self, mgr: ConnectionManager):
        """exchange 过滤作用于整个报告（含分市场概览市场清单），不再忽略。"""
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", exchange="HK",
        )
        assert report["kpi"]["route_count"] == 1
        exchanges = {m["exchange"] for m in report["markets"]}
        assert exchanges == {"HK"}

    def test_markets_respect_other_filters(self, mgr: ConnectionManager):
        """broker 过滤作用于市场清单（仅列该 broker 出现的市场）。"""
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", broker="BROKERB",
        )
        exchanges = {m["exchange"] for m in report["markets"]}
        assert exchanges == {"HK"}

    def test_market_notional_ranking(self, mgr: ConnectionManager):
        """按市场成交金额排名：成交额降序 + 中文名（fixture 无 fx_rate → USD 为 None）。"""
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        ranking = report["market_notional_ranking"]
        exchanges = [r["exchange"] for r in ranking]
        assert exchanges == ["US", "HK"]  # US(2 条) 成交额 > HK(1 条)
        assert ranking[0]["name"] == "美国"
        assert ranking[1]["name"] == "香港"
        # 每条含 route 数 / 订单数与成交金额（US 两条路由分属 O1、O3 两张订单）
        assert ranking[0]["route_count"] == 2
        assert ranking[0]["order_count"] == 2
        assert ranking[1]["order_count"] == 1
        assert ranking[0]["notional"] == pytest.approx(2 * 900.0 * 150.0)
        assert ranking[0]["notional_usd"] is None  # 无 fx_rate 列 → USD 不换算

    def test_market_notional_ranking_with_fx_backfill_cte(self, tmp_path: Path):
        """fill_bdib 汇率回填 CTE 启用时排名查询不得因子句同名列歧义报错（回归）。

        主表与 ``_fbfx`` CTE 都有 ``OrderId``；SELECT 若用裸列名，SQLite 会抛
        ``ambiguous column name: OrderId``。真实库同时具备 ``fx_rate`` 列与
        ``fill_bdib`` 表时必现，故需覆盖该分支。
        """
        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute(
            "CREATE TABLE fill_bdib (OrderId TEXT, RouteId TEXT, "
            "order_as_of_date TEXT, fill_volume REAL, fx_rate REAL)"
        )
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        _insert_route(conn, "O1", "20260803", fx_rate=1.0)
        _insert_route(conn, "O2", "20260803", Broker="BROKERB", algo="TWAP",
                      equ_ticker="0700 HK Equity", Exchange="HK", fx_rate=0.128)
        conn.execute(
            "INSERT INTO fill_bdib (OrderId, RouteId, order_as_of_date, "
            "fill_volume, fx_rate) VALUES (?, ?, ?, ?, ?)",
            ("O1", "R1", "20260803", 900.0, 1.0),
        )
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260803")
        ranking = report["market_notional_ranking"]
        assert {r["exchange"] for r in ranking} == {"US", "HK"}
        assert all(r["order_count"] == 1 for r in ranking)

    def test_market_notional_trend(self, mgr: ConnectionManager):
        """按市场成交金额每日趋势：date × exchange。"""
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        trend = report["market_notional_trend"]
        # 3 条路由：US(20260803, 20260804) + HK(20260803)
        assert len(trend) == 3
        assert {p["date"] for p in trend} == {"20260803", "20260804"}
        assert {p["exchange"] for p in trend} == {"US", "HK"}
        assert all(p["name"] in ("美国", "香港") for p in trend)
        # 无 fx_rate 列 → notional_usd 为 None（前端空态兜底）
        assert all(p["notional_usd"] is None for p in trend)

    def test_market_notional_respects_filters(self, mgr: ConnectionManager):
        """排名/趋势均尊重 broker 过滤（仅含该 broker 的市场）。"""
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", broker="BROKERB",
        )
        ranking = report["market_notional_ranking"]
        assert [r["exchange"] for r in ranking] == ["HK"]
        trend = report["market_notional_trend"]
        assert {p["exchange"] for p in trend} == {"HK"}

    def test_filter_options_market_whitelist_applied(
        self, mgr: ConnectionManager, fill_bdib_db: Path,
    ):
        """维度表就绪时市场下拉同样按白名单裁剪（与回退路径同口径，不随部署漂移）。"""
        conn = sqlite3.connect(str(fill_bdib_db))
        conn.execute(
            "CREATE TABLE tca_report_dims "
            "(dim_type TEXT, value TEXT, occurrences INTEGER)"
        )
        conn.executemany(
            "INSERT INTO tca_report_dims VALUES (?, ?, ?)",
            [
                ("exchange", "US", 30), ("exchange", "CN", 20), ("exchange", "HK", 10),
                ("broker", "BROKERA", 5), ("broker", "BROKERB", 3),
            ],
        )
        conn.commit()
        conn.close()

        options = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804",
        )["filter_options"]

        # CN 为白名单外市场（2026-07-16 起移出分析范围）→ 从下拉中裁掉，保序
        assert options["exchanges"] == ["US", "HK"]
        assert options["brokers"] == ["BROKERA", "BROKERB"]

    def test_metric_coverage_embedded(self, mgr: ConnectionManager):
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", metrics=["pnl_vwap"],
        )
        assert report["metric_coverage"]["metrics"] == ["pnl_vwap"]
        assert len(report["metric_coverage"]["rows"]) == 2

    def test_extra_kpis_present(self, mgr: ConnectionManager):
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        extra = report["extra_kpis"]
        # 决策基准 / 风险 / 完成率 均返回（值为 None 或数值）
        assert "arrival_cost_bps" in extra
        assert "wagner_is_bps" in extra
        assert "cost_stddev" in extra
        assert "cost_cvar" in extra
        assert "avg_fill" in extra

    def test_impact_breakdown_present(self, mgr: ConnectionManager):
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        impact = report["impact_breakdown"]
        assert "temp_impact_5min_bps" in impact
        assert "perm_impact_bps" in impact
        assert "close_cost_bps" in impact

    def test_anomaly_routes_detected(self, mgr: ConnectionManager):
        """默认阈值下 O1(par_rate 15%>10) / O2(pnl_vwap 15 / fill 30%) 触发异常。

        阈值测试与填充笔数下限解耦（min_fill_count=0），聚焦阈值判定本身。
        """
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", min_fill_count=0, min_notional_usd=0,
        )
        anomaly = report["anomaly"]
        assert anomaly["count"] == 2
        # 两档严重度：命中 warning 档即入清单（覆盖范围与 ADR-0015 单档时期一致）
        assert all(r["severity"] in ("warning", "critical") for r in anomaly["rows"])
        assert all(h["unit"] for r in anomaly["rows"] for h in r["hits"])

    def test_anomaly_sorted_by_pnl_vwap_and_fill_count(self, mgr: ConnectionManager):
        """异常路由按「严重度优先 + pnl_vwap 升序」排序；fill_count 随行返回。"""
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", min_fill_count=0, min_notional_usd=0,
        )
        rows = report["anomaly"]["rows"]
        rank = {"critical": 0, "warning": 1}
        keys = [
            (rank.get(r["severity"], 2), r["pnl_vwap"])
            for r in rows if r["pnl_vwap"] is not None
        ]
        assert keys == sorted(keys)  # 严重度优先，同档内 pnl_vwap 升序（负 → 正）
        assert all(r["fill_count"] == 3 for r in rows)

    def test_anomaly_min_fill_count_excludes_low_fill(self, mgr: ConnectionManager):
        """填充笔数下限默认 10：algo<>close 且 fill_count<10 的路由不计入异常清单。"""
        # 夹具默认 fill_count=3、algo=VWAP/TWAP → 默认下限即排除全部
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804")
        assert report["anomaly"]["count"] == 0
        # 放宽下限后，阈值命中的路由重新计入
        relaxed = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", min_fill_count=0, min_notional_usd=0,
        )
        assert relaxed["anomaly"]["count"] == 2

    def test_anomaly_min_fill_count_skips_close_algo(self, mgr: ConnectionManager):
        """algo="close" 不受填充笔数下限限制：低 fill_count 仍计入。"""
        import sqlite3
        # 010-extract-pipeline: EMSXView 只读消费者，测试 fixture 用 sqlite3 直写
        conn = sqlite3.connect(str(mgr.get_path("fill_bdib")))
        _insert_route(conn, "CLS", "20260803", algo="close", fill_count=2,
                      pnl_vwap=-2.5, par_rate=0.15)
        conn.commit()
        conn.close()
        report = TcaReportAggregator(mgr).build_report("20260803", "20260804", min_notional_usd=0)
        assert any(r["order_id"] == "CLS" for r in report["anomaly"]["rows"])

    def test_anomaly_min_notional_usd_excludes_low_value(self, tmp_path: Path):
        """成交金额(USD)=fill×p_avg（默认下限 10000）生效：低成交额路由不计入。

        F1：Amount 是委托股数、不参与门槛 —— 此处刻意让 Amount 与成交额**反向**
        （BIG 的 Amount 小、SMALL 的 Amount 大），证明门槛不再读 Amount。
        """
        import sqlite3

        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        # BIG / SMALL 均触发 volume_pct_adv20（par_rate 15% >> 5%），填充笔数达标
        _insert_route(conn, "BIG", "20260803", RouteShares=1000.0, fill=900.0,
                      p_avg=150.0, Amount=5000.0, fx_rate=1.0, fill_count=20,
                      par_rate=0.15, pnl_vwap=-2.5)
        _insert_route(conn, "SMALL", "20260803", RouteShares=1000.0, fill=900.0,
                      p_avg=10.0, Amount=50000.0, fx_rate=1.0, fill_count=20,
                      par_rate=0.15, pnl_vwap=-2.5)
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        # 默认下限 10000：仅 BIG（50000 USD）计入
        default_report = TcaReportAggregator(cm).build_report("20260803", "20260804")
        ids = {r["order_id"] for r in default_report["anomaly"]["rows"]}
        assert ids == {"BIG"}
        # 下限放宽到 0：两条均计入
        relaxed = TcaReportAggregator(cm).build_report(
            "20260803", "20260804", min_notional_usd=0,
        )
        assert {r["order_id"] for r in relaxed["anomaly"]["rows"]} == {"BIG", "SMALL"}

    def test_anomaly_thresholds_overridable(self, mgr: ConnectionManager):
        """放宽 pnl_vwap / fill / par_rate 阈值后无路由触发异常。"""
        thresholds = {
            "pnl_vwap_bps": {"mode": "absolute-above", "warning": 50, "critical": 80},
            "fill_pct": {"mode": "below", "warning": 10, "critical": 5},
            "volume_pct_adv20": {"mode": "above", "warning": 50, "critical": 80},
        }
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260804", thresholds=thresholds, min_fill_count=0, min_notional_usd=0,
        )
        assert report["anomaly"]["count"] == 0

    def test_anomaly_interval_intraday_and_price_move_rules(self, tmp_path: Path):
        """连续参与率 / 连续盈亏 / RPM 三条规则必须能命中（此前 SELECT 未取列而永不触发）。"""
        import sqlite3

        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        _insert_route(
            conn, "R1", "20260803",
            par_rate=0.01, par_rate_continuous=0.40,
            pnl_vwap=-1.0, pnl_vwap_continuous=500.0, RPM=2.0,
            fill=900.0, RouteShares=1000.0, fill_count=3,
        )
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report(
            "20260803", "20260804", min_fill_count=0, min_notional_usd=0,
        )
        row = next((r for r in report["anomaly"]["rows"] if r["order_id"] == "R1"), None)
        assert row is not None
        keys = {h["key"] for h in row["hits"]}
        assert {"volume_pct_interval", "intraday_volatility", "price_movement_pct"} <= keys

    def test_anomaly_empty_on_missing_table(self, tmp_path: Path):
        empty_mgr = ConnectionManager(path_overrides={
            "fill_bdib": tmp_path / "fill_bdib.db",  # 空库无表
        })
        report = TcaReportAggregator(empty_mgr).build_report("20260803", "20260804")
        assert report["anomaly"]["count"] == 0
        assert report["anomaly"]["rows"] == []

    def test_anomaly_fill_pct_uses_completion_rate(self, tmp_path: Path):
        """008: fill_pct 必须用完成率百分比（fill/RouteShares×100）比对阈值，而非原始股数。

        低完成率(30%) + 有本币/USD 成交金额 → 触发 fill_pct 且携带 notional 列；
        成交金额按 F1 口径 = fill × p_avg（300 × 150 = 45,000），与 Amount 无关。
        """
        import sqlite3

        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        _insert_route(
            conn, "O1", "20260803",
            RouteShares=1000.0, fill=900.0, pnl_vwap=-2.5, par_rate=0.15,
        )
        _insert_route(
            conn, "LOW", "20260803", Exchange="US", Currency="USD",
            RouteShares=1000.0, fill=300.0, Amount=150000.0, fx_rate=1.0,
            pnl_vwap=1.0, par_rate=0.01,
        )
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260804", min_fill_count=0, min_notional_usd=0)
        low = next((r for r in report["anomaly"]["rows"] if r["order_id"] == "LOW"), None)
        assert low is not None
        assert any(h["key"] == "fill_pct" for h in low["hits"])
        assert low["notional_local"] == pytest.approx(45_000.0)  # 300 × 150
        assert low["notional_usd"] == pytest.approx(45_000.0)
        assert low["amount_shares"] == pytest.approx(150000.0)   # 委托股数，非金额
        assert low["currency"] == "USD"

    def test_anomaly_notional_usd_missing_fx(self, tmp_path: Path):
        """008: fx_rate 缺失时成交金额(美元)为 None（不回退 1.0）。"""
        import sqlite3

        db_path = tmp_path / "fill_bdib.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        _insert_route(
            conn, "NFX", "20260803", Exchange="KS", Currency="KRW",
            RouteShares=1000.0, fill=900.0, Amount=200000.0, fx_rate=None,
            pnl_vwap=30.0, par_rate=0.01,
        )
        conn.commit()
        conn.close()

        cm = ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(cm).build_report("20260803", "20260804", min_fill_count=0, min_notional_usd=0)
        row = next((r for r in report["anomaly"]["rows"] if r["order_id"] == "NFX"), None)
        assert row is not None
        assert row["notional_local"] == pytest.approx(135_000.0)  # 900 × 150
        assert row["notional_usd"] is None                        # 非 USD 缺汇率


# ── report_dims（筛选维度持久化列表）────────────────────────────────────────


# ── X7：export-html 端到端（zip 打包闭环）──────────────────────────────────


class TestExportHtmlZipClosure:
    """export-html 的 CSV/zip 交付闭环（X7 台账承诺的端到端集成测试）。"""

    @staticmethod
    def _fake_report() -> dict:
        """最小可用报告（含异常明细行，渲染器按 .get 宽松消费）。"""
        return {
            "filters": {"start_date": "20260803", "end_date": "20260803"},
            "kpi": None,
            "anomaly": {
                "count": 2,
                "rows": [
                    {"order_id": "O1", "route_id": "R1", "date": "20260803",
                     "hits": []},
                    {"order_id": "O2", "route_id": "R1", "date": "20260803",
                     "hits": []},
                ],
                "rows_truncated": 0,
                "export_ref": None,
                "throttle": {},
                "data_quality": {"overfill_count": 0, "par_suspect_count": 0},
            },
        }

    def test_export_html_bundles_csv_when_rows_present(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    ):
        import asyncio
        import io
        import zipfile

        from CostView.api.routers import monitoring as monitoring_router
        from fastapi.responses import Response  # noqa: F401  （类型提示用途）

        monkeypatch.setattr(
            monitoring_router.tempfile, "gettempdir", lambda: str(tmp_path),
        )

        async def _fake_build(params: dict):
            return self._fake_report(), False

        monkeypatch.setattr(
            monitoring_router, "_build_report_cached", _fake_build,
        )
        monkeypatch.setattr(
            monitoring_router,
            "_load_health_appendix",
            lambda *a, **k: {"status": "skipped", "reason": "timeout"},
        )

        response = asyncio.run(monitoring_router.export_tca_html(
            start_date="20260803", end_date="20260803",
            last=None, broker=None, algo=None, symbol=None, exchange=None,
            metrics=None, thresholds=None,
            min_fill_count=10, min_notional_usd=10000.0,
        ))

        # 有异常明细 → zip 响应（HTML + CSV 打包），export_ref 回填进 HTML
        assert response.media_type == "application/zip"
        disposition = response.headers["content-disposition"]
        assert "tca_report_20260803_20260803.zip" in disposition
        bundle = zipfile.ZipFile(io.BytesIO(response.body))
        names = bundle.namelist()
        assert any(n.endswith(".html") for n in names)
        csv_names = [n for n in names if n.startswith("anomaly_")]
        assert len(csv_names) == 1
        html = bundle.read([n for n in names if n.endswith(".html")][0]).decode("utf-8")
        assert csv_names[0] in html
        assert "全量明细导出" in html
        csv_content = bundle.read(csv_names[0]).decode("utf-8-sig")
        assert "O1" in csv_content and "O2" in csv_content

    def test_export_html_plain_when_no_rows(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    ):
        """无异常明细 → 纯 HTML 下载（不打包空 CSV）。"""
        import asyncio

        from CostView.api.routers import monitoring as monitoring_router

        async def _fake_build(params: dict):
            report = self._fake_report()
            report["anomaly"]["rows"] = []
            return report, False

        monkeypatch.setattr(
            monitoring_router, "_build_report_cached", _fake_build,
        )
        monkeypatch.setattr(
            monitoring_router,
            "_load_health_appendix",
            lambda *a, **k: {"status": "skipped", "reason": "timeout"},
        )

        response = asyncio.run(monitoring_router.export_tca_html(
            start_date="20260803", end_date="20260803",
            last=None, broker=None, algo=None, symbol=None, exchange=None,
            metrics=None, thresholds=None,
            min_fill_count=10, min_notional_usd=10000.0,
        ))

        assert response.media_type == "text/html; charset=utf-8"
        assert b"<!DOCTYPE html>" in response.body


class TestEvaluateMetrics:
    """210 §4.11：路由级与订单级共用同一套规则评估（不出现两套阈值常量）。"""

    def test_route_and_order_share_engine(self) -> None:
        from CostView.src.monitoring.anomaly_query import (
            ThresholdRules,
            evaluate_metrics,
            order_rule_values,
        )

        rules = ThresholdRules.from_payload(None)
        # 同一条规则：路由级传 completion_rate（小数），订单级传 completion（小数）
        from_route = evaluate_metrics({"fill_pct": 0.5 * 100}, rules)
        from_order = evaluate_metrics(
            order_rule_values({"completion": 0.5, "pnl_vwap": 0.0}), rules,
        )
        assert [hit["key"] for hit in from_route] == ["fill_pct"]
        assert [hit["key"] for hit in from_order] == ["fill_pct"]
        assert from_order[0]["severity"] == "critical"

    def test_hit_value_is_rounded_to_two_decimals(self) -> None:
        from CostView.src.monitoring.anomaly_query import ThresholdRules, evaluate_metrics

        rules = ThresholdRules.from_payload(None)
        hits = {
            hit["key"]: hit["value"]
            for hit in evaluate_metrics(
                {"pnl_vwap_bps": 190.0461, "volume_pct_adv20": 27.8985}, rules,
            )
        }
        assert hits["pnl_vwap_bps"] == 190.05
        assert hits["volume_pct_adv20"] == 27.9

    def test_order_values_skip_unavailable_fields(self) -> None:
        from CostView.src.monitoring.anomaly_query import order_rule_values

        values = order_rule_values({"completion": None, "pnl_vwap": 1.5, "max_par_rate": None})
        assert values == {"pnl_vwap_bps": 1.5}
        # 订单层不可得的规则键不得出现（不伪造 0 参与评估）
        assert "volume_pct_interval" not in values
        assert "order_par_single_gt100" not in values
