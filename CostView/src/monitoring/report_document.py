"""TCA 报告文档模型 — 前后端共用的唯一内容装配层。

职责：
1. 声明报告小节清单 ``REPORT_SECTIONS``（顺序 / id / 标题 / 渲染类型）；
2. 提供报告展示格式化的唯一实现（HTML 与前端以同一份 golden fixture 校验）；
3. 把聚合结果 + BDIB 健康扫描结果装配为 ``ReportDocument``：包含小节存在性、
   共享展示块（可信度 / 数据质量 / 买卖拆分 / 交易员摘要 / 排行门槛 / 异常提示 /
   评估摘要）与报告头/页脚元信息。

渲染层（tca_report_html 与前端 ReportView）只消费本文档模型做展示，不再各自
推导「显示哪些小节 / 提示怎么写 / 数值怎么格式化」。原始报告字段仍保留在
``report-summary`` 响应中供图表/交互组件使用。
"""

from __future__ import annotations

import math
from typing import Any, Optional

from data_access.config import Config

from .report_spec import REPORT_SPEC, SPEC_VERSION, footer_text

#: 统一空值占位符（前后端共用，禁止再出现单独的 "-"）
NULL_TEXT = "—"

#: 评估章节告警上限（归档物篇幅受控）
MAX_EVALUATION_ALERTS = 6

#: 报告小节清单（顺序即前后端统一渲染顺序）
REPORT_SECTIONS: tuple[dict[str, str], ...] = (
    {"id": "header", "title": "报告头", "kind": "header"},
    {"id": "credibility", "title": "数据可信度", "kind": "credibility"},
    {"id": "market_overview", "title": "市场概览", "kind": "market_overview"},
    {"id": "kpi", "title": "KPI 卡片", "kind": "kpi"},
    {"id": "data_quality", "title": "数据质量提示", "kind": "warnings"},
    {"id": "side_summary", "title": "买卖拆分", "kind": "side_summary"},
    {"id": "trader_summary", "title": "交易员执行摘要", "kind": "trader_summary"},
    {"id": "rankings", "title": "执行方排行", "kind": "rankings"},
    {"id": "market_charts", "title": "分市场成交金额", "kind": "charts"},
    {"id": "charts", "title": "分布与走势", "kind": "charts"},
    {"id": "impact", "title": "市场冲击分解", "kind": "impact"},
    {"id": "anomaly", "title": "异常路由明细", "kind": "anomaly"},
    {"id": "evaluation", "title": "算法执行质量综合评估", "kind": "evaluation"},
    {"id": "coverage", "title": "指标覆盖率", "kind": "coverage"},
    {"id": "health_appendix", "title": "BDIB 缺口附录", "kind": "health_appendix"},
    {"id": "footer", "title": "页脚", "kind": "footer"},
)

SECTION_IDS: tuple[str, ...] = tuple(s["id"] for s in REPORT_SECTIONS)


# ═══════════════════════════════════════════════════════════════════════════
# 共享展示格式化（与前端 report-format.ts 由同一份 golden fixture 约束）
# ═══════════════════════════════════════════════════════════════════════════


