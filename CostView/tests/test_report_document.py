"""统一报告文档模型 + 双渲染器 manfiest/格式化 parity 护栏。

覆盖 P1-P3：
- REPORT_SECTIONS 与共享 fixture ``report_sections.json`` 一致（前端 vitest 同源校验）；
- build_report_document 装配共享展示块与规范化顺序；
- HTML 渲染包含全部 present 小节的 ``data-section-id`` 锚点且顺序一致；
- 共享格式化与前端共用同一份 ``report_format_golden.json``（前端 report-format.test.ts 同源）。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from CostView.src.monitoring import report_document as rd
from CostView.src.monitoring.tca_report_html import render_report_html

_FIXTURES = Path(__file__).parent / "fixtures"


def _fixture(name: str) -> dict:
    return json.loads((_FIXTURES / name).read_text(encoding="utf-8"))


def _sample_report() -> dict:
    return {
        "filters": {
            "start_date": "20260803",
            "end_date": "20260803",
            "as_of_date": "20260803",
            "preset": "day",
            "granularity": "day",
            "broker": None,
            "algo": None,
            "symbol": None,
            "exchange": None,
            "metrics": [],
            "scope": {
                "mode": "bdib_whitelist", "exchanges": ["US", "HK"],
                "out_of_scope": [], "label": "BDIB 白名单内 2 个市场",
            },
        },
        "data_source_warning": "tca_route_summary 无数据",
        "market_notional_ranking": [
            {
                "exchange": "US", "name": "美国", "route_count": 10, "order_count": 7,
                "notional": 1750000, "notional_usd": 1750000,
                "buy_notional_usd": 900000, "sell_notional_usd": 600000,
                "other_notional_usd": 250000,
            },
        ],
        "kpi": {
            "route_count": 10, "total_route_shares": 10000.0,
            "weighted_pnl_vwap": 1.86, "avg_par_rate": 0.17, "avg_rpm": 0.28,
            "notional": 1750000.0, "notional_usd": 1750000.0,
            "fx_coverage": 1.0, "notional_usd_excluded": None,
        },
        "extra_kpis": {
            "arrival_cost_bps": -2.1, "wagner_is_bps": 3.4,
            "cost_stddev": 5.6, "cost_cvar": 12.3, "cost_p95": 18.0,
            "avg_fill": 0.92, "unfilled_notional_usd": 1000.0,
            "unfilled_notional_unpriced_routes": 0, "zero_fill_routes": 1,
            "zero_fill_notional_usd": 250000.0,
        },
        "side_summary": {
            "buy": {
                "route_count": 7, "order_count": 5, "notional": 1000000,
                "notional_usd": 1000000, "weighted_pnl_vwap": -1.1,
                "avg_par_rate": 0.12, "avg_rpm": 0.2, "arrival_cost_bps": -2.0,
                "wagner_is_bps": -3.0, "avg_fill": 0.9, "anomaly_count": 1,
            },
            "sell": {
                "route_count": 3, "order_count": 2, "notional": 750000,
                "notional_usd": 750000, "weighted_pnl_vwap": 2.2,
                "avg_par_rate": 0.2, "avg_rpm": 0.3, "arrival_cost_bps": 1.5,
                "wagner_is_bps": 2.5, "avg_fill": 0.95, "anomaly_count": 0,
            },
            "other": {
                "route_count": 0, "order_count": 0, "notional": 0,
                "notional_usd": 0, "weighted_pnl_vwap": None, "avg_par_rate": None,
                "avg_rpm": None, "arrival_cost_bps": None, "wagner_is_bps": None,
                "avg_fill": None, "anomaly_count": 0,
            },
            "total": {
                "route_count": 10, "order_count": 7, "notional": 1750000,
                "notional_usd": 1750000, "weighted_pnl_vwap": 1.86,
                "avg_par_rate": 0.17, "avg_rpm": 0.28, "arrival_cost_bps": -0.3,
                "wagner_is_bps": 1.0, "avg_fill": 0.92, "anomaly_count": 1,
            },
        },
        "trader_summary": {
            "limit": 10, "low_completion_threshold": 0.8,
            "anomaly_order_total": 1, "remaining_traders": 0, "remaining_orders": 0,
            "rows": [{
                "trader": "ALICE", "orders": 3, "low_completion_orders": 1,
                "completion_measured_orders": 3, "opp_dominant_orders": 1,
                "opp_measured_orders": 3, "arrival_bps": -7.3333,
                "anomaly_orders": 1, "overfill_orders": 0, "cost_missing_orders": 0,
                "amount_mismatch_orders": 0, "single_fill_orders": 0,
            }],
        },
        "rankings": {
            "by_broker": [{"name": "BROKERA", "route_count": 10, "n_used": 8,
                           "weighted_pnl_vwap": -1.2, "avg_par_rate": 0.1,
                           "weighted_pnl_vwap_buy": -2.0, "weighted_pnl_vwap_sell": -0.5}],
            "by_algo": [], "by_broker_worst": [], "by_algo_worst": [],
            "meta": {"min_sample": 5, "min_notional_share": 0.001,
                     "excluded_by_broker": 1, "excluded_by_algo": 0},
        },
        "pnl_vwap_histogram": {
            "buckets": [{"lower": -2, "upper": 0, "count": 3, "buy_count": 2,
                         "sell_count": 1, "other_count": 0}],
            "n_used": 3, "n_total": 5,
        },
        "daily_series": [{
            "date": "20260803", "route_count": 10,
            "weighted_pnl_vwap": 1.86, "avg_par_rate": 0.17,
            "weighted_pnl_vwap_buy": -1.1, "weighted_pnl_vwap_sell": 2.2,
        }],
        "pwp_curve": [{"rate": 5, "avg_pwp": -12.9,
                       "avg_pwp_buy": -14.0, "avg_pwp_sell": -10.0}],
        "pwp_by_exchange": [{"exchange": "US", "name": "美国",
                             "curve": [{"rate": 5, "avg_pwp": -12.9}]}],
        "impact_breakdown": {
            "temp_impact_5min_bps": 1.2, "temp_impact_10min_bps": 0.8,
            "temp_impact_30min_bps": 0.5, "perm_impact_bps": -0.7,
            "close_cost_bps": 0.3,
            "sides": {
                "buy": {"temp_impact_5min_bps": 1.5, "temp_impact_10min_bps": 1.0,
                        "temp_impact_30min_bps": 0.6, "perm_impact_bps": -0.8,
                        "close_cost_bps": 0.4},
                "sell": {"temp_impact_5min_bps": 0.6, "temp_impact_10min_bps": 0.4,
                         "temp_impact_30min_bps": 0.2, "perm_impact_bps": -0.5,
                         "close_cost_bps": 0.1},
            },
        },
        "weight_coverage": {
            "metrics": {
                "pnl_vwap": {"n_used": 1, "n_total": 2, "sample_pct": 50, "weight_pct": 100,
                             "insufficient": True},
            },
            "threshold_pct": 90, "n_total": 2, "total_weight": 100,
        },
        "anomaly": {
            "count": 1,
            "rows": [{
                "date": "20260803", "order_id": "O1", "route_id": "R1",
                "ticker": "AAPL US Equity", "exchange": "US", "side": "B",
                "notional_local": 135000.0, "currency": "USD", "notional_usd": 135000.0,
                "broker": "BROKERA", "algo": "VWAP", "completion_rate": 0.9,
                "par_rate": 0.15, "order_par_rate": 0.5, "fill_count": 20,
                "amount_shares": 1000.0, "route_shares": 1000.0, "fill": 900.0,
                "pnl_vwap": -30.0, "arrival_cost_bps": None, "wagner_is_bps": None,
                "opportunity_cost": None, "unfilled": 100.0, "cost_cvar": None,
                "order_duration_sec": None, "recovery_truncated": None,
                "hits": [{"key": "pnl_vwap_bps", "label": "Pnl VWAP", "value": 30.0,
                          "unit": "bps", "severity": "critical"}],
                "severity": "critical", "overfill": False, "order_par_routes": 1,
                "order_par_max": 0.5, "par_suspect": False,
            }],
            "rows_truncated": 0, "export_ref": None,
            "throttle": {"threshold_hits": 2, "excluded_by_notional": 1},
            "data_quality": {"overfill_count": 0, "par_suspect_count": 0},
        },
        "metric_coverage": {
            "rows": [{
                "date": "20260803", "exchange": None, "total_routes": 10,
                "coverage": {"pnl_vwap": 80.0}, "sla_coverage": {"pnl_vwap": 100.0},
                "null_counts": {"pnl_vwap": 2},
            }],
            "metrics": ["pnl_vwap"], "bdib_dependent_metrics": ["pnl_vwap"],
            "consistency": {
                "overfill_routes": 1, "order_par_suspect_orders": 1,
                "order_par_single_suspect_orders": 1, "order_par_multi_suspect_orders": 0,
                "order_par_extreme_orders": 0, "completion_consistency_pct": 99.0,
                "order_par_consistency_pct": 99.5,
            },
            "credibility": {
                "checked_count": 3, "triggered_count": 2, "affected_kpi_count": 4,
                "checks": [
                    {"id": "quantity", "label": "数量矛盾", "unit_label": "条路由",
                     "checked": True, "triggered": 1, "detail": "overfill 1 条"},
                    {"id": "participation", "label": "参与率异常", "unit_label": "个订单",
                     "checked": True, "triggered": 1, "detail": "单路由 1 个"},
                    {"id": "cost_missing", "label": "成本字段缺失", "unit_label": "条路由",
                     "checked": True, "triggered": 0, "detail": "全部齐备"},
                    {"id": "fill_quality", "label": "逐笔质量", "unit_label": "项信号",
                     "checked": False, "triggered": None, "note": "报告层不重算"},
                ],
            },
        },
        "evaluation": {
            "primary_benchmark": "arrival",
            "sections": {
                "dimensions": [{
                    "dimension": "broker", "group_count": 2,
                    "rows": [{"vs_others": {"confidence": "high"}}],
                    "highlights": {
                        "best": {"label": "EQ-A", "difference": -1.2},
                        "worst": {"label": "EQ-B", "difference": 2.3},
                        "minimum_detectable_effect": 3.4,
                        "alerts": ["样本偏少"],
                    },
                }],
                "pairing": {"coverage": {
                    "candidate_orders": 5, "total_orders": 100, "candidate_pct": 5.0,
                    "groups": 2, "grouped_routes": 4, "brokers": 2,
                }, "broker_pair_tests": [{
                    "broker_a": "EQ-A", "broker_b": "EQ-B", "pairs": 12,
                    "median_diff_bps": -1.2, "wilcoxon": {"p_value": 0.03},
                }]},
                "ranking": {"available": True, "units": [{
                    "broker": "EQ-A", "n": 50, "posterior_mean": -5.0,
                    "posterior_ci_low": -7.0, "posterior_ci_high": -3.0,
                    "p_top_k": 0.8,
                }], "indistinguishable": ["EQ-A"]},
                "broker_scores": {"available": True, "snapshots": [{
                    "broker": "EQ-A",
                    "components": [
                        {"name": "cost", "value": -5.0},
                        {"name": "tail_risk", "value": 1.0},
                        {"name": "completion", "value": 0.99},
                        {"name": "opportunity_cost", "value": 0.0},
                        {"name": "operational", "value": 1.0},
                    ],
                }]},
            },
        },
    }


def _sample_health() -> dict:
    return {
        "status": "ok", "dates": [{
            "date": "20260803", "status": "partial", "coverage_pct": 50.0,
            "missing_ticker_count": 1, "missing_tickers": ["MSFT US Equity"],
            "missing_route_count": 1, "missing_notional": 200.0,
            "retention_days_left": 20, "tca_missing": False,
        }],
        "summary": {"total_missing_routes": 1, "total_missing_notional": 200.0},
        "tca_gap_dates": ["20260804"],
    }


def test_section_manifest_matches_shared_fixture() -> None:
    expected = _fixture("report_sections.json")["section_ids"]
    assert list(rd.SECTION_IDS) == expected


def test_build_document_contains_unified_blocks_in_order() -> None:
    doc = rd.build_report_document(_sample_report(), _sample_health(), "2026-12-16 10:00:00")
    sections = {s["id"]: s for s in doc["sections"]}

    assert [s["id"] for s in doc["sections"]] == list(rd.SECTION_IDS)
    assert sections["credibility"]["present"] is True
    assert sections["credibility"]["data"]["headline"] == "已检查 3/4 类 · 触发 2 类 · 影响 4 个 KPI"
    assert any("TCA 整日缺失 1 天" in c["detail"] for c in sections["credibility"]["data"]["cards"])
    assert sections["data_quality"]["present"] is True
    assert any("有成交记录但无 TCA 汇总" in w for w in sections["data_quality"]["data"]["warnings"])
    assert sections["side_summary"]["data"]["rows"][0]["cells"]["notional_usd"] == "$1.00M"
    assert sections["trader_summary"]["data"]["rows"][0]["arrival"] == "-7.33 bps"
    assert sections["rankings"]["data"]["gate_note"].startswith("排行门槛")
    assert sections["anomaly"]["data"]["notes"][0]["kind"] == "meta"
    assert sections["evaluation"]["data"]["dimensions"][0]["best"] == "EQ-A (-1.20)"
    assert sections["evaluation"]["data"]["alerts"] == ["broker：样本偏少"]
    assert sections["coverage"]["data"]["tca_gap_dates"] == ["20260804"]
    assert doc["meta"]["generated_at"] == "2026-12-16 10:00:00"
    assert "口径 v" in doc["meta"]["footnote"]


def test_html_renders_all_present_sections_with_anchors() -> None:
    report = _sample_report()
    health = _sample_health()
    doc = rd.build_report_document(report, health, "2026-12-16 10:00:00")
    html = render_report_html(report, health, "2026-12-16 10:00:00")

    present_ids = [s["id"] for s in doc["sections"] if s["present"]]
    for section_id in present_ids:
        assert f'data-section-id="{section_id}"' in html
    # 统一顺序：可信度在 KPI 与市场概览之前；交易员摘要在排行之前；排行在走势之前
    assert html.index("数据可信度") < html.index("市场概览")
    assert html.index("交易员执行摘要") < html.index("执行方排行")
    assert html.index("执行方排行") < html.index("分布与走势")
    # 前端已具备的内容在 HTML 中补齐
    assert "买卖拆分" in html and "买入（美元）" in html
    assert "异常节流：阈值命中 2 条" in html
    assert "数据源提示：tca_route_summary 无数据" in html
    assert "委托股数" in html and "样本 1/2（50%） · 权重覆盖 100%" in html
    assert "聚合粒度=day" in html


def test_shared_format_golden() -> None:
    golden = _fixture("report_format_golden.json")
    for case in golden["num"]:
        assert rd.fmt_num(case["input"]) == case["expected"]
    for case in golden["int"]:
        assert rd.fmt_int(case["input"]) == case["expected"]
    for case in golden["pct"]:
        assert rd.fmt_pct(case["input"]) == case["expected"]
    for case in golden["big"]:
        assert rd.fmt_big(case["input"]) == case["expected"]
    for case in golden["usd"]:
        assert rd.fmt_usd(case["input"]) == case["expected"]
    for case in golden["local_money"]:
        assert rd.fmt_local_money(case["value"], case["currency"]) == case["expected"]
    for case in golden["trade_date"]:
        assert rd.fmt_trade_date(case["input"]) == case["expected"]
    for case in golden["duration"]:
        assert rd.fmt_duration(case["input"]) == case["expected"]
    for case in golden["weight_coverage"]:
        assert rd.fmt_weight_coverage(case["entry"]) == case["expected"]


@pytest.mark.parametrize("with_health", [True, False])
def test_report_summary_payload_carries_document_and_health(with_health: bool) -> None:
    import asyncio

    from CostView.api.routers import monitoring as router

    report = _sample_report()
    health = _sample_health() if with_health else {"status": "skipped", "reason": "timeout"}

    async def _fake_report(_params: dict):
        return report, False

    async def _fake_health(*_args, **_kwargs):
        return health

    async def _run():
        orig_report = router._build_report_cached
        orig_health = router._load_health_cached
        router._build_report_cached = _fake_report
        router._load_health_cached = _fake_health
        try:
            return await router.get_report_summary(
                start_date="20260803", end_date="20260803", last=None,
                broker=None, algo=None, symbol=None, exchange=None,
                metrics=None, thresholds=None, min_fill_count=10,
                min_notional_usd=10000.0, granularity="day",
            )
        finally:
            router._build_report_cached = orig_report
            router._load_health_cached = orig_health

    response = asyncio.run(_run())
    payload = response.data
    assert payload["health"] == health
    assert payload["document"]["sections"][0]["id"] == "header"
    assert payload["document"]["meta"]["generated_at"]
    # 缓存对象不被污染（document/health 仅挂在响应副本上）
    assert "document" not in report and "health" not in report


def test_attach_evaluation_summary_forwards_exchange(monkeypatch: pytest.MonkeyPatch) -> None:
    from CostView.src.tca_query_service import TcaQueryService
    from platform_data.contracts import TcaFilters

    seen: dict = {}
    service = TcaQueryService()

    def _fake_build(filters, granularity="day"):
        del granularity
        seen["exchange"] = filters.exchange
        return {"primary_benchmark": "arrival", "sections": {"dimensions": []}}

    monkeypatch.setattr(service, "build_evaluation_report", _fake_build)
    report: dict = {}
    service.attach_evaluation_summary(
        report, TcaFilters(start_date="20260803", end_date="20260803", exchange="US"),
    )
    assert seen["exchange"] == "US"
    assert report["evaluation"]["primary_benchmark"] == "arrival"


def test_route_query_builder_filters_by_exchange(tmp_path: Path) -> None:
    import sqlite3

    from CostView.src.tca_query_builder import get_tca_route_summaries
    from data_access.storage.connection import ConnectionManager
    from platform_data.contracts import TcaFilters

    db_path = tmp_path / "fill_bdib.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        "CREATE TABLE tca_route_summary ("
        "OrderId TEXT, RouteId TEXT, order_as_of_date TEXT, Exchange TEXT, "
        "algo TEXT, Broker TEXT, equ_ticker TEXT, fill REAL)"
    )
    conn.executemany(
        "INSERT INTO tca_route_summary VALUES (?,?,?,?,?,?,?,?)",
        [
            ("O1", "R1", "20260803", "US", "VWAP", "BR", "AAPL US Equity", 100.0),
            ("O2", "R1", "20260803", "HK", "VWAP", "BR", "0700 HK Equity", 200.0),
        ],
    )
    conn.commit()
    conn.close()
    mgr = ConnectionManager(path_overrides={"fill_bdib": db_path})
    rows, total = get_tca_route_summaries(mgr, TcaFilters(exchange="US"))

    assert total == 1
    assert [row["OrderId"] for row in rows] == ["O1"]
    # 与 Report scope_condition 同口径：大小写不敏感
    rows_lower, total_lower = get_tca_route_summaries(mgr, TcaFilters(exchange="us"))
    assert total_lower == 1
    assert [row["OrderId"] for row in rows_lower] == ["O1"]


def test_export_anomaly_csv_endpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from CostView.api.routers import monitoring as router

    report = _sample_report()
    monkeypatch.setattr(router.tempfile, "gettempdir", lambda: str(tmp_path))

    async def _fake_report(_params: dict):
        return report, True

    async def _run():
        orig = router._build_report_cached
        router._build_report_cached = _fake_report
        try:
            return await router.export_anomaly_csv(
                start_date="20260803", end_date="20260803", last=None,
                broker=None, algo=None, symbol=None, exchange=None,
                metrics=None, thresholds=None, min_fill_count=10,
                min_notional_usd=10000.0, granularity="day",
            )
        finally:
            router._build_report_cached = orig

    response = asyncio.run(_run())
    assert "text/csv" in response.media_type
    assert "O1" in response.body.decode("utf-8-sig")
    assert "anomaly_20260803_20260803.csv" in response.headers["content-disposition"]


def test_summary_payload_truncates_large_anomaly_list_without_mutating_cache() -> None:
    from CostView.api.routers import monitoring as router
    from CostView.src.monitoring import REPORT_SPEC

    limit = int(REPORT_SPEC["anomaly_row_limit"])
    report = {"anomaly": {
        "count": limit + 2,
        "rows": [{"order_id": f"O{i}", "route_id": "R1", "date": "20260803"} for i in range(limit + 2)],
        "rows_truncated": 0,
    }}
    summary = router._limit_anomaly_rows(report)

    assert len(summary["anomaly"]["rows"]) == limit
    assert summary["anomaly"]["rows_truncated"] == 2
    assert len(report["anomaly"]["rows"]) == limit + 2
    assert report["anomaly"]["rows_truncated"] == 0


def test_export_anomaly_csv_keeps_full_rows_beyond_render_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from CostView.api.routers import monitoring as router
    from CostView.src.monitoring import REPORT_SPEC

    row_count = int(REPORT_SPEC["anomaly_row_limit"]) + 5
    report = {"anomaly": {
        "count": row_count,
        "rows": [{
            "order_id": f"O{i}", "route_id": "R1", "date": "20260803", "hits": [],
        } for i in range(row_count)],
    }}
    monkeypatch.setattr(router.tempfile, "gettempdir", lambda: str(tmp_path))

    csv_path = router._export_anomaly_csv_for_html(report)

    assert csv_path is not None
    lines = csv_path.read_text(encoding="utf-8-sig").splitlines()
    assert len(lines) == row_count + 1
    assert "O0" in lines[1] and f"O{row_count - 1}" in lines[-1]


def test_export_anomaly_csv_empty_result_uses_full_schema_header(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from CostView.api.routers import monitoring as router
    from CostView.src.monitoring import ANOMALY_CSV_COLUMNS

    monkeypatch.setattr(router.tempfile, "gettempdir", lambda: str(tmp_path))

    async def _fake_report(_params: dict):
        return {"anomaly": {"count": 0, "rows": [], "rows_truncated": 0}}, True

    async def _run():
        orig = router._build_report_cached
        router._build_report_cached = _fake_report
        try:
            return await router.export_anomaly_csv(
                start_date="20260803", end_date="20260803", last=None,
                broker=None, algo=None, symbol=None, exchange=None,
                metrics=None, thresholds=None, min_fill_count=10,
                min_notional_usd=10000.0, granularity="day",
            )
        finally:
            router._build_report_cached = orig

    response = asyncio.run(_run())
    header = response.body.decode("utf-8-sig").splitlines()[0]
    assert header == ",".join(ANOMALY_CSV_COLUMNS)
    assert len(header.split(",")) == 32


def test_standalone_filter_payload_forwards_exchange(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from CostView.api.routers import costview as cv

    seen: dict = {}

    def _fake_eval(filters, granularity="day", max_routes=None):
        del granularity, max_routes
        seen["exchange"] = filters.exchange
        return {"primary_benchmark": "arrival", "sections": {"dimensions": []}, "total_routes_considered": 0}

    monkeypatch.setattr(cv.DataAccessConfig, "TCA_EVAL_ENABLED", True, raising=False)
    monkeypatch.setattr(cv._analytics, "build_evaluation_report", _fake_eval)

    request = cv.EvaluationReportRequest(
        filters=cv.TcaFilterPayload(
            start_date="20260803", end_date="20260803", exchange="US",
        ),
        granularity="day",
    )
    response = asyncio.run(cv.evaluation_report(request))
    assert response.success is True
    assert seen["exchange"] == "US"
