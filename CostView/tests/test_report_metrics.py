"""TCA 报告指标口径回归测试。

覆盖 14 项评估指标缺陷中已落地的口径与数据质量规则：
- 缺陷 1：加权均值统一为成交额（fill × p_avg）口径，与 KPI notional 同源
- 缺陷 2：完成率改为组合级 SUM(fill) / SUM(RouteShares)，新增未成交金额缺口
- 缺陷 3：order_par_rate 按 (OrderId, order_as_of_date, Exchange) 聚合，不跨市场求和
- 缺陷 13：overfill（成交超过委托）进入异常判定与一致性探针，不再被静默放过

P0 改造（2026-09-15，见 docs/spec/adr/0018-tca-report-metrics-conventions.md）：
- 作用域统一：默认 BDIB 白名单，全报告小节共用同一 Exchange 口径并披露白名单外选择
- 加权 KPI 披露样本量与权重覆盖率（条数覆盖 ≠ 权重覆盖），低于阈值标注结论仅供参考
- 零成交路由可见：缺口金额走价格回退链、单独披露零成交路由数与委托金额、
  严重未完成路由豁免笔数/金额下限
- 过滤与订单级聚合统一经 report_measure：多选 IN 匹配、订单参与率按全量聚合
"""

from __future__ import annotations

import sqlite3
import tempfile
import time
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from CostView.api.routers import monitoring as monitoring_router
from CostView.src.monitoring import (
    BdibHealthService,
    BdibHealthStatus,
    MetricCoverageService,
    TcaReportAggregator,
    ThresholdRules,
    export_anomaly_rows_csv,
    get_health_safe,
    query_anomaly_routes,
    query_anomaly_routes_page,
    query_anomaly_routes_page_ex,
    render_report_html,
    report_aggregator,
    report_spec,
    resolve_time_range,
)
from CostView.src.monitoring.metric_coverage import (
    COMPUTED_METRICS,
    METRIC_NULL_REASON,
    SLA_DENOMINATOR_BY_REASON,
)
from CostView.src.monitoring import report_measure as rm
from CostView.src.monitoring.anomaly_query import (
    DEFAULT_THRESHOLDS,
    _RULE_KEYS,
    _RULE_LABELS,
    _RULE_UNITS,
)
from CostView.src.monitoring.tca_report_html import (
    _fmt_hit,
    _fmt_order_par_rate,
    _fmt_pct,
    _render_coverage_table,
    _render_health_appendix,
)
from data_access.storage.connection import ConnectionManager

#: 与 test_monitoring.py 同构的最小表结构（含全部 38 项计算指标列）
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
        p_arrival REAL, p_close REAL, arrival_cost_bps REAL, close_cost_bps REAL,
        opportunity_cost REAL,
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
    """插入一条最小 tca_route_summary 记录，可用 overrides 覆盖任意列。"""
    values: dict[str, Any] = {
        "OrderId": order_id, "RouteId": "R1", "order_as_of_date": oad,
        "Exchange": "US", "equ_ticker": "AAPL US Equity", "Side": "BUY",
        "RouteShares": 1000.0, "Broker": "BROKERA", "algo": "VWAP",
        "fill_count": 3, "fill": 900.0, "par_rate": 0.15, "p_avg": 150.0,
        "pnl_vwap": -2.5, "RPM": 0.3,
    }
    values.update(overrides)
    cols = ", ".join(values)
    placeholders = ", ".join(["?"] * len(values))
    conn.execute(
        f"INSERT INTO tca_route_summary ({cols}) VALUES ({placeholders})",
        list(values.values()),
    )


@pytest.fixture()
def tca_mgr_factory(tmp_path: Path):
    """工厂 fixture：按给定路由行列表构造临时 fill_bdib.db 并返回 ConnectionManager。

    ``with_fx=True`` 额外补 fx_rate 列，用于 USD 口径（金额缺口 / 零成交委托金额）用例。
    """
    counter = {"n": 0}

    def _make(rows: list[dict[str, Any]], *, with_fx: bool = False) -> ConnectionManager:
        counter["n"] += 1
        db_path = tmp_path / f"fill_bdib_{counter['n']}.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        if with_fx:
            conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        for idx, row in enumerate(rows):
            overrides = dict(row)
            order_id = str(overrides.pop("OrderId", f"O{idx}"))
            oad = str(overrides.pop("order_as_of_date", "20260803"))
            _insert_route(conn, order_id, oad, **overrides)
        conn.commit()
        conn.close()
        return ConnectionManager(path_overrides={
            "fill_bdib": db_path,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })

    return _make


def _query_anomalies(mgr: ConnectionManager):
    """按默认阈值查询异常路由（关闭金额/笔数下限，聚焦阈值判定本身）。"""
    return query_anomaly_routes(
        mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
        min_fill_count=0, min_notional_usd=0.0,
    )


# ── 缺陷 1：成交额加权口径 ────────────────────────────────────────────────


class TestTradedWeighting:
    def test_weighted_pnl_vwap_uses_traded_notional(self, tca_mgr_factory):
        """加权权重为 fill × p_avg，而非 RouteShares × p_avg（意图规模）。"""
        mgr = tca_mgr_factory([
            # 未成交量大的路由：意图规模大但成交额小
            {"OrderId": "W1", "fill": 100.0, "RouteShares": 10000.0,
             "p_avg": 10.0, "pnl_vwap": 100.0, "par_rate": 0.1},
            # 成交量大的路由：成交额大
            {"OrderId": "W2", "fill": 2000.0, "RouteShares": 2000.0,
             "p_avg": 10.0, "pnl_vwap": 0.0, "par_rate": 0.1},
        ])
        kpi = TcaReportAggregator(mgr).build_report("20260803", "20260803")["kpi"]

        traded_weighted = (100.0 * 100.0 * 10.0) / (100.0 * 10.0 + 2000.0 * 10.0)
        route_weighted = (100.0 * 10000.0 * 10.0) / (10000.0 * 10.0 + 2000.0 * 10.0)

        assert kpi["weighted_pnl_vwap"] == pytest.approx(traded_weighted, rel=1e-9)
        # 旧口径（意图规模加权）会给出完全不同的结果，确认已切换
        assert abs(kpi["weighted_pnl_vwap"] - route_weighted) > 1.0

    def test_weight_denominator_matches_notional(self, tca_mgr_factory):
        """加权分母与 KPI notional 同源（fill × p_avg），可互相校验。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W1", "fill": 100.0, "RouteShares": 9999.0,
             "p_avg": 10.0, "pnl_vwap": 5.0},
            {"OrderId": "W2", "fill": 300.0, "RouteShares": 1.0,
             "p_avg": 2.0, "pnl_vwap": 15.0},
        ])
        kpi = TcaReportAggregator(mgr).build_report("20260803", "20260803")["kpi"]

        assert kpi["notional"] == pytest.approx(100.0 * 10.0 + 300.0 * 2.0)
        expected = (5.0 * 1000.0 + 15.0 * 600.0) / (1000.0 + 600.0)
        assert kpi["weighted_pnl_vwap"] == pytest.approx(expected, rel=1e-9)

    def test_avg_par_rate_and_rpm_are_weighted(self, tca_mgr_factory):
        """avg_par_rate / avg_rpm 改用成交额加权，不再被小单主导。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W1", "fill": 1.0, "p_avg": 1.0,
             "par_rate": 0.9, "RPM": 9.0},
            {"OrderId": "W2", "fill": 100000.0, "p_avg": 1.0,
             "par_rate": 0.01, "RPM": 0.1},
        ])
        kpi = TcaReportAggregator(mgr).build_report("20260803", "20260803")["kpi"]

        simple = (0.9 + 0.01) / 2
        weighted = (0.9 * 1.0 + 0.01 * 100000.0) / (1.0 + 100000.0)
        assert kpi["avg_par_rate"] == pytest.approx(weighted, rel=1e-9)
        assert abs(kpi["avg_par_rate"] - simple) > 0.1
        assert kpi["avg_rpm"] == pytest.approx(
            (9.0 * 1.0 + 0.1 * 100000.0) / (1.0 + 100000.0), rel=1e-9,
        )


# ── 缺陷 2：组合级完成率与未成交金额缺口 ──────────────────────────────────