def _finite(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def fmt_num(value: Any, digits: int = 2) -> str:
    """数值展示：固定 ``digits`` 位小数（千分位）；空值 → —（与前端 reportNum 同规则）。"""
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"{number:,.{digits}f}"


def fmt_int(value: Any) -> str:
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"{int(math.floor(number + 0.5)):,}"


def fmt_pct(value: Any) -> str:
    """0-1 小数 → 百分数（2 位小数，不封顶）；空值 → —。"""
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"{number * 100.0:.2f}%"


def fmt_pct_raw(value: Any, digits: int = 2) -> str:
    """已是 0-100 的百分数 → ``xx.xx%``；空值 → —。"""
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"{number:.{digits}f}%"


def fmt_pct_rounded(value: Any) -> str:
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"{int(math.floor(number + 0.5))}%"


def fmt_weight_coverage(entry: Optional[dict[str, Any]]) -> str:
    """加权指标的样本量与权重覆盖披露（与前端 formatWeightCoverage 同文案）。"""
    if not entry:
        return ""
    parts: list[str] = []
    if entry.get("n_total"):
        parts.append(
            f"样本 {fmt_int(entry.get('n_used'))}/{fmt_int(entry.get('n_total'))}"
            f"（{fmt_pct_rounded(entry.get('sample_pct'))}）"
        )
    if entry.get("weight_pct") is not None:
        parts.append(f"权重覆盖 {fmt_pct_rounded(entry.get('weight_pct'))}")
    if entry.get("insufficient"):
        parts.append("样本/权重覆盖不足，结论仅供参考")
    return " · ".join(parts)


def fmt_weight_note(entry: Optional[dict[str, Any]]) -> str:
    text = fmt_weight_coverage(entry)
    return f" · {text}" if text else ""


def fmt_big(value: Any) -> str:
    """大数值缩写（K/M/B），无币种前缀；空值 → —。"""
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    abs_v = abs(number)
    if abs_v >= 1e9:
        return f"{number / 1e9:.2f}B"
    if abs_v >= 1e6:
        return f"{number / 1e6:.2f}M"
    if abs_v >= 1e3:
        return f"{number / 1e3:.1f}K"
    return f"{number:.0f}"


def fmt_usd(value: Any) -> str:
    """美元金额：``$1.23M``（与前端 formatMoney 一致）；空值 → —。"""
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"${fmt_big(number)}"


def fmt_local_money(value: Any, currency: Optional[str]) -> str:
    """本币金额：``HKD 9.36M``（不叠加 ``$``）；空值 → —。"""
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    ccy = (currency or "").upper()
    prefix = f"{ccy} " if ccy else ""
    return f"{prefix}{fmt_big(number)}"


def fmt_trade_date(value: Any) -> str:
    """``YYYYMMDD`` / ISO 时间戳 → ``YYYY-MM-DD``，其余原样返回。"""
    if not value:
        return NULL_TEXT
    text = str(value)
    if len(text) == 8 and text.isdigit():
        return f"{text[:4]}-{text[4:6]}-{text[6:8]}"
    if len(text) >= 10 and text[4] == "-" and text[7] == "-":
        return text[:10]
    return text


def fmt_duration(seconds: Any) -> str:
    number = _finite(seconds)
    if number is None:
        return NULL_TEXT
    if number >= 3600:
        return f"{number / 3600:.1f}h"
    if number >= 60:
        return f"{number / 60:.1f}m"
    return f"{number:.0f}s"


def fmt_hit_value(value: Any, unit: Optional[str]) -> str:
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    suffix = " bps" if unit == "bps" else "%"
    return f"{number:.1f}{suffix}"


def fmt_hit(hit: dict[str, Any]) -> str:
    """异常命中规则展示：标签 + 数值 + 单位（单份单位，不重复）。"""
    return f"{hit.get('label', '')} {fmt_hit_value(hit.get('value'), hit.get('unit'))}"


def fmt_signed(value: Any, digits: int = 2) -> str:
    number = _finite(value)
    if number is None:
        return NULL_TEXT
    return f"{number:+,.{digits}f}"


# ═══════════════════════════════════════════════════════════════════════════
# 共享展示块
# ═══════════════════════════════════════════════════════════════════════════


def _credibility_card(check: dict[str, Any], gap_days: int) -> dict[str, str]:
    label = str(check.get("label") or "")
    if not check.get("checked"):
        tone, value = "unchecked", "未检查"
    elif int(check.get("triggered") or 0) > 0:
        tone = "hit"
        value = f"{int(check.get('triggered') or 0):,} {check.get('unit_label') or ''}".strip()
    else:
        tone, value = "ok", "通过"
    detail = str(check.get("detail") or check.get("note") or "")
    if check.get("id") == "cost_missing" and check.get("checked") and gap_days:
        detail = f"{detail}；区间内 TCA 整日缺失 {gap_days} 天（见数据质量提示）"
    return {"id": str(check.get("id") or ""), "label": label, "value": value, "detail": detail, "tone": tone}


def build_credibility_block(report: dict[str, Any], health: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    credibility = (report.get("metric_coverage") or {}).get("credibility")
    if not credibility:
        return None
    checks = credibility.get("checks") or []
    gap_days = len((health or {}).get("tca_gap_dates") or [])
    headline = (
        f"已检查 {credibility.get('checked_count') or 0}/{len(checks)} 类 · 触发 "
        f"{credibility.get('triggered_count') or 0} 类 · 影响 "
        f"{credibility.get('affected_kpi_count') or 0} 个 KPI"
    )
    return {
        "headline": headline,
        "spec_version": SPEC_VERSION,
        "cards": [_credibility_card(c, gap_days) for c in checks],
        "caption": "0 触发不等于数据无缺陷；未检查项不记作通过（见卡片说明）。",
    }


def build_data_quality_warnings(
    report: dict[str, Any], health: Optional[dict[str, Any]],
) -> list[str]:
    """数据质量提示（overfill / 参与率越界 / TCA 整日缺失），前后端共用。"""
    warnings: list[str] = []
    consistency = (report.get("metric_coverage") or {}).get("consistency") or {}
    overfill = consistency.get("overfill_routes") or 0
    suspect = consistency.get("order_par_suspect_orders") or 0
    if overfill or suspect:
        single = consistency.get("order_par_single_suspect_orders") or 0
        multi = consistency.get("order_par_multi_suspect_orders") or 0
        extreme = consistency.get("order_par_extreme_orders") or 0
        extreme_note = (
            f"（其中 >{REPORT_SPEC['order_par_critical_rate'] * 100:.0f}% 的 {extreme} 个"
            "疑重复记账 / 分母失真）" if extreme else ""
        )
        warnings.append(
            f"成交超过委托（fill > RouteShares）的路由 {overfill} 条"
            f"（完成率一致性 {fmt_pct_raw(consistency.get('completion_consistency_pct'))}）；"
            f"参与率 >100% 的订单：单路由 {single} 个 + 多路由（组内最大路由参与率）"
            f"{multi} 个 = {suspect} 个{extreme_note}"
            f"（一致性 {fmt_pct_raw(consistency.get('order_par_consistency_pct'))}）。"
            "多路由订单参与率不可加总（各路由共享同一市场成交量分母），明细列按组内"
            "最大路由参与率展示。上述为数据矛盾信号，建议核对上游成交/委托数据。"
        )
    tca_gap = sorted((health or {}).get("tca_gap_dates") or [])
    if tca_gap:
        sample = ", ".join(tca_gap[:10]) + ("…" if len(tca_gap) > 10 else "")
        warnings.append(
            f"区间内 {len(tca_gap)} 个交易日有成交记录但无 TCA 汇总"
            f"（管道 S5.5 未产出）：{sample} —— 走势/覆盖率在这些日期的缺失属"
            "管道缺口，并非非交易日，请先回补 TCA 汇总再解读趋势。"
        )
    return warnings


def _ordered_markets(report: dict[str, Any]) -> list[dict[str, Any]]:
    markets = list(
        report.get("market_notional_ranking")
        or report.get("markets")
        or []
    )
    order = Config.MARKET_ORDER
    known = [m for m in markets if m.get("exchange") in order]
    unknown = [m for m in markets if m.get("exchange") not in order]
    known.sort(key=lambda m: list(order.keys()).index(m["exchange"]))
    unknown.sort(key=lambda m: str(m.get("exchange") or ""))
    return known + unknown


def _ratio_text(part: Any, total: Any) -> str:
    denominator = int(total or 0)
    if denominator <= 0:
        return NULL_TEXT
    numerator = int(part or 0)
    return f"{numerator:,}（{numerator / denominator * 100:.1f}%）"


def _quality_flags(row: dict[str, Any]) -> str:
    items = (
        ("overfill", row.get("overfill_orders")),
        ("成本缺失", row.get("cost_missing_orders")),
        ("股数矛盾", row.get("amount_mismatch_orders")),
        ("单笔成交", row.get("single_fill_orders")),
    )
    parts = [f"{label} {int(value):,}" for label, value in items if value]
    return " · ".join(parts) if parts else NULL_TEXT


def build_trader_summary_block(report: dict[str, Any]) -> Optional[dict[str, Any]]:
    summary = report.get("trader_summary") or {}
    raw_rows = summary.get("rows") or []
    if not raw_rows:
        return None
    threshold = (summary.get("low_completion_threshold") or 0.8) * 100
    rows: list[dict[str, str]] = []
    for row in raw_rows:
        arrival = _finite(row.get("arrival_bps"))
        rows.append({
            "trader": str(row.get("trader") or ""),
            "orders": fmt_int(row.get("orders")),
            "low_completion": _ratio_text(row.get("low_completion_orders"), row.get("completion_measured_orders")),
            "opp_dominant": _ratio_text(row.get("opp_dominant_orders"), row.get("opp_measured_orders")),
            "arrival": NULL_TEXT if arrival is None else f"{arrival:+.2f} bps",
            "anomaly_orders": fmt_int(row.get("anomaly_orders")),
            "quality_flags": _quality_flags(row),
        })
    return {
        "title": "交易员执行摘要",
        "meta": [
            f"按订单数取前 {summary.get('limit') or len(rows)} 名",
            "交易员归属：成交股数最大路由（dominant route）",
        ],
        "headers": [
            "Trader", "订单数", f"完成率<{threshold:.0f}%", "机会成本主导",
            "加权 arrival", "异常订单", "数据质量标记",
        ],
        "rows": rows,
        "notes": build_trader_summary_notes(summary),
    }


def build_trader_summary_notes(summary: dict[str, Any]) -> list[str]:
    notes = ["加权 arrival 为成交额加权（权重 fill × p_avg）；成本符号遵循上游原值"]
    notes.append(
        "异常订单 = 命中阈值规则或 overfill / cost_missing 的订单（按路由归属交易员，"
        "跨交易员订单会分别计入）"
    )
    anomaly_total = int(summary.get("anomaly_order_total") or 0)
    if anomaly_total > 0:
        notes.append(f"区间内异常订单合计 {anomaly_total:,} 单（按订单去重）")
    remaining_traders = int(summary.get("remaining_traders") or 0)
    if remaining_traders > 0:
        notes.append(
            f"另有 {remaining_traders} 名交易员、"
            f"{int(summary.get('remaining_orders') or 0):,} 单未列出"
        )
    notes.append("订单级复盘与逐笔明细见 CostView → Trader Review（本报告不随附交易员 CSV）")
    return notes


def build_ranking_gate_note(rankings: dict[str, Any]) -> str:
    meta = rankings.get("meta") or {}
    if not meta:
        return ""
    share = float(meta.get("min_notional_share") or 0.0) * 100.0
    return (
        f"排行门槛：组样本 n_used ≥ {int(meta.get('min_sample') or 0)}"
        f" 且组成交额占比 ≥ {share:.1f}%（门槛对象为聚合组）；"
        f"被排除组：Broker {int(meta.get('excluded_by_broker') or 0)} 个、"
        f"Algo {int(meta.get('excluded_by_algo') or 0)} 个。"
    )


def build_side_summary_rows(report: dict[str, Any]) -> list[dict[str, Any]]:
    summary = report.get("side_summary")
    if not summary:
        return []
    rows: list[dict[str, Any]] = []
    for key, label in (("buy", "买入"), ("sell", "卖出"), ("other", "其他（含缺失）"), ("total", "合计")):
        block = summary.get(key) or {}
        if key == "other" and not block.get("route_count"):
            continue
        rows.append({
            "key": key,
            "label": label,
            "cells": {
                "route_count": fmt_int(block.get("route_count")),
                "order_count": fmt_int(block.get("order_count")),
                "notional_usd": fmt_usd(block.get("notional_usd")),
                "weighted_pnl_vwap": fmt_num(block.get("weighted_pnl_vwap")),
                "avg_par_rate": fmt_num(block.get("avg_par_rate")),
                "arrival_cost_bps": fmt_num(block.get("arrival_cost_bps")),
                "wagner_is_bps": fmt_num(block.get("wagner_is_bps")),
                "avg_fill": fmt_pct(block.get("avg_fill")),
                "anomaly_count": fmt_int(block.get("anomaly_count")),
            },
        })
    return rows


def build_anomaly_notes(
    anomaly: dict[str, Any],
    *,
    rendered: Optional[int] = None,
    truncated: Optional[int] = None,
) -> list[dict[str, str]]:
    notes: list[dict[str, str]] = []
    rows = anomaly.get("rows") or []
    count = int(anomaly.get("count", len(rows)) or 0)
    limit = int(REPORT_SPEC["anomaly_row_limit"])
    if rendered is None:
        rendered = len(rows[:limit])
    if truncated is None:
        truncated = max(0, count - rendered)
    if truncated > 0:
        notes.append({
            "kind": "warn",
            "text": (
                f"已按严重度降序（critical 优先）展示最严重的前 {rendered} 条异常路由；"
                f"其余 {truncated} 条未展开，已计入「Route 总数」卡中的异常路由计数，"
                "可缩小时间范围或收紧阈值查看，或下载全量明细 CSV。"
            ),
        })
    throttle = anomaly.get("throttle") or {}
    bits: list[str] = []
    if throttle.get("threshold_hits"):
        bits.append(f"阈值命中 {int(throttle['threshold_hits']):,} 条")
    if throttle.get("excluded_by_fill_count"):
        bits.append(f"笔数下限剔除 {int(throttle['excluded_by_fill_count']):,} 条")
    if throttle.get("excluded_by_notional"):
        bits.append(f"金额下限剔除 {int(throttle['excluded_by_notional']):,} 条")
    if throttle.get("floor_exempted"):
        bits.append(f"严重未完成豁免 {int(throttle['floor_exempted']):,} 条")
    if bits:
        notes.append({"kind": "meta", "text": f"异常节流：{'；'.join(bits)}。"})
    if throttle.get("fill_count_column_missing"):
        notes.append({"kind": "meta", "text": "fill_count 列缺失，笔数下限不生效（fail-open）。"})
    return notes


def _evaluation_dimensions(evaluation: dict[str, Any]) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []
    for block in (evaluation.get("sections") or {}).get("dimensions") or []:
        highlights = block.get("highlights") or {}
        best = highlights.get("best") or {}
        worst = highlights.get("worst") or {}
        confidence = sorted({
            row.get("vs_others", {}).get("confidence")
            for row in (block.get("rows") or [])
            if row.get("vs_others", {}).get("confidence")
        })
        rows.append({
            "dimension": str(block.get("dimension") or ""),
            "group_count": str(block.get("group_count") or 0),
            "best": f"{best.get('label', NULL_TEXT)} ({fmt_signed(best.get('difference'))})",
            "worst": f"{worst.get('label', NULL_TEXT)} ({fmt_signed(worst.get('difference'))})",
            "confidence": "/".join(confidence) or NULL_TEXT,
            "mde": fmt_signed(highlights.get("minimum_detectable_effect")),
        })
    return rows


def _evaluation_alerts(evaluation: dict[str, Any]) -> list[str]:
    alerts: list[str] = []
    for block in (evaluation.get("sections") or {}).get("dimensions") or []:
        highlights = block.get("highlights") or {}
        alerts.extend(f"{block.get('dimension')}：{item}" for item in (highlights.get("alerts") or []))
    return alerts[:MAX_EVALUATION_ALERTS]


def _evaluation_pairing(pairing: dict[str, Any]) -> Optional[dict[str, Any]]:
    coverage = pairing.get("coverage") or {}
    if not coverage:
        return None
    tests = [
        {
            "pair": f"{t.get('broker_a', '')} vs {t.get('broker_b', '')}",
            "pairs": str(t.get("pairs", 0)),
            "median": fmt_num(t.get("median_diff_bps"), 2),
            "p": fmt_num((t.get("wilcoxon") or {}).get("p_value"), 4),
        }
        for t in (pairing.get("broker_pair_tests") or [])[:5]
    ]
    return {
        "coverage_line": (
            f"可配对订单 {coverage.get('candidate_orders', 0)}/{coverage.get('total_orders', 0)}"
            f"（{fmt_num(coverage.get('candidate_pct'), 2)}%）；"
            f"配对组 {coverage.get('groups', 0)}；组内路由 {coverage.get('grouped_routes', 0)}；"
            f"券商 {coverage.get('brokers', 0)}。"
        ),
        "tests": tests,
        "empty_text": "配对组不足，未形成券商对检验。",
    }


def _evaluation_ranking(ranking: dict[str, Any]) -> Optional[dict[str, Any]]:
    units = sorted(
        (ranking.get("units") or []),
        key=lambda u: u.get("posterior_mean") if u.get("posterior_mean") is not None else 0,
    )[:5]
    if not (ranking.get("available") and units):
        return None
    indist = ranking.get("indistinguishable") or []
    return {
        "title": "券商排名 v2（后验均值 + 区间）",
        "rows": [
            {
                "broker": str(u.get("broker", "")),
                "n": str(u.get("n", 0)),
                "mean": fmt_num(u.get("posterior_mean"), 2),
                "ci": f"[{fmt_num(u.get('posterior_ci_low'), 2)}, {fmt_num(u.get('posterior_ci_high'), 2)}]",
                "p_top_k": f"{fmt_num((u.get('p_top_k') or 0) * 100, 1)}%",
            }
            for u in units
        ],
        "indistinguishable": (
            f"不可区分集合 {len(indist)} 家：{' / '.join(indist[:12])}"
            + (" …" if len(indist) > 12 else "")
        ) if indist else None,
    }


def _component_value(snapshot: dict[str, Any], name: str) -> Any:
    for component in snapshot.get("components") or []:
        if component.get("name") == name:
            return component.get("value")
    return None


def _evaluation_broker_scores(scores: dict[str, Any]) -> Optional[dict[str, Any]]:
    snapshots = sorted(
        (scores.get("snapshots") or []),
        key=lambda s: _component_value(s, "cost") if _component_value(s, "cost") is not None else 0,
    )[:5]
    if not (scores.get("available") and snapshots):
        return None
    return {
        "title": "券商分项得分（只出分项，不合成）",
        "rows": [
            {
                "broker": str(s.get("broker", "")),
                "cost": fmt_num(_component_value(s, "cost"), 2),
                "tail_risk": fmt_num(_component_value(s, "tail_risk"), 2),
                "completion": fmt_num(_component_value(s, "completion"), 2),
                "opportunity_cost": fmt_num(_component_value(s, "opportunity_cost"), 2),
                "operational": fmt_num(_component_value(s, "operational"), 2),
            }
            for s in snapshots
        ],
        "note": "信息泄露分项当前不可得（S10 未进 CostView 作用域），以 — 披露。",
    }


def build_evaluation_summary(evaluation: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not evaluation:
        return None
    dimensions = _evaluation_dimensions(evaluation)
    if not dimensions:
        return None
    sections = evaluation.get("sections") or {}
    return {
        "primary_benchmark": str(evaluation.get("primary_benchmark") or ""),
        "intro": (
            "组间比较在控制维度（Exchange / 时段 / 流动性 / 波动率）的共同层内进行"
            "并按层样本量加权合并，层覆盖率与置信度随行披露 —— 构成差异为披露项，"
            "不阻断结论。完整分组与检验明细见前端 Evaluation 视图。"
        ),
        "dimensions": dimensions,
        "alerts": _evaluation_alerts(evaluation),
        "pairing": _evaluation_pairing(sections.get("pairing") or {}),
        "ranking": _evaluation_ranking(sections.get("ranking") or {}),
        "broker_scores": _evaluation_broker_scores(sections.get("broker_scores") or {}),
    }


# ═══════════════════════════════════════════════════════════════════════════
# 报告文档装配
# ═══════════════════════════════════════════════════════════════════════════


def _meta(report: dict[str, Any], health: Optional[dict[str, Any]], generated_at: str) -> dict[str, Any]:
    filters = report.get("filters") or {}
    scope = filters.get("scope") or {}
    conditions: list[str] = [
        f"日期 {fmt_trade_date(filters.get('start_date'))} ~ {fmt_trade_date(filters.get('end_date'))}"
    ]
    if scope.get("label"):
        conditions.append(f"统计范围 {scope['label']}（全报告统一口径）")
    if filters.get("preset"):
        conditions.append(f"口径 last={filters['preset']}")
    if filters.get("as_of_date"):
        conditions.append(f"数据截至 {fmt_trade_date(filters['as_of_date'])}")
    for key, label in (("broker", "Broker"), ("algo", "Algo"), ("symbol", "Symbol"), ("exchange", "市场")):
        if filters.get(key):
            conditions.append(f"{label}={filters[key]}")
    if filters.get("granularity"):
        conditions.append(f"聚合粒度={filters['granularity']}")
    metrics = filters.get("metrics") or []
    conditions.append(f"覆盖率指标 {len(metrics)} 项")
    outside = scope.get("out_of_scope") or []
    scope_warning = ""
    if outside:
        scope_warning = (
            "所选市场 " + ", ".join(outside) + " 不在 BDIB 白名单内 —— 这些市场不拉取 BDIB 行情，"
            "其 BDIB 依赖指标必然为 NULL，覆盖率与走势请对照下方覆盖率表解读。"
        )
    gap_dates = sorted({
        d.get("date") for d in (health or {}).get("dates") or [] if d.get("status") != "ok"
    })
    tca_gap_dates = sorted((health or {}).get("tca_gap_dates") or [])
    return {
        "spec_version": SPEC_VERSION,
        "generated_at": generated_at,
        "filters": filters,
        "conditions": conditions,
        "scope_warning": scope_warning,
        "data_source_warning": str(report.get("data_source_warning") or ""),
        "footnote": footer_text(),
        "gap_dates": gap_dates,
        "tca_gap_dates": tca_gap_dates,
    }


def _section(
    section_id: str, *, present: bool, data: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    decl = next(s for s in REPORT_SECTIONS if s["id"] == section_id)
    return {
        "id": decl["id"], "title": decl["title"], "kind": decl["kind"],
        "present": bool(present), "data": data or {},
    }


def build_report_document(
    report: dict[str, Any],
    health: Optional[dict[str, Any]] = None,
    generated_at: str = "",
) -> dict[str, Any]:
    """装配前后端共用的报告文档（纯函数，不读库）。"""
    report = report or {}
    meta = _meta(report, health, generated_at)
    credibility = build_credibility_block(report, health)
    warnings = build_data_quality_warnings(report, health)
    markets = _ordered_markets(report)
    side_rows = build_side_summary_rows(report)
    trader = build_trader_summary_block(report)
    rankings = report.get("rankings") or {}
    anomaly = report.get("anomaly")
    evaluation = build_evaluation_summary(report.get("evaluation"))
    coverage = report.get("metric_coverage") or {}
    coverage_rows = coverage.get("rows") or []
    health_present = bool(
        health and (health.get("status") == "skipped" or health.get("dates"))
    )
    sections = [
        _section("header", present=True, data=meta),
        _section("credibility", present=bool(credibility), data=credibility or {}),
        _section("market_overview", present=bool(markets), data={"rows": markets}),
        _section("kpi", present=True, data={}),
        _section("data_quality", present=bool(warnings), data={"warnings": warnings}),
        _section("side_summary", present=bool(side_rows), data={"rows": side_rows}),
        _section("trader_summary", present=bool(trader), data=trader or {}),
        _section("rankings", present=True, data={"gate_note": build_ranking_gate_note(rankings)}),
        _section("market_charts", present=True, data={}),
        _section("charts", present=True, data={}),
        _section("impact", present=bool(report.get("impact_breakdown")), data={}),
        _section(
            "anomaly", present=anomaly is not None,
            data={"notes": build_anomaly_notes(anomaly) if anomaly else [], "export_ref": (anomaly or {}).get("export_ref")},
        ),
        _section("evaluation", present=bool(evaluation), data=evaluation or {}),
        _section(
            "coverage", present=bool(coverage_rows),
            data={"gap_dates": meta["gap_dates"], "tca_gap_dates": meta["tca_gap_dates"]},
        ),
        _section("health_appendix", present=health_present, data={}),
        _section("footer", present=True, data={"text": meta["footnote"]}),
    ]
    return {
        "spec_version": SPEC_VERSION,
        "generated_at": generated_at,
        "meta": meta,
        "sections": sections,
    }


def section(document: dict[str, Any], section_id: str) -> Optional[dict[str, Any]]:
    """按 id 取小节（供渲染层与测试使用）。"""
    for item in document.get("sections") or []:
        if item.get("id") == section_id:
            return item
    return None