class TestCompletionRate:
    def test_avg_fill_is_portfolio_level(self, tca_mgr_factory):
        """完成率为 SUM(fill)/SUM(RouteShares)，大额未成交不会被小单掩盖。"""
        mgr = tca_mgr_factory([
            {"OrderId": "F1", "fill": 99.0, "RouteShares": 100.0, "p_avg": 10.0},
            {"OrderId": "F2", "fill": 0.0, "RouteShares": 10000.0, "p_avg": 10.0},
        ])
        extra = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["extra_kpis"]

        assert extra["avg_fill"] == pytest.approx(99.0 / 10100.0, rel=1e-9)
        naive = (99.0 / 100.0 + 0.0 / 10000.0) / 2
        assert extra["avg_fill"] < naive / 10

    def test_unfilled_notional_none_without_fx(self, tca_mgr_factory):
        """无 fx_rate 列时未成交金额缺口为 None（与 notional_usd 同语义）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "F1", "fill": 500.0, "RouteShares": 1000.0,
             "p_avg": 10.0, "Currency": "USD"},
        ])
        extra = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["extra_kpis"]

        assert extra["avg_fill"] == pytest.approx(0.5)
        assert extra["unfilled_notional_usd"] is None


# ── 缺陷 3：订单参与率按交易所聚合 ────────────────────────────────────────


class TestOrderParAggregation:
    def test_order_par_grouped_by_exchange(self, tca_mgr_factory):
        """同一 OrderId 跨交易所的路由分别成组（参与率分母不同市场，不可相加）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "P1", "RouteId": "R1", "Exchange": "US",
             "par_rate": 0.6, "pnl_vwap": -20.0},
            {"OrderId": "P1", "RouteId": "R2", "Exchange": "HK",
             "par_rate": 0.6, "pnl_vwap": -20.0},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 2
        assert all(r.order_par_rate == pytest.approx(0.6) for r in routes)
        assert all(r.order_par_routes == 1 for r in routes)
        assert all(r.par_suspect is False for r in routes)

    def test_single_route_par_over_100_flagged(self, tca_mgr_factory):
        """单路由订单参与率 >100% 打 par_suspect 并命中单路由规则。"""
        mgr = tca_mgr_factory([
            {"OrderId": "Q1", "RouteId": "R1", "par_rate": 1.5, "pnl_vwap": -1.0},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 1
        assert routes[0].par_suspect is True
        assert routes[0].order_par_routes == 1
        assert any(h["key"] == "order_par_single_gt100" for h in routes[0].hits)

    def test_exact_full_order_par_not_flagged(self, tca_mgr_factory):
        """恰为 100% 不算矛盾：above-strict 不含等号，与 par_suspect 同界。"""
        mgr = tca_mgr_factory([
            {"OrderId": "Q1", "RouteId": "R1", "par_rate": 1.0, "pnl_vwap": -1.0},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 1
        assert routes[0].order_par_rate == pytest.approx(1.0)
        assert routes[0].par_suspect is False
        assert not any(
            h["key"] == "order_par_single_gt100" for h in routes[0].hits
        )

    def test_multi_route_sum_not_flagged(self, tca_mgr_factory):
        """多路由组求和 120% 不再判异常（各路由共享同一分母，求和不可加总）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "M1", "RouteId": "R1", "par_rate": 0.6, "pnl_vwap": -1.0},
            {"OrderId": "M1", "RouteId": "R2", "par_rate": 0.6, "pnl_vwap": -1.0},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 2
        for route in routes:
            assert route.order_par_rate == pytest.approx(1.2)  # 求和仅保留展示
            assert route.order_par_routes == 2
            assert route.order_par_max == pytest.approx(0.6)
            assert route.par_suspect is False
            assert not any(
                h["key"] in ("order_par_single_gt100", "route_par_extreme")
                for h in route.hits
            )

    def test_multi_route_max_over_100_flagged(self, tca_mgr_factory):
        """多路由组按最大路由参与率判定：组内 150% 的路由可见，且只命中 max 规则。"""
        mgr = tca_mgr_factory([
            {"OrderId": "M2", "RouteId": "R1", "par_rate": 0.5, "pnl_vwap": -1.0},
            {"OrderId": "M2", "RouteId": "R2", "par_rate": 1.5, "pnl_vwap": -1.0},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 2
        assert all(r.order_par_max == pytest.approx(1.5) for r in routes)
        assert all(r.par_suspect is True for r in routes)
        assert all(
            any(h["key"] == "route_par_extreme" for h in r.hits) for r in routes
        )
        assert not any(
            h["key"] == "order_par_single_gt100" for r in routes for h in r.hits
        )

    def test_legacy_order_par_key_maps_to_single_route_rule(self):
        """兼容键 order_par_gt100 映射到单路由规则（一个版本后废弃）。"""
        rules = ThresholdRules.from_payload({
            "order_par_gt100": {"enabled": False},
        })
        serialized = str(rules.rules)

        assert rules.rules["order_par_single_gt100"]["enabled"] is False
        assert "order_par_gt100" not in serialized


# ── 规则标签约定（ADR-0018 §10.5）：标签不含单位符号 ───────────────────────


class TestRuleLabels:
    """单位由渲染层统一补后缀，标签自带单位即渲染出双单位（ADR-0018 §10.5）。"""

    def test_labels_carry_no_unit_symbol(self):
        for key in _RULE_KEYS:
            symbol = "bps" if _RULE_UNITS[key] == "bps" else "%"
            label = _RULE_LABELS[key]
            assert symbol not in label, f"{key} 标签含单位符号: {label}"

    def test_rendered_hit_has_single_unit_symbol(self):
        for key in _RULE_KEYS:
            unit = _RULE_UNITS[key]
            symbol = "bps" if unit == "bps" else "%"
            rendered = _fmt_hit({
                "key": key, "label": _RULE_LABELS[key], "value": 42.0, "unit": unit,
            })
            assert rendered.count(symbol) == 1, f"{key} 渲染出重复单位: {rendered}"


# ── 缺陷 13：overfill 数据质量规则 ────────────────────────────────────────


class TestOverfillRule:
    def test_overfill_flagged_and_hits(self, tca_mgr_factory):
        """成交超过委托（completion_rate > 1）触发 overfill_pct 规则。"""
        mgr = tca_mgr_factory([
            {"OrderId": "V1", "fill": 1100.0, "RouteShares": 1000.0,
             "p_avg": 10.0, "pnl_vwap": -1.0, "par_rate": 0.1},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 1
        assert routes[0].overfill is True
        assert routes[0].completion_rate == pytest.approx(1.1)
        assert any(h["key"] == "overfill_pct" for h in routes[0].hits)
        # 标签不含重复的 %（单位后缀由渲染层补），避免渲染出「Overfill % 110.0%」
        labels = [h["label"] for h in routes[0].hits if h["key"] == "overfill_pct"]
        assert labels == ["Overfill"]

    def test_normal_completion_not_flagged(self, tca_mgr_factory):
        """正常完成率不触发 overfill_pct（规则不误报）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "V1", "fill": 900.0, "RouteShares": 1000.0,
             "p_avg": 10.0, "pnl_vwap": -1.0, "par_rate": 0.1},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 1
        assert routes[0].overfill is False
        assert not any(h["key"] == "overfill_pct" for h in routes[0].hits)

    def test_exact_full_fill_not_flagged(self, tca_mgr_factory):
        """完成率恰为 100% 属正常「成交满」：above-strict 不含等号，不误报数据矛盾。"""
        mgr = tca_mgr_factory([
            {"OrderId": "V1", "fill": 1000.0, "RouteShares": 1000.0,
             "p_avg": 10.0, "pnl_vwap": -1.0, "par_rate": 0.1},
        ])
        routes = _query_anomalies(mgr)

        assert len(routes) == 1
        assert routes[0].completion_rate == pytest.approx(1.0)
        assert routes[0].overfill is False
        assert not any(h["key"] == "overfill_pct" for h in routes[0].hits)

    def test_report_data_quality_counts(self, tca_mgr_factory):
        """报告异常段落携带数据质量计数，供报告头提示区展示。"""
        mgr = tca_mgr_factory([
            {"OrderId": "V1", "fill": 1100.0, "RouteShares": 1000.0,
             "pnl_vwap": -1.0},
            {"OrderId": "Q1", "RouteId": "R1", "par_rate": 1.5, "pnl_vwap": -1.0},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )
        quality = report["anomaly"]["data_quality"]

        assert quality["overfill_count"] == 1
        assert quality["par_suspect_count"] == 1


# ── 覆盖率一致性探针 ──────────────────────────────────────────────────────


class TestCoverageConsistency:
    def test_consistency_metrics(self, tca_mgr_factory):
        """覆盖率服务给出完成率一致性百分比（overfill 占比的反面）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "C1", "RouteId": "R1", "fill": 1100.0, "RouteShares": 1000.0},
            {"OrderId": "C2", "RouteId": "R1", "fill": 900.0, "RouteShares": 1000.0},
        ])
        coverage = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["pnl_vwap"],
        )
        consistency = coverage["consistency"]

        assert consistency["total_routes"] == 2
        assert consistency["overfill_routes"] == 1
        assert consistency["completion_consistency_pct"] == pytest.approx(50.0)

    def test_order_par_consistency_grouped(self, tca_mgr_factory):
        """跨交易所订单分别成组，单路由 60% 不误报。"""
        mgr = tca_mgr_factory([
            {"OrderId": "P1", "RouteId": "R1", "Exchange": "US", "par_rate": 0.6},
            {"OrderId": "P1", "RouteId": "R2", "Exchange": "HK", "par_rate": 0.6},
        ])
        consistency = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["pnl_vwap"],
        )["consistency"]

        assert consistency["total_orders"] == 2
        assert consistency["order_par_suspect_orders"] == 0
        assert consistency["order_par_consistency_pct"] == pytest.approx(100.0)

    def test_order_par_consistency_splits_single_and_multi(self, tca_mgr_factory):
        """探针与异常同口径：单路由 >100% 计入 single，多路由按 max 计入 multi。"""
        mgr = tca_mgr_factory([
            # 单路由组：自身 150% → single_suspect（且 >1000% 不成立）
            {"OrderId": "S1", "RouteId": "R1", "par_rate": 1.5},
            # 多路由组：求和 120% 不判越界，组内最大 60% → 不计入
            {"OrderId": "M1", "RouteId": "R1", "par_rate": 0.6},
            {"OrderId": "M1", "RouteId": "R2", "par_rate": 0.6},
            # 多路由组：组内最大 1500% → multi_suspect 且 extreme
            {"OrderId": "M2", "RouteId": "R1", "par_rate": 0.5},
            {"OrderId": "M2", "RouteId": "R2", "par_rate": 15.0},
        ])
        consistency = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["pnl_vwap"],
        )["consistency"]

        assert consistency["total_orders"] == 3
        assert consistency["order_par_single_suspect_orders"] == 1
        assert consistency["order_par_multi_suspect_orders"] == 1
        assert consistency["order_par_suspect_orders"] == 2
        assert consistency["order_par_extreme_orders"] == 1
        # 一致性 = (1 - 越界组 / 总组数) × 100，探针保留两位小数
        assert consistency["order_par_consistency_pct"] == pytest.approx(
            (1.0 - 2 / 3) * 100.0, abs=1e-2,
        )


# ── 缺陷 4：两档严重度与严重度优先排序 ────────────────────────────────────


class TestAnomalySeverity:
    def test_two_tiers_distinguished(self, tca_mgr_factory):
        """warning 档入清单、critical 档单独标注（volume_pct_adv20: 5 / 10）。"""
        mgr = tca_mgr_factory([
            # par_rate 7% → warning（5 <= 7 < 10）
            {"OrderId": "S1", "par_rate": 0.07, "pnl_vwap": -1.0},
            # par_rate 15% → critical（>= 10）
            {"OrderId": "S2", "par_rate": 0.15, "pnl_vwap": -1.0},
        ])
        routes = {r.order_id: r for r in _query_anomalies(mgr)}

        assert routes["S1"].severity == "warning"
        assert routes["S2"].severity == "critical"
        # 每条命中规则都携带 severity 字段（供渲染分级配色）
        assert all("severity" in h for r in routes.values() for h in r.hits)

    def test_sort_puts_critical_first(self, tca_mgr_factory):
        """排序以严重度优先，而非单纯按 pnl_vwap 升序。"""
        mgr = tca_mgr_factory([
            # warning 档，但 pnl_vwap 更小（若按旧排序会排最前）
            {"OrderId": "W_ID", "par_rate": 0.07, "pnl_vwap": -5.0},
            # critical 档，pnl_vwap 更大
            {"OrderId": "C_ID", "par_rate": 0.15, "pnl_vwap": 0.0},
        ])
        routes = _query_anomalies(mgr)

        assert [r.order_id for r in routes] == ["C_ID", "W_ID"]
        assert routes[0].severity == "critical"

    def test_limit_truncates_after_severity_sort(self, tca_mgr_factory):
        """limit 截断发生在严重度排序之后，截断样本无偏。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W_ID", "par_rate": 0.07, "pnl_vwap": -5.0},
            {"OrderId": "C_ID", "par_rate": 0.15, "pnl_vwap": 0.0},
        ])
        routes, total = query_anomaly_routes_page(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            min_fill_count=0, min_notional_usd=0.0, limit=1,
        )

        assert total == 2
        assert len(routes) == 1
        assert routes[0].order_id == "C_ID"

    def test_report_reports_truncation(self, tca_mgr_factory):
        """报告 anomaly 段落分离「全量计数」与「截断明细」。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W_ID", "par_rate": 0.07, "pnl_vwap": -5.0},
            {"OrderId": "C_ID", "par_rate": 0.15, "pnl_vwap": 0.0},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
            anomaly_limit=1,
        )
        anomaly = report["anomaly"]

        assert anomaly["count"] == 2
        assert len(anomaly["rows"]) == 1
        assert anomaly["rows_truncated"] == 1
        assert anomaly["rows"][0]["severity"] == "critical"

    def test_threshold_payload_dual_and_legacy(self):
        """payload 支持双档 warning/critical，并向后兼容单档 threshold。"""
        dual = ThresholdRules.from_payload(
            {"volume_pct_adv20": {"mode": "above", "warning": 3, "critical": 6}},
        )
        assert dual.rules["volume_pct_adv20"]["warning"] == 3
        assert dual.rules["volume_pct_adv20"]["critical"] == 6

        legacy = ThresholdRules.from_payload(
            {"volume_pct_adv20": {"mode": "above", "threshold": 7}},
        )
        assert legacy.rules["volume_pct_adv20"]["warning"] == 7
        assert legacy.rules["volume_pct_adv20"]["critical"] == 7

    def test_legacy_rule_key_migrated(self):
        """014: 旧规则键 tracking_error_bps 迁移为 pnl_vwap_bps（新键优先）。"""
        rules = ThresholdRules.from_payload(
            {"tracking_error_bps": {"mode": "absolute-above", "warning": 7}},
        ).rules

        assert "tracking_error_bps" not in rules
        assert rules["pnl_vwap_bps"]["warning"] == 7

        # 新旧键同时出现时不互相覆盖（新键胜出）
        both = ThresholdRules.from_payload({
            "tracking_error_bps": {"mode": "absolute-above", "warning": 7},
            "pnl_vwap_bps": {"mode": "absolute-above", "warning": 9},
        }).rules
        assert both["pnl_vwap_bps"]["warning"] == 9


# ── 缺陷 5：全量 CSV 导出与 HTML 截断提示 ─────────────────────────────────


class TestAnomalyExport:
    def test_export_csv_contains_all_rows(self, tca_mgr_factory, tmp_path):
        """CSV 导出全量明细（不受 HTML 渲染上限影响）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "V1", "fill": 1100.0, "RouteShares": 1000.0, "pnl_vwap": -1.0},
            {"OrderId": "V2", "par_rate": 1.5, "pnl_vwap": -1.0},
        ])
        routes, _ = query_anomaly_routes_page(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            min_fill_count=0, min_notional_usd=0.0,
        )
        rows = [r.__dict__ for r in routes]
        csv_path = export_anomaly_rows_csv(rows, tmp_path / "anomaly.csv")
        lines = [
            line for line in csv_path.read_text(encoding="utf-8-sig").splitlines()
            if line.strip()
        ]

        assert len(lines) == len(rows) + 1
        assert "hit_rules" in lines[0]
        assert "severity" in lines[0]

    def test_html_renders_severity_tags_and_export_link(self, tca_mgr_factory):
        """HTML 渲染区分严重度配色，并输出全量导出链接。"""
        mgr = tca_mgr_factory([
            {"OrderId": "C_ID", "par_rate": 0.15, "pnl_vwap": 0.0},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )
        report["anomaly"]["export_ref"] = "anomaly_deadbeef0000.csv"
        html = render_report_html(report, None, "2026-09-11 10:00:00")

        assert "tag-sev-critical" in html
        assert "anomaly_deadbeef0000.csv" in html

    def test_report_renders_data_quality_notice(self, tca_mgr_factory):
        """存在 overfill 时报告渲染数据质量提示区。"""
        mgr = tca_mgr_factory([
            {"OrderId": "V1", "fill": 1100.0, "RouteShares": 1000.0, "pnl_vwap": -1.0},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )
        html = render_report_html(report, None, "2026-09-11 10:00:00")

        assert "数据质量提示" in html


# ── 展示层去封顶（缺陷 13） ───────────────────────────────────────────────


class TestDisplayFormatting:
    def test_pct_not_capped(self):
        """完成率不再封顶，超成交真实暴露。"""
        assert _fmt_pct(1.1) == "110.00%"
        assert _fmt_pct(0.99999) == "100.00%"

    def test_order_par_rate_flag(self):
        """订单参与率超 100% 时追加标记。"""
        assert "&gt;100%" in _fmt_order_par_rate(1.2, True)
        assert "&gt;100%" not in _fmt_order_par_rate(0.8, False)


# ── 缺陷 12：NULL 原因分类与指标白名单一致性 ──────────────────────────────


class TestMetricReasonConsistency:
    def test_keys_match_computed_metrics(self):
        """NULL 原因表键集合与计算指标白名单完全一致（防止维护漂移）。"""
        assert set(METRIC_NULL_REASON) == set(COMPUTED_METRICS)

    def test_fx_rate_not_in_computed_metrics(self):
        """fx_rate 不在指标白名单，亦不应残留在 NULL 原因表。"""
        assert "fx_rate" not in COMPUTED_METRICS
        assert "fx_rate" not in METRIC_NULL_REASON

    def test_recovery_truncated_not_claimed_source(self):
        """跨日恢复标记为条件性列，不再声明为「始终非空」。"""
        assert METRIC_NULL_REASON["recovery_truncated"] == "conditional"


# ── 缺陷 6：覆盖率双口径与整体 SLA ────────────────────────────────────────


class TestCoverageSla:
    def test_overall_coverage_aggregate(self, tca_mgr_factory):
        """整体覆盖率对日期×指标单元格汇总（非单日平均）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "C1", "pnl_vwap": 1.0},
            {"OrderId": "C2", "pnl_vwap": None},
        ])
        coverage = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["pnl_vwap"],
        )

        assert coverage["overall"]["coverage"] == pytest.approx(50.0)
        # 内部汇总字段不泄漏到响应
        assert "_sla_raw" not in coverage["rows"][0]

    def test_coverage_table_renders_dual_values_and_gap_highlight(self):
        """覆盖率表展示「原始 / SLA」并在缺口日高亮、tooltip 给 NULL 原因。"""
        coverage = {
            "metrics": ["pnl_vwap"],
            "bdib_dependent_metrics": ["pnl_vwap"],
            "null_reasons": {"pnl_vwap": "bdib_cutoff"},
            "expected_null_metrics": [],
            "overall": {"coverage": 80.0, "sla_coverage": 100.0},
            "rows": [{
                "date": "20260803", "exchange": None, "total_routes": 10,
                "coverage": {"pnl_vwap": 80.0},
                "sla_coverage": {"pnl_vwap": 100.0},
                "null_counts": {"pnl_vwap": 2},
            }],
        }
        html = _render_coverage_table(coverage, {"20260803"})

        assert "80.0 / 100.0" in html
        assert "bdib_cutoff" in html
        assert "#2a1f1f" in html  # 缺口日整行高亮
        assert "整体：原始 80.00% / SLA 100.00%" in html


# ── 缺陷 7：健康度精确分级、金额权重与三态降级 ────────────────────────────


class TestBdibHealthPrecision:
    def test_classify_uses_exact_missing_count(self):
        """以缺口 ticker 数精确分级，99.995% 覆盖不得误判为 ok。"""
        assert BdibHealthService._classify(0, 2000, 30) is BdibHealthStatus.OK
        assert BdibHealthService._classify(1, 2000, 30) is BdibHealthStatus.PARTIAL
        assert BdibHealthService._classify(10, 10, 30) is BdibHealthStatus.MISSING
        assert BdibHealthService._classify(1, 2000, -1) is BdibHealthStatus.UNRECOVERABLE

    def test_health_safe_timeout_is_tri_state(self):
        """扫描超时返回显式 skipped 状态，而非 None。"""

        class _Slow:
            def get_health(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
                time.sleep(0.4)
                return {"status": "ok", "dates": []}

        result = get_health_safe(
            "20260803", "20260803", timeout=0.01, health_service=_Slow,
        )

        assert result == {"status": "skipped", "reason": "timeout"}

    def test_health_safe_error_is_tri_state(self):
        """扫描异常同样降级为显式状态，便于渲染区分。"""

        class _Boom:
            def get_health(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
                raise RuntimeError("boom")

        result = get_health_safe(
            "20260803", "20260803", timeout=5.0, health_service=_Boom,
        )

        assert result == {"status": "skipped", "reason": "error"}

    def test_health_appendix_renders_skipped_state(self):
        """未扫描与「无缺口」在渲染上可区分。"""
        html = _render_health_appendix({"status": "skipped", "reason": "timeout"})

        assert "未完成 BDIB 缺口扫描" in html
        assert "扫描超时" in html

    def test_health_appendix_renders_missing_weight(self):
        """缺口附录展示受影响 route 数与缺口成交金额。"""
        health = {
            "status": "ok",
            "dates": [{
                "date": "20260803", "status": "partial", "coverage_pct": 66.7,
                "missing_ticker_count": 1, "missing_tickers": ["MSFT US Equity"],
                "missing_route_count": 42, "missing_notional": 1234567.0,
                "retention_days_left": 20,
            }],
            "summary": {
                "total_missing_routes": 42, "total_missing_notional": 1234567.0,
            },
        }
        html = _render_health_appendix(health)

        assert "42" in html
        assert "受影响 route 数" in html


# ── 缺陷 10：图表与排行样本量披露 ─────────────────────────────────────────


class TestSampleDisclosure:
    def test_histogram_meta_excludes_null_pnl(self, tca_mgr_factory):
        """直方图 meta 区分「纳入统计」与「全量路由」。"""
        mgr = tca_mgr_factory([
            {"OrderId": "H1", "pnl_vwap": 1.0},
            {"OrderId": "H2", "pnl_vwap": -3.0},
            {"OrderId": "H3", "pnl_vwap": None},
        ])
        histogram = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["pnl_vwap_histogram"]

        assert histogram["n_used"] == 2
        assert histogram["n_total"] == 3

    def test_rankings_disclose_sample(self, tca_mgr_factory):
        """排行披露 n_used/n_total，避免「route 数大但成本好」的误读。"""
        mgr = tca_mgr_factory([
            {"OrderId": f"R{i}", "Broker": "A", "pnl_vwap": 1.0}
            for i in range(1, 7)
        ] + [
            {"OrderId": f"N{i}", "Broker": "A", "pnl_vwap": None}
            for i in range(1, 3)
        ])
        broker_rows = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["rankings"]["by_broker"]

        assert len(broker_rows) == 1
        assert broker_rows[0]["route_count"] == 8
        assert broker_rows[0]["n_used"] == 6

    def test_histogram_html_shows_sample_note(self, tca_mgr_factory):
        """样本覆盖率不足时图表区给出「结论仅供参考」提示。"""
        mgr = tca_mgr_factory([
            {"OrderId": "H1", "pnl_vwap": 1.0},
            {"OrderId": "H2", "pnl_vwap": None},
        ])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-09-11 10:00:00")

        assert "样本 1/2" in html
        assert "样本不足，结论仅供参考" in html

    def test_daily_series_meta_discloses_coverage(self, tca_mgr_factory):
        """按日走势披露有数据交易日数，且不补零（无数据日不出现在序列中）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "D1", "order_as_of_date": "20260803"},
            {"OrderId": "D2", "order_as_of_date": "20260804"},
        ])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260810")

        assert report["daily_series_meta"]["covered_days"] == 2
        assert len(report["daily_series"]) == 2
        assert {p["date"] for p in report["daily_series"]} == {"20260803", "20260804"}

    def test_html_notes_daily_coverage(self, tca_mgr_factory):
        """HTML 报告在走势图下标注覆盖交易日数。"""
        mgr = tca_mgr_factory([{"OrderId": "D1", "order_as_of_date": "20260803"}])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260810")
        html = render_report_html(report, None, "2026-09-11 10:00:00")

        assert "1 个有数据交易日" in html


# ── 缺陷 11：冲击分解的跨日恢复披露 ───────────────────────────────────────


class TestImpactRecoveryDisclosure:
    def test_impact_breakdown_counts_truncated(self, tca_mgr_factory):
        """冲击分解披露跨日恢复路由条数与占比（D15：分母为冲击计算样本）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "I1", "temp_impact_5min_bps": 1.0, "recovery_truncated": 1},
            {"OrderId": "I2", "perm_impact_bps": 2.0, "recovery_truncated": 0},
        ])
        impact = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["impact_breakdown"]

        assert impact["recovery_truncated_count"] == 1
        assert impact["impact_sample_count"] == 2
        assert impact["recovery_truncated_share"] == pytest.approx(0.5)

    def test_impact_breakdown_html_notes_truncation(self, tca_mgr_factory):
        """渲染层在冲击分解下方说明跨日兜底口径。"""
        mgr = tca_mgr_factory([
            {"OrderId": "I1", "recovery_truncated": 1},
            {"OrderId": "I2", "recovery_truncated": 0},
        ])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-09-11 10:00:00")

        assert "跨日兜底口径" in html


# ── 缺陷 8：时间范围 as_of_date 语义 ──────────────────────────────────────


class TestTimeRangeAsOf:
    def test_preset_day_uses_latest_data_date(self):
        """last=day 的数据截至日即最近数据日期。"""
        tr = resolve_time_range(last="day", latest_data_date="20260810")

        assert tr.as_of_date == "20260810"
        assert (tr.start_date, tr.end_date) == ("20260810", "20260810")

    def test_preset_month_uses_reference_date(self):
        """其余预设的截至日为参考日（today），与区间同源。"""
        tr = resolve_time_range(last="month", today=date(2026, 9, 11))

        assert tr.as_of_date == "20260911"
        assert (tr.start_date, tr.end_date) == ("20260801", "20260831")

    def test_explicit_range_as_of_is_end(self):
        """显式区间的截至日取用户指定截止日。"""
        tr = resolve_time_range("20260101", "20260131")

        assert tr.as_of_date == "20260131"


# ── 缺陷 14：口径声明数据化（REPORT_SPEC） ────────────────────────────────


class TestReportSpec:
    def test_report_spec_matches_implementation(self):
        """REPORT_SPEC 与聚合器 / 阈值 / 渲染常量同源。"""
        from CostView.src.monitoring.anomaly_query import DEFAULT_THRESHOLDS
        from CostView.src.monitoring.tca_report_html import (
            _MAX_ANOMALY_ROWS_RENDERED,
        )

        assert (
            report_spec.REPORT_SPEC["anomaly_row_limit"]
            == _MAX_ANOMALY_ROWS_RENDERED
        )
        # 加权表达式与聚合器实现一致
        sql = TcaReportAggregator._weighted_avg_sql("pnl_vwap")
        assert report_spec.REPORT_SPEC["weight_expression"] in sql
        # 严重度档位与阈值结构一致（warning / critical 均存在）
        levels = set(report_spec.REPORT_SPEC["anomaly_severity_levels"])
        for rule in DEFAULT_THRESHOLDS.values():
            assert levels <= set(rule)

    def test_footer_declares_version_and_limits(self):
        """脚注携带版本号、加权口径、明细上限与已知限制文档引用。"""
        text = report_spec.footer_text()

        assert report_spec.SPEC_VERSION in text
        assert "fill * p_avg" in text
        assert str(report_spec.REPORT_SPEC["anomaly_row_limit"]) in text
        assert report_spec.REPORT_SPEC["known_limitations_doc"] in text

    def test_footer_covers_p0_p1a_p1b_declarations(self):
        """F-c：脚注由 SPEC 绑定常量插值覆盖 P0/P1 新增口径（归档自证完整）。"""
        spec = report_spec.REPORT_SPEC
        text = report_spec.footer_text()

        # D4 排行门槛（双维）
        assert f"n≥{spec['ranking_min_sample']}" in text
        assert f"{spec['ranking_min_notional_share'] * 100:.1f}%" in text
        # D5 PWP 加权与小多图
        assert f"pwp_weight_mode={spec['pwp_weight_mode']}" in text
        assert f"Top {spec['pwp_by_exchange_top_markets']}" in text
        # F1 门槛口径 + F2 参与率分档（单路由/多路由 max）
        assert spec["anomaly_notional_gate"] in text
        assert spec["order_par_multi_route_rule"] in text
        assert f"{spec['order_par_critical_rate'] * 100:.0f}%" in text
        # D15 分母 + P0 缺口金额 / TCA 检测 / D1 轴策略
        assert spec["impact_truncated_share_denominator"] in text
        assert "未换算金额" in text
        assert "差集检测" in text
        assert spec["chart_axis"]["pnl_vwap"] in text

    def test_footer_declares_granularity(self):
        """026：脚注声明聚合粒度、周键口径与不补零约定（归档自证）。"""
        spec = report_spec.REPORT_SPEC
        text = report_spec.footer_text()

        assert f"默认 {spec['default_granularity']}" in text
        assert spec["week_key_mode"] in text
        assert "不补零" in text

    def test_chart_axis_policy_binds_implementation(self):
        """D1 / DP-5：轴锚定规则的声明与渲染层常量绑定。"""
        from CostView.src.monitoring.tca_report_html import (
            REPORT_SPEC_CHART_TICKS,
        )

        assert (
            report_spec.REPORT_SPEC["chart_axis"]["ticks_per_axis"]
            == REPORT_SPEC_CHART_TICKS
        )
        assert (
            report_spec.REPORT_SPEC["chart_axis"]["pnl_vwap"]
            == "symmetric-around-zero"
        )
        assert (
            report_spec.REPORT_SPEC["chart_axis"]["par_rate"] == "zero-anchored"
        )
        assert (
            report_spec.REPORT_SPEC["chart_axis"]["market_notional"]
            == "zero-anchored"
        )

    def test_report_spec_matches_measure_layer(self):
        """口径声明与 report_measure 实现常量一致（防「声明-实现」漂移）。"""
        from CostView.src.monitoring.tca_report_html import (
            _SAMPLE_COVERAGE_MIN_PCT,
        )

        spec = report_spec.REPORT_SPEC
        assert spec["weight_coverage_min_pct"] == rm.SAMPLE_COVERAGE_MIN_PCT
        assert _SAMPLE_COVERAGE_MIN_PCT == rm.SAMPLE_COVERAGE_MIN_PCT
        assert tuple(spec["unfilled_price_fallbacks"]) == rm.UNFILLED_PRICE_FALLBACKS
        assert tuple(spec["scope_modes"]) == (rm.WHITELIST_MODE, rm.USER_MODE)
        assert spec["scope_whitelist_source"] == "Config.BDIB_EXCHANGE"
        assert spec["anomaly_floor_exempt"] == {
            "rule": rm.FLOOR_EXEMPT_RULE, "severity": rm.FLOOR_EXEMPT_SEVERITY,
        }
        # 026：聚合粒度声明与 report_measure 实现单点一致
        assert tuple(spec["granularities"]) == rm.GRANULARITIES
        assert spec["default_granularity"] == rm.DEFAULT_GRANULARITY

    def test_header_shows_preset_and_as_of(self, tca_mgr_factory):
        """报告头自证报告期：preset + 数据截至日 + 口径版本。"""
        mgr = tca_mgr_factory([{"OrderId": "A1"}])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", as_of_date="20260803", preset="day",
        )
        html = render_report_html(report, None, "2026-09-11 10:00:00")

        assert "口径 last=day" in html
        assert "数据截至 2026-08-03" in html
        assert f"口径 v{report_spec.SPEC_VERSION}" in html


# ── P0-1：作用域统一（白名单 / 用户口径）───────────────────────────────────


class TestReportScopeUnified:
    def test_out_of_scope_market_excluded_from_all_sections(self, tca_mgr_factory):
        """白名单外市场不进任何小节，KPI / 市场概览 / 异常 / 覆盖率四处同口径。"""
        mgr = tca_mgr_factory([
            {"OrderId": "S1", "Exchange": "US", "par_rate": 0.15, "pnl_vwap": 0.0},
            {"OrderId": "S2", "Exchange": "CN", "par_rate": 0.15, "pnl_vwap": 0.0},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )

        assert report["kpi"]["route_count"] == 1
        assert {m["exchange"] for m in report["markets"]} == {"US"}
        assert report["anomaly"]["count"] == 1
        assert report["metric_coverage"]["rows"][0]["total_routes"] == 1
        assert report["filters"]["scope"]["mode"] == rm.WHITELIST_MODE

    def test_user_scope_records_out_of_scope_selection(self, tca_mgr_factory):
        """用户显式选择白名单外市场时计入报告并披露 out_of_scope（不静默混入）。"""
        mgr = tca_mgr_factory([{"OrderId": "S1", "Exchange": "CN"}])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", exchange="CN,US",
        )
        scope = report["filters"]["scope"]

        assert scope["mode"] == rm.USER_MODE
        assert scope["out_of_scope"] == ["CN"]
        assert report["kpi"]["route_count"] == 1  # 用户口径优先，白名单外市场仍计入
        html = render_report_html(report, None, "2026-09-15 10:00:00")
        assert "不在 BDIB 白名单内" in html

    def test_coverage_respects_user_scope(self, tca_mgr_factory):
        """用户按市场过滤时覆盖率同步收窄（与 KPI 共用作用域）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "U1", "Exchange": "US", "pnl_vwap": 1.0},
            {"OrderId": "H1", "Exchange": "HK", "pnl_vwap": None},
        ])
        coverage = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["pnl_vwap"], scope=rm.resolve_scope("HK"),
        )

        assert coverage["scope"]["exchanges"] == ["HK"]
        assert coverage["rows"][0]["total_routes"] == 1
        assert coverage["rows"][0]["coverage"]["pnl_vwap"] == 0.0


class TestMarketOverviewOrderCount:
    """市场概览 #Order：按 (OrderId, 日期) 去重，HTML 导出与前端同列。"""

    def test_order_count_dedupes_routes_by_order_and_date(self, tca_mgr_factory):
        mgr = tca_mgr_factory([
            {"OrderId": "A1", "RouteId": "R1"},
            {"OrderId": "A1", "RouteId": "R2"},
            {"OrderId": "A2", "RouteId": "R1"},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )

        row = report["market_notional_ranking"][0]
        assert row["route_count"] == 3      # 3 条路由
        assert row["order_count"] == 2      # A1 两条路由只算一张订单

    def test_html_market_overview_renders_order_column(self, tca_mgr_factory):
        # 2 条路由同属 1 张订单：Route 数与 #Order 取不同值，断言才能区分两列
        mgr = tca_mgr_factory([{"OrderId": "A1"}, {"OrderId": "A1", "RouteId": "R2"}])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )
        html = render_report_html(report, None, "2026-11-06 10:00:00")

        assert "#Order" in html
        assert "<td>2</td><td>1</td>" in html


# ── P0-2：加权 KPI 的样本量与权重覆盖披露 ─────────────────────────────────


class TestWeightCoverageDisclosure:
    def test_weight_coverage_exposes_subset_mean(self, tca_mgr_factory):
        """缺口集中在大单时：条数覆盖 50% 但权重覆盖近 0 → 标记结论不足。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W1", "fill": 1.0, "p_avg": 1.0, "pnl_vwap": 0.0},
            {"OrderId": "W2", "fill": 1000.0, "p_avg": 100.0, "pnl_vwap": None},
        ])
        coverage = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["weight_coverage"]
        entry = coverage["metrics"]["pnl_vwap"]

        assert (entry["n_used"], entry["n_total"]) == (1, 2)
        assert entry["sample_pct"] == pytest.approx(50.0)
        assert entry["weight_pct"] < 1.0
        assert entry["insufficient"] is True
        assert coverage["threshold_pct"] == rm.SAMPLE_COVERAGE_MIN_PCT

    def test_kpi_card_renders_sample_and_weight(self, tca_mgr_factory):
        """KPI 卡片副标题披露样本量与权重覆盖率（不再只有数值）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W1", "fill": 1.0, "p_avg": 1.0, "pnl_vwap": 0.0},
            {"OrderId": "W2", "fill": 1000.0, "p_avg": 100.0, "pnl_vwap": None},
        ])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-09-15 10:00:00")

        assert "样本 1/2" in html
        assert "权重覆盖" in html
        assert "样本/权重覆盖不足，结论仅供参考" in html


# ── P0-3：零成交路由的机会成本可见性 ──────────────────────────────────────


class TestZeroFillVisibility:
    def test_zero_fill_counts_and_notional(self, tca_mgr_factory):
        """零成交路由的缺口金额与委托金额：p_avg 缺失时按可达价格回退计量。"""
        mgr = tca_mgr_factory([
            {"OrderId": "Z1", "fill": 0.0, "RouteShares": 1000.0, "fill_count": 0,
             "p_avg": None, "p_arrival": 20.0, "Currency": "USD", "fx_rate": 1.0},
        ], with_fx=True)
        extra = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["extra_kpis"]

        assert extra["zero_fill_routes"] == 1
        assert extra["zero_fill_notional_usd"] == pytest.approx(20_000.0)
        # 原先 p_avg 为 NULL → 该路由对缺口贡献被 SUM 跳过（系统性低估）
        assert extra["unfilled_notional_usd"] == pytest.approx(20_000.0)
        assert extra["unfilled_notional_unpriced_routes"] == 0

    def test_unfilled_price_fallback_chain_and_unpriced(self, tca_mgr_factory):
        """价格回退链按 p_avg → p_arrival → p_decision → p_close；全缺则披露未计价。"""
        mgr = tca_mgr_factory([
            {"OrderId": "F1", "fill": 0.0, "RouteShares": 10.0, "fill_count": 0,
             "p_avg": None, "p_arrival": None, "p_decision": 5.0, "p_close": 7.0,
             "Currency": "USD", "fx_rate": 1.0},
            {"OrderId": "F2", "fill": 0.0, "RouteShares": 10.0, "fill_count": 0,
             "p_avg": None, "p_arrival": None, "p_decision": None, "p_close": None,
             "Currency": "USD", "fx_rate": 1.0},
        ], with_fx=True)
        extra = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["extra_kpis"]

        assert extra["unfilled_notional_usd"] == pytest.approx(50.0)  # F1 用 p_decision
        assert extra["unfilled_notional_unpriced_routes"] == 1        # F2 未计价
        assert extra["zero_fill_routes"] == 2

    def test_zero_fill_route_survives_floor_filters(self, tca_mgr_factory):
        """零成交路由（fill_pct critical）不受笔数/金额下限屏蔽，最严重情形可见。"""
        mgr = tca_mgr_factory([
            {"OrderId": "Z1", "fill": 0.0, "RouteShares": 1000.0, "fill_count": 0,
             "p_avg": None, "Amount": 0.0, "algo": "VWAP"},
            {"OrderId": "N1", "fill": 990.0, "RouteShares": 1000.0, "fill_count": 1,
             "par_rate": 0.07, "pnl_vwap": -1.0},
        ])
        # 默认下限（笔数 10 / 金额 10000 USD）下：Z1 豁免、N1 仍按下限过滤
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")

        assert report["anomaly"]["count"] == 1
        assert report["anomaly"]["rows"][0]["order_id"] == "Z1"
        assert any(
            h["key"] == "fill_pct" and h["severity"] == "critical"
            for h in report["anomaly"]["rows"][0]["hits"]
        )

    def test_zero_fill_kpi_cards_removed(self, tca_mgr_factory):
        """KPI 卡片区移除「总委托股数」「零成交路由」；异常路由计数并入「Route 总数」卡副标题。"""
        mgr = tca_mgr_factory([
            {"OrderId": "Z1", "fill": 0.0, "RouteShares": 1000.0, "fill_count": 0,
             "p_avg": None, "p_arrival": 20.0, "Currency": "USD", "fx_rate": 1.0},
        ], with_fx=True)
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-09-15 10:00:00")

        assert report["extra_kpis"]["zero_fill_routes"] == 1
        assert '<div class="label">总委托股数</div>' not in html
        assert '<div class="label">零成交路由</div>' not in html
        assert '<div class="label">异常路由</div>' not in html
        assert f"异常路由 {report['anomaly']['count']:,} · 见下方明细" in html


# ── P0-4：过滤条件与订单级聚合的口径一致性 ────────────────────────────────


class TestMeasureConsistency:
    def test_multivalue_filter_applies_to_anomaly(self, tca_mgr_factory):
        """多选过滤（逗号拼接）在异常清单中同样生效，不再静默清空。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A1", "Broker": "BROKERA", "par_rate": 0.15},
            {"OrderId": "B1", "Broker": "BROKERB", "par_rate": 0.15},
            {"OrderId": "C1", "Broker": "BROKERC", "par_rate": 0.15},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", broker="BROKERA,BROKERB",
            min_fill_count=0, min_notional_usd=0.0,
        )

        assert report["kpi"]["route_count"] == 2
        assert report["anomaly"]["count"] == 2
        assert {r["broker"] for r in report["anomaly"]["rows"]} == {
            "BROKERA", "BROKERB",
        }

    def test_order_par_rate_uses_full_scope_not_filtered_rows(self, tca_mgr_factory):
        """订单参与率按全量聚合：按 broker 过滤后组内统计仍反映整单（探针不失真）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "P1", "RouteId": "R1", "Broker": "BROKERA", "par_rate": 0.6},
            {"OrderId": "P1", "RouteId": "R2", "Broker": "BROKERB", "par_rate": 0.6},
        ])
        rows, _ = query_anomaly_routes_page(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            broker="BROKERA", min_fill_count=0, min_notional_usd=0.0,
        )

        assert len(rows) == 1
        # 过滤视图下仍是整单的 2 路由组：求和仅展示、判定看 max（0.6 < 100%）
        assert rows[0].order_par_rate == pytest.approx(1.2)
        assert rows[0].order_par_routes == 2
        assert rows[0].order_par_max == pytest.approx(0.6)
        assert rows[0].par_suspect is False


# ── 复核整改（2026-09-15）：归一化 / 契约绑定 / 订单级作用域 / 零成交对称性 ──


class TestReviewRemediation:
    def test_scope_values_normalized_and_deduped(self):
        """市场值大写归一后去重：'US, us' 不产生重复 IN 项与重复作用域文案。"""
        scope = rm.resolve_scope("US, us, hk")

        assert scope.exchanges == ("US", "HK")
        assert scope.describe() == "用户指定市场 US, HK"
        assert rm.resolve_scope("US").exchanges == ("US",)

    def test_floor_exempt_contract_bound_to_implementation(self):
        """下限豁免的声明（结构化）与实现常量绑定，改规则名时不会静默脱钩。"""
        assert rm.is_floor_exempt(
            [{"key": rm.FLOOR_EXEMPT_RULE, "severity": rm.FLOOR_EXEMPT_SEVERITY}]
        ) is True
        assert rm.is_floor_exempt([{"key": "fill_pct", "severity": "warning"}]) is False
        assert rm.is_floor_exempt([{"key": "overfill_pct", "severity": "critical"}]) is False
        assert rm.is_floor_exempt([]) is False

    def test_order_par_aggregation_honours_scope(self, tca_mgr_factory):
        """订单参与率聚合按作用域裁剪（与一致性探针同契约），不再无谓聚合全量市场。"""
        from CostView.src.monitoring.anomaly_query import _load_order_par_stats
        from data_access.storage.connection import AccessTier

        mgr = tca_mgr_factory([
            {"OrderId": "P1", "RouteId": "R1", "Exchange": "US", "par_rate": 0.6},
            {"OrderId": "P1", "RouteId": "R2", "Exchange": "HK", "par_rate": 0.6},
        ])
        conn = mgr.get_connection("fill_bdib", AccessTier.READ)
        try:
            scoped = _load_order_par_stats(
                conn, "20260803", "20260803", rm.resolve_scope("US"),
            )
        finally:
            conn.close()

        us_stat = scoped[rm.order_par_key("P1", "20260803", "US")]
        assert us_stat.par_sum == pytest.approx(0.6)
        assert us_stat.route_count == 1
        assert us_stat.max_rate == pytest.approx(0.6)
        # 作用域在聚合内裁剪：白名单外/未选市场的键根本不参与聚合
        assert rm.order_par_key("P1", "20260803", "HK") not in scoped

    def test_fill_null_treated_as_zero_fill(self, tca_mgr_factory):
        """fill 缺失的零成交路由与 KPI 口径对称：计入零成交且不被下限屏蔽。"""
        mgr = tca_mgr_factory([
            {"OrderId": "Z1", "fill": None, "RouteShares": 1000.0, "fill_count": 0,
             "p_avg": None, "Amount": 0.0, "algo": "VWAP"},
        ])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")

        assert report["extra_kpis"]["zero_fill_routes"] == 1
        assert [r["order_id"] for r in report["anomaly"]["rows"]] == ["Z1"]
        assert report["anomaly"]["rows"][0]["completion_rate"] == 0.0
        assert report["anomaly"]["rows"][0]["unfilled"] == pytest.approx(1000.0)


# ── 第五轮 P0 审计修复：缺口金额 fx 口径 / TCA 整日缺失 / SLA 分母 / CSV 闭环 ──


class TestBdibWeightFxContract:
    """缺口金额换算与 KPI 同源（D8）：fill_bdib 回填 + 小计价单位修正 + 逐行换算。"""

    def test_minor_unit_correction_applied(self, tca_mgr_factory):
        """GBp 小计价单位路由的缺口金额须 ×0.01（此前缺修正被高估 100 倍）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "F1", "Currency": "GBp", "fx_rate": 1.3,
             "fill": 100.0, "p_avg": 250.0},
        ], with_fx=True)
        weight, fx_usd = BdibHealthService(mgr)._load_ticker_weight(
            "20260803", "20260803", rm.resolve_scope(None),
        )

        assert fx_usd is True
        _, notional_usd, unconvertible = weight[("20260803", "AAPL US Equity")]
        assert notional_usd == pytest.approx(100 * 250 * 1.3 * 0.01)
        assert unconvertible == 0.0

    def test_missing_fx_row_excluded_and_disclosed(self, tca_mgr_factory):
        """缺汇率的路由逐行排除出 USD 金额，其本币金额进入未换算披露（不再整组回退）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "F1", "Currency": "GBp", "fx_rate": 1.3,
             "fill": 100.0, "p_avg": 250.0},
            {"OrderId": "F2", "Currency": "EUR", "fx_rate": None,
             "fill": 200.0, "p_avg": 10.0},
        ], with_fx=True)
        weight, _ = BdibHealthService(mgr)._load_ticker_weight(
            "20260803", "20260803", rm.resolve_scope(None),
        )

        _, notional_usd, unconvertible = weight[("20260803", "AAPL US Equity")]
        assert notional_usd == pytest.approx(325.0)
        assert unconvertible == pytest.approx(2000.0)

    def test_fill_bdib_backfill_used(self, tmp_path):
        """tca.fx_rate 缺失时经 fill_bdib 回填补全（与 KPI 的 COALESCE 链一致）。"""
        db_path = tmp_path / "fb_backfill.db"
        conn = sqlite3.connect(str(db_path))
        conn.execute(_TCA_DDL)
        conn.execute("ALTER TABLE tca_route_summary ADD COLUMN fx_rate REAL")
        _insert_route(conn, "F1", "20260803",
                      Currency="EUR", fx_rate=None, fill=100.0, p_avg=2.0)
        conn.execute(
            "CREATE TABLE fill_bdib (OrderId TEXT, RouteId TEXT, "
            "order_as_of_date TEXT, fill_volume REAL, fx_rate REAL)"
        )
        conn.execute("INSERT INTO fill_bdib VALUES ('F1', 'R1', '20260803', 10.0, 1.1)")
        conn.commit()
        conn.close()

        mgr = ConnectionManager(path_overrides={"fill_bdib": db_path})
        weight, fx_usd = BdibHealthService(mgr)._load_ticker_weight(
            "20260803", "20260803", rm.resolve_scope(None),
        )

        assert fx_usd is True
        assert weight[("20260803", "AAPL US Equity")][1] == pytest.approx(100 * 2.0 * 1.1)

    def test_no_fx_column_reports_local_currency(self, tca_mgr_factory):
        """旧 schema 无 fx_rate 列：金额为本币合计且显式标注非 USD 口径。"""
        mgr = tca_mgr_factory([{"OrderId": "F1", "fill": 100.0, "p_avg": 2.0}])
        weight, fx_usd = BdibHealthService(mgr)._load_ticker_weight(
            "20260803", "20260803", rm.resolve_scope(None),
        )

        assert fx_usd is False
        assert weight[("20260803", "AAPL US Equity")][1] == pytest.approx(200.0)

    def test_health_payload_discloses_notional_fx_mode(self, tca_mgr_factory, tmp_path):
        """健康 payload 显式区分 USD / 本币口径，渲染层据此提示。"""
        TestTcaGapDetection._make_processed_fills(tmp_path, ["20260803"])
        mgr_local = tca_mgr_factory([{"OrderId": "F1", "fill": 100.0}])
        health_local = BdibHealthService(mgr_local).get_health(
            "20260803", "20260803", scope=rm.resolve_scope(None),
        )
        assert health_local["gap_notional_fx_usd"] is False

        mgr_usd = tca_mgr_factory(
            [{"OrderId": "F2", "Currency": "EUR", "fx_rate": 1.1, "fill": 100.0}],
            with_fx=True,
        )
        health_usd = BdibHealthService(mgr_usd).get_health(
            "20260803", "20260803", scope=rm.resolve_scope(None),
        )
        assert health_usd["gap_notional_fx_usd"] is True


class TestTcaGapDetection:
    """TCA 整日缺失检测（D11）：有成交但无 TCA 汇总的日期可定位。"""

    @staticmethod
    def _make_processed_fills(tmp_path: Path, dates: list[str]) -> None:
        """构造 processed_fills.db（含 Exchange 列，作用域过滤可用）。"""
        conn = sqlite3.connect(str(tmp_path / "processed_fills.db"))
        conn.execute(
            "CREATE TABLE processed_fills (order_as_of_date TEXT, "
            "equ_ticker TEXT, Exchange TEXT)"
        )
        for d in dates:
            conn.execute(
                "INSERT INTO processed_fills VALUES (?, 'AAPL US Equity', 'US')", [d],
            )
        conn.commit()
        conn.close()

    def test_gap_dates_detected_and_disclosed(self, tca_mgr_factory, tmp_path):
        self._make_processed_fills(tmp_path, ["20260803", "20260804"])
        mgr = tca_mgr_factory([{"OrderId": "G1", "order_as_of_date": "20260803"}])
        health = BdibHealthService(mgr).get_health(
            "20260803", "20260804", scope=rm.resolve_scope("US"),
        )

        assert health["tca_gap_dates"] == ["20260804"]
        entries = {d["date"]: d for d in health["dates"]}
        assert entries["20260803"]["tca_missing"] is False
        assert entries["20260804"]["tca_missing"] is True
        assert health["summary"]["tca_missing_dates"] == 1

    def test_html_data_quality_warns_tca_gap(self, tca_mgr_factory, tmp_path):
        self._make_processed_fills(tmp_path, ["20260803", "20260804"])
        mgr = tca_mgr_factory([{"OrderId": "G1", "order_as_of_date": "20260803"}])
        health = BdibHealthService(mgr).get_health(
            "20260803", "20260804", scope=rm.resolve_scope("US"),
        )
        html = render_report_html({"filters": {}}, health, "2026-09-15 10:00:00")

        assert "有成交记录但无 TCA 汇总" in html
        assert "20260804" in html

    def test_coverage_table_highlights_tca_gap(self):
        """覆盖率表对 TCA 整日缺失日整行橙底高亮。"""
        coverage = {
            "metrics": ["pnl_vwap"],
            "bdib_dependent_metrics": ["pnl_vwap"],
            "null_reasons": {"pnl_vwap": "bdib_cutoff"},
            "expected_null_metrics": [],
            "overall": {"coverage": 80.0, "sla_coverage": 80.0},
            "rows": [{
                "date": "20260804", "exchange": None, "total_routes": 10,
                "coverage": {"pnl_vwap": 80.0},
                "sla_coverage": {"pnl_vwap": 80.0},
                "null_counts": {"pnl_vwap": 2},
            }],
        }
        html = _render_coverage_table(coverage, set(), {"20260804"})

        assert "#3a2a1a" in html  # TCA 缺失日整行橙底
        assert "TCA 整日缺失" in html


class TestSlaDenominatorStructural:
    """SLA 分母结构性修正（D14）：零成交与 BDIB 缺口路由豁免。"""

    def test_zero_fill_route_exempt_from_auction_denominator(self, tca_mgr_factory):
        mgr = tca_mgr_factory([
            {"OrderId": "A1", "fill": None},                        # 零成交（旧 schema NULL）
            {"OrderId": "A2", "fill": 900.0, "fill_close": 900.0},  # 纯竞价
        ])
        coverage = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["pnl_vwap_continuous"],
        )

        row = coverage["rows"][0]
        # 两条路由均为结构内必然 NULL → SLA 分母为 0 → 无 SLA 值（此前分母=1，SLA=0%）
        assert row["sla_coverage"]["pnl_vwap_continuous"] is None
        assert row["coverage"]["pnl_vwap_continuous"] == 0.0

    def test_bdib_gap_route_removed_from_sla_denominator(self, tca_mgr_factory):
        mgr = tca_mgr_factory([
            # 有成交但核心 BDIB 依赖指标全 NULL → BDIB 缺口路由
            {"OrderId": "B1", "par_rate": None, "pnl_vwap": None,
             "p_arrival": None, "p_close": None},
            {"OrderId": "B2", "pnl_vwap": -2.5, "p_arrival": 150.0},
        ])
        coverage = MetricCoverageService(mgr).get_coverage(
            "20260803", "20260803", ["p_arrival"],
        )

        row = coverage["rows"][0]
        assert row["coverage"]["p_arrival"] == 50.0
        # SLA 分母剔除 B1：1/1 = 100%（此前 1/2 = 50%，SLA 随管道缺口波动）
        assert row["sla_coverage"]["p_arrival"] == 100.0
        # 豁免规模随行披露：探针误豁免（bdib_cutoff 残余）的规模可观测、可审计
        assert row["bdib_gap_routes"] == 1

    def test_local_fx_note_rendered_in_appendix(self):
        """旧 schema（本币口径）时缺口附录显式提示，避免读者把本币数读作 USD。"""
        from CostView.src.monitoring.tca_report_html import _render_health_appendix

        health = {
            "status": "ok",
            "gap_notional_fx_usd": False,
            "dates": [{
                "date": "20260803", "status": "partial", "coverage_pct": 66.7,
                "missing_ticker_count": 1, "missing_tickers": ["MSFT US Equity"],
                "missing_route_count": 1, "missing_notional": 200.0,
                "retention_days_left": 20,
            }],
            "summary": {"total_missing_routes": 1, "total_missing_notional": 200.0},
        }
        html = _render_health_appendix(health)

        assert "缺口金额为本币口径" in html

        health["gap_notional_fx_usd"] = True
        html_usd = _render_health_appendix(health)
        assert "本币口径" not in html_usd

    def test_spec_binds_bdib_gap_denominator(self):
        """声明层与实现层的 bdib_missing 分母口径绑定（R5 同款结构化绑定）。"""
        assert (
            report_spec.REPORT_SPEC["sla_bdib_missing_denominator"]
            == SLA_DENOMINATOR_BY_REASON["bdib_missing"]
        )


class TestHtmlExportCsvClosure:
    """export-html 的异常明细 CSV 交付闭环（D16）：export_ref 不再恒为 None。"""

    def test_csv_written_for_anomaly_rows(self, tmp_path, monkeypatch):
        monkeypatch.setattr(tempfile, "gettempdir", lambda: str(tmp_path))
        report = {"anomaly": {"rows": [
            {"order_id": "O1", "route_id": "R1", "date": "20260803", "hits": []},
            {"order_id": "O2", "route_id": "R1", "date": "20260803", "hits": []},
        ]}}

        csv_path = monitoring_router._export_anomaly_csv_for_html(report)

        assert csv_path is not None and csv_path.exists()
        assert csv_path.name.startswith("anomaly_")
        content = csv_path.read_text(encoding="utf-8-sig")
        assert "O1" in content and "O2" in content

    def test_no_rows_returns_none(self, tmp_path, monkeypatch):
        monkeypatch.setattr(tempfile, "gettempdir", lambda: str(tmp_path))

        assert monitoring_router._export_anomaly_csv_for_html(
            {"anomaly": {"rows": []}}
        ) is None


# ── P1-a 批次：排行门槛 / PWP 加权 / 金额一致性 / 冲击样本分母 ────────────────


class TestRankingSampleGate:
    """排行双维门槛与双侧输出（D4 / DP-1 定稿口径 B）。"""

    def test_small_group_excluded(self, tca_mgr_factory):
        """n_used 不足门槛的 broker 组不上榜，且排除量披露。"""
        mgr = tca_mgr_factory([
            {"OrderId": "S1", "Broker": "SMALL", "pnl_vwap": -9.0},
            {"OrderId": "S2", "Broker": "SMALL", "pnl_vwap": -9.5},
            *[{"OrderId": f"B{i}", "Broker": "BIG", "pnl_vwap": -1.0}
              for i in range(6)],
        ])
        rankings = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["rankings"]

        assert [r["name"] for r in rankings["by_broker"]] == ["BIG"]
        assert rankings["meta"]["excluded_by_broker"] == 1

    def test_dual_side_output(self, tca_mgr_factory):
        """最优（升序）与最差（降序）双侧各自排序输出，尾部劣者可见。"""
        mgr = tca_mgr_factory([
            *[{"OrderId": f"P{i}", "Broker": "GOOD", "pnl_vwap": -5.0}
              for i in range(6)],
            *[{"OrderId": f"Q{i}", "Broker": "BAD", "pnl_vwap": 5.0}
              for i in range(6)],
        ])
        rankings = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["rankings"]

        assert rankings["by_broker"][0]["name"] == "GOOD"
        assert rankings["by_broker_worst"][0]["name"] == "BAD"

    def test_notional_share_gate(self, tca_mgr_factory):
        """样本够但金额占比边缘的组同样排除（经济相关性维度）。"""
        mgr = tca_mgr_factory([
            *[{"OrderId": f"B{i}", "Broker": "BIG", "fill": 1000.0,
               "p_avg": 100.0, "pnl_vwap": -1.0} for i in range(6)],
            *[{"OrderId": f"T{i}", "Broker": "TINY", "fill": 1.0,
               "p_avg": 1.0, "pnl_vwap": -9.0} for i in range(6)],
        ])
        rankings = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["rankings"]

        # TINY 权重 6 / 总 600006 ≈ 0.0001% < 0.1% → 排除
        assert [r["name"] for r in rankings["by_broker"]] == ["BIG"]
        assert rankings["meta"]["excluded_by_broker"] == 1

    def test_spec_binds_ranking_gate(self):
        """声明层与实现层的排行门槛绑定（R5 模式）。"""
        assert (
            report_spec.REPORT_SPEC["ranking_min_sample"]
            == report_aggregator._RANKING_MIN_SAMPLE
        )
        assert (
            report_spec.REPORT_SPEC["ranking_min_notional_share"]
            == report_aggregator._RANKING_MIN_NOTIONAL_SHARE
        )


class TestPwpWeighting:
    """PWP 加权口径与分市场小多图数据（D5 / DP-2 定稿）。"""

    def test_pwp_uses_traded_weight(self, tca_mgr_factory):
        """PWP 为成交额加权而非等权 AVG（与加权 KPI 同源、可对账）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W1", "fill": 900.0, "p_avg": 150.0, "pwp_5": 1.0},
            {"OrderId": "W2", "fill": 100.0, "p_avg": 10.0, "pwp_5": 9.0},
        ])
        curve = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["pwp_curve"]

        w5 = next(c for c in curve if c["rate"] == 5)["avg_pwp"]
        assert w5 == pytest.approx((1.0 * 135000 + 9.0 * 1000) / 136000)

    def test_pwp_by_exchange_returns_top_markets(self, tca_mgr_factory):
        """分市场曲线按组成交额降序输出 Top N，逐市场可解释。"""
        mgr = tca_mgr_factory([
            {"OrderId": "U1", "Exchange": "US", "fill": 1000.0, "pwp_5": 1.0},
            {"OrderId": "H1", "Exchange": "HK", "fill": 100.0, "pwp_5": 2.0},
        ])
        markets = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["pwp_by_exchange"]

        assert [m["exchange"] for m in markets] == ["US", "HK"]
        assert len(markets[0]["curve"]) == 5

    def test_pwp_in_weighted_metrics_system(self, tca_mgr_factory):
        """PWP 纳入 weight_coverage 披露体系（样本/权重覆盖可得）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "W1", "fill": 100.0, "p_avg": 10.0, "pwp_5": 1.0},
        ])
        metrics = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["weight_coverage"]["metrics"]

        assert "pwp_5" in metrics
        assert report_spec.REPORT_SPEC["pwp_weight_mode"] == "traded"


class TestAmountSemantics:
    """F1（2026-11-03）：Amount 是委托股数；金额列与门槛改用 fill×p_avg。"""

    def test_notional_columns_use_fill_times_pavg(self, tca_mgr_factory):
        """异常明细金额 = fill×p_avg（USD 再乘汇率），Amount 仅作委托股数返回。"""
        mgr = tca_mgr_factory([
            {"OrderId": "NVR", "Amount": 10.0, "RouteShares": 10.0, "fill": 10.0,
             "p_avg": 8178.0, "pnl_vwap": -30.0},
        ], with_fx=True)
        rows, _ = query_anomaly_routes_page(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            min_fill_count=0, min_notional_usd=10000.0,
        )

        assert [r.order_id for r in rows] == ["NVR"]
        assert rows[0].amount_shares == pytest.approx(10.0)
        assert rows[0].notional_local == pytest.approx(81_780.0)
        assert rows[0].notional_usd == pytest.approx(81_780.0)

    def test_gate_reads_fill_not_amount(self, tca_mgr_factory):
        """门槛只看成交额：Amount 大不能抬过门槛，Amount 小也不再被误杀。"""
        mgr = tca_mgr_factory([
            # 成交额仅 100 USD（< 10000），Amount 50 万股不参与判定 → 剔除
            {"OrderId": "BIGAMT", "Amount": 500_000.0, "RouteShares": 10.0,
             "fill": 10.0, "p_avg": 10.0, "pnl_vwap": -30.0},
            # 成交额 81,780 USD；Amount=10 股不得再把它挡在门槛外 → 入选
            {"OrderId": "NVR", "Amount": 10.0, "RouteShares": 10.0, "fill": 10.0,
             "p_avg": 8178.0, "pnl_vwap": -30.0},
        ], with_fx=True)
        rows, _, throttle = query_anomaly_routes_page_ex(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            min_fill_count=0, min_notional_usd=10000.0,
        )

        assert {r.order_id for r in rows} == {"NVR"}
        assert throttle["excluded_by_notional"] == 1
        assert throttle["floor_exempted"] == 0

    def test_amount_probe_and_tolerance_removed(self, tca_mgr_factory):
        """amount_consistency 探针与容差声明随 F1 删除（不保留同名指标）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A1", "Amount": 1000.0, "fill": 100.0, "p_avg": 10.0},
        ])
        consistency = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["metric_coverage"]["consistency"]

        assert "amount_consistency_pct" not in consistency
        assert "amount_mismatch_routes" not in consistency
        assert "amount_consistency_tolerance_pct" not in report_spec.REPORT_SPEC
        assert report_spec.REPORT_SPEC["anomaly_notional_gate"] == "fill-times-pavg-fx"
        # F1/F2（2026-11-03）之后口径继续演进（210 §4.12 横幅），版本号恒不早于 F1
        assert report_spec.SPEC_VERSION >= "2026.11.03"

    def test_html_shows_amount_shares_and_traded_notional(self, tca_mgr_factory):
        """HTML：新增「委托股数」列，金额显示 fill×p_avg，金额一致性告警消失。"""
        mgr = tca_mgr_factory([
            {"OrderId": "NVR", "Amount": 10.0, "RouteShares": 10.0, "fill": 10.0,
             "p_avg": 8178.0, "pnl_vwap": -30.0},
        ], with_fx=True)
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=10000.0,
        )
        html = render_report_html(report, None, "2026-11-03 10:00:00")

        assert "委托股数" in html
        assert "81.8K" in html          # fill × p_avg = 81,780
        assert "金额一致性" not in html


class TestOrderParRuleBinding:
    """F2：参与率越界线 / critical 档唯一实现源，与规则默认值、SPEC 三处一致。"""

    def test_par_thresholds_single_source(self):
        assert rm.ORDER_PAR_SUSPECT_RATE == pytest.approx(1.0)
        assert rm.ORDER_PAR_CRITICAL_RATE == pytest.approx(10.0)
        for key in ("order_par_single_gt100", "route_par_extreme"):
            assert DEFAULT_THRESHOLDS[key]["mode"] == "above-strict"
            assert (
                DEFAULT_THRESHOLDS[key]["warning"]
                == rm.ORDER_PAR_SUSPECT_RATE * 100
            )
            assert (
                DEFAULT_THRESHOLDS[key]["critical"]
                == rm.ORDER_PAR_CRITICAL_RATE * 100
            )
        assert (
            report_spec.REPORT_SPEC["order_par_suspect_rate"]
            == rm.ORDER_PAR_SUSPECT_RATE
        )
        assert (
            report_spec.REPORT_SPEC["order_par_critical_rate"]
            == rm.ORDER_PAR_CRITICAL_RATE
        )
        assert (
            report_spec.REPORT_SPEC["order_par_multi_route_rule"] == "max-route-rate"
        )

    def test_html_multi_route_shows_max_not_sum(self, tca_mgr_factory):
        """HTML：多路由行显示 max 与路由数，不显示不可加总的求和值。"""
        mgr = tca_mgr_factory([
            {"OrderId": "M2", "RouteId": "R1", "par_rate": 0.5},
            {"OrderId": "M2", "RouteId": "R2", "par_rate": 1.5},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )
        html = render_report_html(report, None, "2026-11-03 10:00:00")

        assert "max 150.00%" in html
        assert "2 routes" in html
        # 求和 0.5 + 1.5 = 200% 不可加总，不得渲染
        assert "200.00%" not in html


class TestImpactTruncatedShare:
    """冲击截断占比分母 = 冲击计算样本（D15 / DP-4 定稿）。"""

    def test_share_uses_impact_sample(self, tca_mgr_factory):
        """分母为任一冲击指标可计算的路由数（全量路由会稀释渗透度）。"""
        mgr = tca_mgr_factory([
            {"OrderId": "I1", "temp_impact_5min_bps": 1.0, "recovery_truncated": 1},
            {"OrderId": "I2", "perm_impact_bps": 2.0},
            {"OrderId": "I3"},  # 无冲击值 → 不入分母
        ])
        impact = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["impact_breakdown"]

        assert impact["impact_sample_count"] == 2
        assert impact["recovery_truncated_share"] == pytest.approx(0.5)

    def test_spec_binds_denominator(self):
        """声明层与实现层的分母口径绑定（R5 模式）。"""
        assert (
            report_spec.REPORT_SPEC["impact_truncated_share_denominator"]
            == report_aggregator.IMPACT_TRUNCATED_SHARE_DENOMINATOR
        )


class TestChartAxisPolicy:
    """D1 / DP-5：双轴 + 零轴 + 真实刻度（SVG 产物护栏）。"""

    @staticmethod
    def _text_y_by_value(svg: str) -> dict[float, float]:
        """从 PWP/曲线数值标签提取 值 → y 坐标 映射（SVG y 向下增长）。"""
        import re

        return {
            float(v): float(y)
            for y, v in re.findall(
                r'<text x="[\d.]+" y="([\d.]+)" fill="#9fb3c8"[^>]*>'
                r"(-?\d+\.\d+)</text>",
                svg,
            )
        }

    def test_daily_series_has_zero_axis_and_ticks(self):
        """零轴虚线元素 + 双轴真实刻度值存在（护栏：声明与实现不漂移）。"""
        from CostView.src.monitoring.tca_report_html import _svg_daily_series

        series = [
            {"date": "20260803", "weighted_pnl_vwap": -8.0, "avg_par_rate": 0.2},
            {"date": "20260804", "weighted_pnl_vwap": -2.0, "avg_par_rate": 0.4},
        ]
        svg = _svg_daily_series(series)

        assert "stroke-dasharray" in svg          # 零轴虚线
        assert "-8.8" in svg                       # 左轴负刻度（对称域）
        assert ">0.0</text>" in svg                # 右轴零锚定刻度
        assert "加权 pnl_vwap" in svg and "平均 par_rate" in svg

    def test_negative_only_series_keeps_optimum_at_bottom(self):
        """全程为负的成本线：最优点（最负）靠近画布底部而非顶部（误读修复）。"""
        import re

        from CostView.src.monitoring.tca_report_html import _svg_daily_series

        series = [
            {"date": "20260803", "weighted_pnl_vwap": -2.0, "avg_par_rate": None},
            {"date": "20260804", "weighted_pnl_vwap": -8.0, "avg_par_rate": None},
        ]
        svg = _svg_daily_series(series)
        pts = [
            tuple(float(v) for v in pair.split(","))
            for pair in re.findall(r'points="([^"]+)"', svg)[0].split()
        ]

        # SVG y 向下增长：最负点（-8）的 y 必须大于 -2 的 y（底部 = 优）
        assert pts[1][1] > pts[0][1]

    def test_market_trend_zero_anchored(self):
        """市场金额趋势零锚定：5% 日间波动不再被放大成暴跌（伪波动消除）。"""
        import re

        from CostView.src.monitoring.tca_report_html import _svg_market_trend

        points = [
            {"date": "20260803", "exchange": "US", "notional_usd": 1_000_000.0},
            {"date": "20260804", "exchange": "US", "notional_usd": 950_000.0},
        ]
        svg = _svg_market_trend(points)
        coords = [
            tuple(float(v) for v in pair.split(","))
            for pair in re.findall(r'points="([^"]+)"', svg)[0].split()
        ]
        y1, y2 = coords[0][1], coords[1][1]

        # 旧口径（min 锚定）下两点的 y 差为整个绘图高（~212px）；零锚定后 ~10px
        assert abs(y2 - y1) < 30

    def test_pwp_small_multiples_share_domain(self):
        """F-d：小多图各面板共享 y 域（跨市场视觉比较成立）。"""
        from CostView.src.monitoring.tca_report_html import _render_pwp_small_multiples

        markets = [
            {"exchange": "US", "name": "美国",
             "curve": [{"rate": 5, "avg_pwp": 1.0}, {"rate": 10, "avg_pwp": 2.0}]},
            {"exchange": "HK", "name": "香港",
             "curve": [{"rate": 5, "avg_pwp": 9.0}, {"rate": 10, "avg_pwp": 10.0}]},
        ]
        y_by_value = self._text_y_by_value(_render_pwp_small_multiples(markets))

        # 共享域 [1,10]：US 面板的 2.0 必须显著低于 HK 面板的 9.0
        # （独立归一时 2.0 在 US 面板底部、9.0 在 HK 面板顶部，高度不可比）
        assert y_by_value[2.0] > y_by_value[9.0]


class TestAnomalyThrottleDisclosure:
    """D6：异常节流统计回传与披露。"""

    @staticmethod
    def _rows():
        return [
            # 入选：critical 命中 + 笔数/金额过门槛
            {"OrderId": "H1", "pnl_vwap": -30.0, "fill_count": 20,
             "fill": 900.0, "p_avg": 150.0},
            # 笔数下限剔除
            {"OrderId": "H2", "pnl_vwap": -30.0, "fill_count": 2,
             "fill": 900.0, "p_avg": 150.0},
            # 金额下限剔除（成交额 900×10 = 9,000 < 10000；Amount 不参与判定）
            {"OrderId": "H3", "pnl_vwap": -30.0, "fill_count": 20,
             "fill": 900.0, "p_avg": 10.0, "Amount": 100.0},
            # 严重未完成豁免（fill_pct critical）→ 入选且不计门槛
            {"OrderId": "Z1", "fill": None, "RouteShares": 1000.0,
             "pnl_vwap": -2.5},
        ]

    def test_throttle_stats_counted(self, tca_mgr_factory):
        mgr = tca_mgr_factory(self._rows(), with_fx=True)
        rows, total, throttle = query_anomaly_routes_page_ex(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            min_fill_count=10, min_notional_usd=10000.0,
        )

        assert total == 2
        assert {r.order_id for r in rows} == {"H1", "Z1"}
        assert throttle["threshold_hits"] == 4
        assert throttle["excluded_by_fill_count"] == 1
        assert throttle["excluded_by_notional"] == 1
        assert throttle["floor_exempted"] == 1
        assert throttle["fill_count_column_missing"] is False

    def test_legacy_two_tuple_signature_still_works(self, tca_mgr_factory):
        """旧二元解包签名保留一个版本周期（复核接线提醒：双解包点同测）。"""
        mgr = tca_mgr_factory(self._rows(), with_fx=True)
        rows, total = query_anomaly_routes_page(
            mgr, "20260803", "20260803", ThresholdRules.from_payload(None),
            min_fill_count=10, min_notional_usd=10000.0,
        )

        assert total == 2
        assert len(rows) == 2

    def test_build_report_discloses_throttle(self, tca_mgr_factory):
        """payload 携带 throttle，渲染层在明细 notes 区披露。"""
        mgr = tca_mgr_factory(self._rows(), with_fx=True)
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=10, min_notional_usd=10000.0,
        )
        html = render_report_html(report, None, "2026-09-15 10:00:00")

        assert report["anomaly"]["throttle"]["excluded_by_fill_count"] == 1
        assert "异常节流" in html
        assert "笔数下限剔除 1 条" in html
        assert "严重未完成豁免 1 条" in html


# ── 026 阶段一：聚合粒度与期间键（周度 / 月度）─────────────────────────────


class TestGranularityPeriodKeys:
    """026 阶段一：粒度参数与期间键（口径单点 report_measure）。

    覆盖 plan §3.3 要求的跨年周 / 空周 / 单日周 / 按日等价四类边界，
    并锁死周键实现路线（SQLite 3.45.3 不支持 %G/%V，见 plan §3.1.0）。
    """

    def test_day_key_is_raw_column(self):
        """day 粒度期间键直接返回原始列 —— 按日产出逐字节等价的实现基础。"""
        assert rm.period_key_expr("day") == "order_as_of_date"
        assert rm.period_key_expr(None) == "order_as_of_date"
        assert rm.validate_granularity("") == rm.DEFAULT_GRANULARITY
        assert rm.period_key_select("day") == "order_as_of_date AS period_key"

    def test_invalid_granularity_raises(self):
        """非法粒度显式报错，不静默降级为 day（口径必须显式）。"""
        with pytest.raises(ValueError, match="不支持的粒度"):
            rm.validate_granularity("quarter")

    def test_week_series_merges_cross_year_week(self, tca_mgr_factory):
        """跨年周按 ISO 8601 归属：2025-12-29 ~ 2026-01-04 同属 2026-W01。

        这是 %Y-%W 路线的反例（它会把该周拆成 2025-52 / 2026-00），
        故本用例同时锁死周键实现路线。
        """
        mgr = tca_mgr_factory([
            {"OrderId": "A", "order_as_of_date": "20251229"},
            {"OrderId": "B", "order_as_of_date": "20251231"},
            {"OrderId": "C", "order_as_of_date": "20260101"},
            {"OrderId": "D", "order_as_of_date": "20260104"},
            {"OrderId": "E", "order_as_of_date": "20260105"},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20251229", "20260105", granularity="week",
        )

        counts = {p["date"]: p["route_count"] for p in report["daily_series"]}
        assert counts == {"2026-W01": 4, "2026-W02": 1}

    def test_week_series_omits_empty_periods(self, tca_mgr_factory):
        """空周不补零（延续既有「仅含有数据交易日」约定），仅披露覆盖期间数。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A", "order_as_of_date": "20260106"},
            {"OrderId": "B", "order_as_of_date": "20260127"},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260101", "20260131", granularity="week",
        )

        assert [p["date"] for p in report["daily_series"]] == ["2026-W02", "2026-W05"]
        assert report["daily_series_meta"]["covered_days"] == 2
        assert report["daily_series_meta"]["granularity"] == "week"

    def test_single_day_week_is_kept(self, tca_mgr_factory):
        """单日周（节假日）照常成组，数值等于该日。"""
        mgr = tca_mgr_factory([
            {"OrderId": "H", "order_as_of_date": "20251225", "pnl_vwap": -8.0},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20251222", "20251228", granularity="week",
        )

        assert [p["date"] for p in report["daily_series"]] == ["2025-W52"]
        assert report["daily_series"][0]["weighted_pnl_vwap"] == pytest.approx(-8.0)

    def test_month_key_format(self, tca_mgr_factory):
        """月键为 YYYY-MM，且同月多日合并。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A", "order_as_of_date": "20260106"},
            {"OrderId": "B", "order_as_of_date": "20260120"},
            {"OrderId": "C", "order_as_of_date": "20260203"},
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260101", "20260228", granularity="month",
        )

        assert [p["date"] for p in report["daily_series"]] == ["2026-01", "2026-02"]

    def test_market_trend_crosses_period_and_exchange(self, tca_mgr_factory):
        """分市场 × 周度交叉：按 (ISO 周, Exchange) 分组，金额守恒。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A", "order_as_of_date": "20260106", "Exchange": "US"},
            {"OrderId": "B", "order_as_of_date": "20260107", "Exchange": "US"},
            {"OrderId": "C", "order_as_of_date": "20260107", "Exchange": "LN"},
            {"OrderId": "D", "order_as_of_date": "20260113", "Exchange": "US"},
        ], with_fx=True)
        report = TcaReportAggregator(mgr).build_report(
            "20260101", "20260131", granularity="week",
        )

        trend = report["market_notional_trend"]
        assert sorted((p["date"], p["exchange"]) for p in trend) == [
            ("2026-W02", "LN"), ("2026-W02", "US"), ("2026-W03", "US"),
        ]
        total = sum(p["notional_usd"] or 0.0 for p in trend)
        assert total == pytest.approx(4 * 900.0 * 150.0)

    def test_day_granularity_keeps_raw_keys(self, tca_mgr_factory):
        """day 粒度（默认）走势键仍为原始 YYYYMMDD —— 逐字节等价护栏。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A", "order_as_of_date": "20251229"},
            {"OrderId": "B", "order_as_of_date": "20260105"},
        ])
        report = TcaReportAggregator(mgr).build_report("20251229", "20260105")

        assert [p["date"] for p in report["daily_series"]] == ["20251229", "20260105"]
        assert report["filters"]["granularity"] == "day"
        assert report["daily_series_meta"]["granularity"] == "day"

    def test_report_rejects_invalid_granularity(self, tca_mgr_factory):
        """build_report 对非法粒度显式报错，不静默按日。"""
        mgr = tca_mgr_factory([{"OrderId": "A"}])
        with pytest.raises(ValueError, match="不支持的粒度"):
            TcaReportAggregator(mgr).build_report(
                "20260803", "20260803", granularity="hour",
            )

    def test_coverage_supports_period_granularity(self, tca_mgr_factory):
        """覆盖率同样按粒度分组，并在 payload 回显粒度。"""
        mgr = tca_mgr_factory([
            {"OrderId": "A", "order_as_of_date": "20260106"},
            {"OrderId": "B", "order_as_of_date": "20260107"},
        ])
        data = MetricCoverageService(mgr).get_coverage(
            "20260101", "20260131", granularity="week",
        )

        assert data["granularity"] == "week"
        assert [row["date"] for row in data["rows"]] == ["2026-W02"]
        assert data["rows"][0]["total_routes"] == 2


class TestTraderExecSummary:
    """210 §3.6.2：报告内交易员执行摘要表（静态、按订单数 Top N）。"""

    @staticmethod
    def _row(order_id: str, trader: str, **overrides) -> dict[str, Any]:
        """一条「成本齐备 + 满成交」基线路由，可按需覆盖。"""
        row = {
            "OrderId": order_id, "TraderName": trader, "Amount": 1000.0,
            "RouteShares": 1000.0, "fill": 1000.0, "fill_count": 20,
            "p_avg": 150.0, "p_decision": 150.0,
            "arrival_cost_bps": -10.0, "opportunity_cost": 0.0,
            "wagner_is_bps": -5.0,
            # 参与率 1%（低于 volume_pct_adv20 的 5% 界），避免无关规则干扰异常计数
            "par_rate": 0.01,
        }
        row.update(overrides)
        return row

    def test_spec_binds_trader_summary_constants(self):
        """行数与完成率界在声明层与交易员域之间单向绑定。"""
        from CostView.src import trader_query

        assert (
            report_spec.REPORT_SPEC["trader_summary_limit"]
            == trader_query.TRADER_SUMMARY_LIMIT
        )
        assert (
            report_spec.REPORT_SPEC["trader_low_completion_threshold"]
            == trader_query.LOW_COMPLETION_THRESHOLD
        )
        footer = report_spec.footer_text()
        assert "交易员执行摘要按订单数取前 10 名" in footer
        assert "完成率界 80%" in footer
        assert "本报告不随附交易员 CSV" in footer

    def test_aggregates_per_trader(self, tca_mgr_factory):
        """订单数 / 低完成率 / 机会成本主导 / 加权 arrival 按交易员聚合。"""
        mgr = tca_mgr_factory([
            self._row("T1", "ALICE", arrival_cost_bps=-10.0),
            # completion 0.5 → 低完成率；opp_bps ≈ -6.67 比 arrival -2 更劣 → 主导
            self._row("T2", "ALICE", fill=500.0, arrival_cost_bps=-2.0,
                      opportunity_cost=-100.0),
            # overfill：命中阈值规则，进入异常订单列
            self._row("T3", "BOB", fill=1200.0, arrival_cost_bps=-3.0),
        ])
        # min_notional_usd=0：夹具无 fx_rate 列时 USD 门槛不可评估，与异常测试同口径
        summary = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_notional_usd=0.0,
        )["trader_summary"]
        alice, bob = summary["rows"]

        assert (alice["trader"], alice["orders"]) == ("ALICE", 2)
        assert alice["low_completion_orders"] == 1
        assert alice["completion_measured_orders"] == 2
        assert alice["opp_dominant_orders"] == 1
        assert alice["opp_measured_orders"] == 2
        # 加权 arrival = (-10×150k + -2×75k) / 225k
        assert alice["arrival_bps"] == pytest.approx(-7.3333, abs=1e-4)
        # T2 完成率 50% 命中 fill_pct critical（严重未完成豁免门槛）→ 异常订单 1
        assert alice["anomaly_orders"] == 1
        assert (bob["trader"], bob["orders"]) == ("BOB", 1)
        assert bob["overfill_orders"] == 1
        # T3 成交 120% 命中 overfill_pct → 异常订单 1
        assert bob["anomaly_orders"] == 1
        assert summary["order_total"] == 3
        assert summary["trader_count"] == 2
        assert summary["anomaly_order_total"] == 2

    def test_top_n_truncation_reports_remainder(self, tca_mgr_factory):
        """超过前 N 名时截断并披露未列出交易员数与订单数。"""
        mgr = tca_mgr_factory([
            self._row(f"R{index}", f"TRADER{index:02d}") for index in range(12)
        ])
        summary = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["trader_summary"]

        assert summary["shown"] == 10
        assert summary["trader_count"] == 12
        assert summary["remaining_traders"] == 2
        assert summary["remaining_orders"] == 2
        assert summary["order_total"] == 12

    def test_anomaly_counts_survive_row_truncation(self, tca_mgr_factory):
        """异常订单列取自未截断的全量集合，不受 anomaly_limit 影响。"""
        mgr = tca_mgr_factory([
            self._row("T3", "BOB", fill=1200.0, arrival_cost_bps=-3.0),
        ])
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", anomaly_limit=0, min_notional_usd=0.0,
        )

        assert report["anomaly"]["rows"] == []
        assert report["anomaly"]["count"] == 1
        assert report["trader_summary"]["anomaly_order_total"] == 1
        assert report["trader_summary"]["rows"][0]["anomaly_orders"] == 1

    def test_html_table_precedes_rankings(self, tca_mgr_factory):
        """HTML：摘要表在 KPI 区之后、执行方排行之前（§3.6.3 前移）。"""
        mgr = tca_mgr_factory([self._row("T1", "ALICE")])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-11-04 10:00:00")

        assert "<h2>交易员执行摘要</h2>" in html
        assert "完成率&lt;80%" in html
        assert "ALICE" in html
        assert html.index("<h2>交易员执行摘要</h2>") < html.index("<h2>执行方排行</h2>")
        assert html.index("<h2>执行方排行</h2>") < html.index("<h2>分布与走势</h2>")

    def test_empty_report_renders_no_table(self, tmp_path: Path):
        """表缺失时空摘要（0 行）且不渲染章节标题（不造假表）。"""
        empty_db = tmp_path / "fill_bdib_summary.db"
        sqlite3.connect(str(empty_db)).close()
        mgr = ConnectionManager(path_overrides={"fill_bdib": empty_db})

        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-11-04 10:00:00")

        assert report["trader_summary"]["rows"] == []
        assert report["trader_summary"]["trader_count"] == 0
        assert "<h2>交易员执行摘要</h2>" not in html


class TestCredibilityBanner:
    """210 §4.12：全局可信度横幅四类检查（始终渲染 / 未检查不伪装通过）。"""

    @staticmethod
    def _clean_row(order_id: str, **overrides) -> dict[str, Any]:
        """无缺陷基线行：数量一致、参与率正常、三项成本字段齐备。"""
        row = {
            "OrderId": order_id, "Amount": 1000.0,
            "arrival_cost_bps": -1.0, "opportunity_cost": 0.0,
            "wagner_is_bps": -2.0,
        }
        row.update(overrides)
        return row

    @staticmethod
    def _checks(report: dict[str, Any]) -> dict[str, dict[str, Any]]:
        """report → {检查 id: 检查项}。"""
        return {c["id"]: c for c in report["metric_coverage"]["credibility"]["checks"]}

    def test_declaration_binds_spec_and_measure(self):
        """检查项声明、容差、未检查状态在 SPEC 与实现之间单向绑定。"""
        declared = report_spec.REPORT_SPEC["credibility_checks"]
        assert tuple(d["id"] for d in declared) == tuple(
            c.id for c in rm.CREDIBILITY_CHECKS
        )
        assert (
            report_spec.REPORT_SPEC["amount_qty_tolerance"]
            == rm.ORDER_AMOUNT_QTY_TOLERANCE
        )
        assert (
            report_spec.REPORT_SPEC["credibility_fill_quality"]
            == "not-checked-report-layer"
        )
        assert report_spec.REPORT_SPEC["credibility_always_rendered"] is True

    def test_footer_discloses_banner_semantics(self):
        """脚注必须写明横幅类数、数量矛盾判定界与「未检查不记作通过」。"""
        footer = report_spec.footer_text()

        assert f"可信度横幅按 {len(rm.CREDIBILITY_CHECKS)} 类检查" in footer
        assert "0 触发不等于数据无缺陷" in footer
        assert "未检查项明示而不记作通过" in footer
        assert f"{rm.ORDER_AMOUNT_QTY_TOLERANCE * 100:.1f}%" in footer

    def test_zero_triggers_renders_four_checks(self, tca_mgr_factory):
        """全部通过时横幅仍渲染 4 类；第四类恒为未检查（不伪装通过）。"""
        mgr = tca_mgr_factory([self._clean_row("C1")])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")

        credibility = report["metric_coverage"]["credibility"]
        assert [c["id"] for c in credibility["checks"]] == [
            d.id for d in rm.CREDIBILITY_CHECKS
        ]
        assert credibility["checked_count"] == 3
        assert credibility["triggered_count"] == 0
        assert credibility["affected_kpi_count"] == 0
        fill_quality = self._checks(report)["fill_quality"]
        assert fill_quality["checked"] is False
        assert fill_quality["triggered"] is None      # 不用 0 冒充「无问题」
        assert "Trader Review" in fill_quality["note"]

    def test_html_always_renders_banner(self, tca_mgr_factory):
        """HTML：报告头之后渲染 4 类卡片，含「通过」与「未检查」两种状态。"""
        mgr = tca_mgr_factory([self._clean_row("C1")])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-11-04 10:00:00")

        for label in ("数量矛盾", "参与率异常", "成本字段缺失", "逐笔质量"):
            assert label in html
        assert "已检查 3/4 类 · 触发 0 类 · 影响 0 个 KPI" in html
        assert "通过" in html
        assert "未检查" in html
        assert html.index("数据可信度") < html.index("市场概览")

    def test_triggered_counts_and_kpi_union(self, tca_mgr_factory):
        """三类检查各自计数，影响 KPI 取触发项的并集（去重）。"""
        mgr = tca_mgr_factory([
            # overfill 且三项成本字段缺失
            {"OrderId": "Q1", "Amount": 1000.0, "fill": 1200.0},
            # 单路由参与率越界（成本齐备，避免重复计数）
            self._clean_row("Q2", par_rate=1.5),
        ])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        consistency = report["metric_coverage"]["consistency"]
        checks = self._checks(report)

        assert consistency["overfill_routes"] == 1
        assert consistency["order_par_single_suspect_orders"] == 1
        assert consistency["cost_missing_routes"] == 1
        assert checks["quantity"]["triggered"] == 1
        assert checks["participation"]["triggered"] == 1
        assert checks["cost_missing"]["triggered"] == 1
        # 并集：completion/opportunity_cost + par_rate/anomaly_orders
        #       + arrival_cost_bps/wagner_is_bps = 6
        assert report["metric_coverage"]["credibility"]["affected_kpi_count"] == 6

    def test_amount_qty_mismatch_uses_share_tolerance(self, tca_mgr_factory):
        """数量矛盾比的是股数：偏差 0.04% 不触发、50% 触发。"""
        mgr = tca_mgr_factory([
            {"OrderId": "M1", "Amount": 1000.4, "RouteShares": 1000.0},
            {"OrderId": "M2", "Amount": 500.0, "RouteShares": 1000.0},
        ])
        consistency = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803",
        )["metric_coverage"]["consistency"]

        assert consistency["amount_qty_orders"] == 2
        assert consistency["amount_qty_mismatch_orders"] == 1
        assert consistency["amount_qty_consistency_pct"] == 50.0
        # F1：探针不得再出现「股数 vs 成交额」的老口径字段
        assert "amount_consistency_pct" not in consistency

    def test_tca_gap_days_join_cost_missing_card(self, tca_mgr_factory):
        """TCA 整日缺失天数补进成本缺失卡片（与数据质量提示同源）。"""
        mgr = tca_mgr_factory([self._clean_row("C1")])
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(
            report, {"tca_gap_dates": ["20260804", "20260805"]},
            "2026-11-04 10:00:00",
        )

        assert "区间内 TCA 整日缺失 2 天" in html

    def test_empty_report_marks_all_unchecked(self, tmp_path: Path):
        """表缺失时 4 类全部「未检查」并说明原因（无数据 ≠ 检查通过）。"""
        empty_db = tmp_path / "fill_bdib.db"
        sqlite3.connect(str(empty_db)).close()
        mgr = ConnectionManager(path_overrides={
            "fill_bdib": empty_db,
            "processed_fills": tmp_path / "processed_fills.db",
            "raw_bdib": tmp_path / "raw_bdib.db",
        })
        report = TcaReportAggregator(mgr).build_report("20260803", "20260803")
        html = render_report_html(report, None, "2026-11-04 10:00:00")

        credibility = report["metric_coverage"]["credibility"]
        assert credibility["checked_count"] == 0
        assert credibility["triggered_count"] == 0
        assert all(c["checked"] is False for c in credibility["checks"])
        assert all(c["note"] for c in credibility["checks"])
        assert "已检查 0/4 类 · 触发 0 类 · 影响 0 个 KPI" in html


# ── 买卖方向拆分（Report 各面板共用方向桶）──────────────────────────────────


class TestSideBreakdown:
    """Side 归一（B/BUY、S/SELL、其余=OTHER）与各小节方向拆分字段。"""

    @staticmethod
    def _rows() -> list[dict[str, Any]]:
        pwp = {
            "pwp_5": -10.0, "pwp_10": -11.0, "pwp_15": -12.0,
            "pwp_20": -13.0, "pwp_25": -14.0,
        }
        base = {
            "Exchange": "US", "Currency": "USD", "Broker": "BR", "algo": "VWAP",
            "RouteShares": 100.0,
        }
        return [
            {**base, **pwp, "OrderId": "B1", "Side": "B", "fill": 100.0,
             "p_avg": 10.0, "RouteShares": 100.0, "pnl_vwap": -2.0, "par_rate": 0.1,
             "arrival_cost_bps": -4.0, "wagner_is_bps": -2.0, "RPM": 1.0,
             "temp_impact_5min_bps": 1.0, "perm_impact_bps": 2.0},
            {**base, **pwp, "OrderId": "B2", "Side": "BUY", "fill": 200.0,
             "p_avg": 10.0, "RouteShares": 200.0, "pnl_vwap": 0.0, "par_rate": 0.2,
             "arrival_cost_bps": 0.0, "wagner_is_bps": 0.0, "RPM": 2.0,
             "temp_impact_5min_bps": 3.0, "perm_impact_bps": 4.0,
             "pwp_5": -12.0},
            {**base, **pwp, "OrderId": "S1", "Side": "S", "fill": 300.0,
             "p_avg": 10.0, "RouteShares": 300.0, "pnl_vwap": 4.0, "par_rate": 0.3,
             "arrival_cost_bps": 2.0, "wagner_is_bps": 1.0, "RPM": 0.5,
             "temp_impact_5min_bps": 5.0, "perm_impact_bps": 6.0,
             "pwp_5": -14.0},
            {**base, **pwp, "OrderId": "S2", "Side": "SELL", "fill": 100.0,
             "p_avg": 10.0, "RouteShares": 100.0, "pnl_vwap": 2.0, "par_rate": 0.4,
             "arrival_cost_bps": 1.0, "wagner_is_bps": 0.5, "RPM": 0.5,
             "temp_impact_5min_bps": 7.0, "perm_impact_bps": 8.0,
             "pwp_5": -13.0},
            {**base, **pwp, "OrderId": "X1", "Side": None, "fill": 100.0,
             "p_avg": 10.0, "RouteShares": 100.0, "pnl_vwap": 6.0, "par_rate": 0.5,
             "arrival_cost_bps": 3.0, "wagner_is_bps": 1.5, "RPM": 0.2,
             "temp_impact_5min_bps": 9.0, "perm_impact_bps": 10.0},
        ]

    def test_side_summary_aliases_and_weights(self, tca_mgr_factory):
        mgr = tca_mgr_factory(self._rows(), with_fx=True)
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )
        summary = report["side_summary"]

        # B 与 BUY 同桶；S 与 SELL 同桶；NULL 入其他
        assert summary["buy"]["route_count"] == 2
        assert summary["sell"]["route_count"] == 2
        assert summary["other"]["route_count"] == 1
        assert summary["total"]["route_count"] == 5
        assert summary["buy"]["notional"] == pytest.approx(3000.0)
        assert summary["sell"]["notional"] == pytest.approx(4000.0)
        assert summary["other"]["notional"] == pytest.approx(1000.0)
        assert summary["total"]["notional_usd"] == pytest.approx(8000.0)
        assert summary["buy"]["weighted_pnl_vwap"] == pytest.approx(-2.0 / 3.0)
        assert summary["sell"]["weighted_pnl_vwap"] == pytest.approx(3.5)
        assert summary["buy"]["avg_par_rate"] == pytest.approx(0.5 / 3.0)
        assert summary["sell"]["avg_par_rate"] == pytest.approx(0.325)
        assert summary["buy"]["avg_fill"] == pytest.approx(1.0)
        assert summary["total"]["avg_fill"] == pytest.approx(1.0)
        # 异常数按方向归桶，三桶之和等于全量异常路由数
        assert summary["total"]["anomaly_count"] == report["anomaly"]["count"]
        assert (
            summary["buy"]["anomaly_count"]
            + summary["sell"]["anomaly_count"]
            + summary["other"]["anomaly_count"]
        ) == report["anomaly"]["count"]

    def test_side_fields_flow_to_each_section(self, tca_mgr_factory):
        mgr = tca_mgr_factory(self._rows(), with_fx=True)
        report = TcaReportAggregator(mgr).build_report(
            "20260803", "20260803", min_fill_count=0, min_notional_usd=0.0,
        )

        market = report["market_notional_ranking"][0]
        assert market["buy_notional_usd"] == pytest.approx(3000.0)
        assert market["sell_notional_usd"] == pytest.approx(4000.0)
        assert market["other_notional_usd"] == pytest.approx(1000.0)

        trend = report["market_notional_trend"][0]
        assert trend["buy_notional_usd"] == pytest.approx(3000.0)
        assert trend["sell_notional_usd"] == pytest.approx(4000.0)
        assert trend["other_notional_usd"] == pytest.approx(1000.0)

        day = report["daily_series"][0]
        assert day["weighted_pnl_vwap_buy"] == pytest.approx(-2.0 / 3.0)
        assert day["weighted_pnl_vwap_sell"] == pytest.approx(3.5)
        assert day["avg_par_rate_buy"] == pytest.approx(0.5 / 3.0)
        assert day["avg_par_rate_sell"] == pytest.approx(0.325)

        # 排行按方向拆分加权 pnl_vwap（组内加权，不平均两侧均值）
        broker = report["rankings"]["by_broker"][0]
        assert broker["weighted_pnl_vwap_buy"] == pytest.approx(-2.0 / 3.0)
        assert broker["weighted_pnl_vwap_sell"] == pytest.approx(3.5)

        buckets = report["pnl_vwap_histogram"]["buckets"]
        assert sum(b["buy_count"] for b in buckets) == 2
        assert sum(b["sell_count"] for b in buckets) == 2
        assert sum(b["other_count"] for b in buckets) == 1

        pwp = {p["rate"]: p for p in report["pwp_curve"]}
        assert pwp[5]["avg_pwp_buy"] == pytest.approx(
            (-10.0 * 1000.0 - 12.0 * 2000.0) / 3000.0,
        )
        assert pwp[5]["avg_pwp_sell"] == pytest.approx(
            (-14.0 * 3000.0 - 13.0 * 1000.0) / 4000.0,
        )

        impact = report["impact_breakdown"]
        assert impact["temp_impact_5min_bps"] == pytest.approx(4.75)
        assert impact["sides"]["buy"]["temp_impact_5min_bps"] == pytest.approx(7.0 / 3.0)
        assert impact["sides"]["sell"]["temp_impact_5min_bps"] == pytest.approx(5.5)
        assert impact["sides"]["buy"]["perm_impact_bps"] == pytest.approx(10.0 / 3.0)
