"""异常路由判定查询与阈值参数化。

供 HTML 报告 S6 异常路由明细表使用，判定口径与前端
``CostView/module/lib/thresholds.ts`` 完全对齐：
- 规则键 → 指标字段映射（getMetricValue 同款）
- mode：absolute-above / above / above-strict / below（evaluateThreshold 同款；
  above-strict 为严格大于，边界值不算越界，供「数据矛盾」探针使用）
- 默认阈值 = 前端 DEFAULT_RULES 同值（两处常量，注释互引）

作用域 / 维度过滤（多值 IN）/ 订单级聚合 / 金额换算统一引用 ``report_measure``
（口径唯一实现源），避免异常清单与聚合器、覆盖率在小节间口径分叉。

查询全部参数化（? 占位符），指标名仅来自内部白名单常量，无注入风险。
"""

from __future__ import annotations

import csv
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, NamedTuple, Optional

from data_access.config import Config
from data_access.storage.connection import AccessTier, ConnectionManager

from . import report_measure as rm
from ._common import has_column as _has_column
from ._common import to_float as _to_float
from ._common import to_int as _to_int

logger = logging.getLogger(__name__)

# ── 阈值规则定义（与前端 thresholds.ts 同步）────────────────────────────────

#: 规则键 → (tca_route_summary 字段, 缩放系数)。缩放系数用于把存储值换算成阈值口径：
#: completion_rate / par_rate 存储为 0-1 小数，阈值按百分比 0-100 → ×100；
#: pnl_vwap_continuous 为 bps，阈值按百分比 → ÷100。
#: 注意：fill_pct 必须用完成率百分比（fill/RouteShares×100）比对，不能用工数字段 fill（股数），
#: 否则永远不触发阈值。完成率在查询期预计算并注入 row["completion_rate"]。
_METRIC_MAP: dict[str, tuple[str, float]] = {
    # 014: 原 tracking_error_bps 重命名为 pnl_vwap_bps —— 该规则实为 |pnl_vwap|
    # 阈值，原名易与「跟踪误差」混淆（见 ADR-0018）
    "pnl_vwap_bps": ("pnl_vwap", 1.0),
    "fill_pct": ("completion_rate", 100.0),
    "volume_pct_adv20": ("par_rate", 100.0),
    "volume_pct_interval": ("par_rate_continuous", 100.0),
    "intraday_volatility": ("pnl_vwap_continuous", 0.01),
    # 上游列名为大写 RPM（与 KPI 的 weighted_avg_sql("RPM") 同源）
    "price_movement_pct": ("RPM", 1.0),
    # 数据质量探针（013）：完成率超过 100% / 路由参与率超过 100% 均属数据矛盾，
    # 此前被展示层封顶掩盖，现作为独立规则纳入异常判定，不再静默放过。
    # overfill_pct 走 above-strict（严格大于）：完成率恰为 100.0% 属正常「成交满」，
    # 只有真正越界（fill > RouteShares）才算矛盾 —— 与 AnomalyRoute.overfill 同界。
    "overfill_pct": ("completion_rate", 100.0),
    # F2：订单参与率拆两档 —— 单路由看自身参与率（= 组内求和），多路由看组内
    # 最大路由参与率（求和不可加总，见 report_measure.ORDER_PAR_GROUP_COLUMNS 注释）
    "order_par_single_gt100": ("order_par_single_rate", 100.0),
    "route_par_extreme": ("order_par_max_rate", 100.0),
}

_RULE_KEYS: tuple[str, ...] = (
    "pnl_vwap_bps", "fill_pct", "volume_pct_adv20",
    "volume_pct_interval", "intraday_volatility", "price_movement_pct",
    "overfill_pct", "order_par_single_gt100", "route_par_extreme",
)

#: 命中规则的展示标签（渲染展示用）。
#: **标签不得含单位符号**：单位由 ``_RULE_UNITS`` 在渲染时统一补后缀，否则会渲染出
#: 「Fill % 42.0%」「Pnl VWAP bps 15.2 bps」这类重复（ADR-0018 §10.5）。
#: 前端 ``DEFAULT_RULES`` 保留同名字段（Configure / 订单卡使用），改动须两处同步。
_RULE_LABELS: dict[str, str] = {
    "pnl_vwap_bps": "Pnl VWAP",
    "fill_pct": "Fill Rate",
    "volume_pct_adv20": "ADV20 Participation",
    "volume_pct_interval": "Interval Participation",
    "intraday_volatility": "Intraday Vol",
    "price_movement_pct": "Price Move",
    "overfill_pct": "Overfill",
    "order_par_single_gt100": "Order Par (single)",
    "route_par_extreme": "Route Par (max)",
}

#: 命中规则的单位（渲染「超限具体数值」用）
_RULE_UNITS: dict[str, str] = {
    "pnl_vwap_bps": "bps",
    "fill_pct": "percent",
    "volume_pct_adv20": "percent",
    "volume_pct_interval": "percent",
    "intraday_volatility": "percent",
    "price_movement_pct": "percent",
    "overfill_pct": "percent",
    "order_par_single_gt100": "percent",
    "route_par_extreme": "percent",
}

#: 默认阈值（后端为唯一真相源；前端经 /api/tca/monitoring/anomaly-thresholds 拉取，
#: 本地 DEFAULT_RULES 仅作离线兜底。调整阈值只需改此处）。
#: 双档语义（修订 ADR-0015）：``warning`` 为「进入异常清单」的边界（覆盖范围与该
#: ADR 单档时期保持一致），``critical`` 仅用于分级标注，不改变清单覆盖范围。
#: below 模式下 critical < warning（更严格），above / absolute-above / above-strict
#: 模式下 critical > warning；above-strict 与 above 同序，但边界值不算越界。
DEFAULT_THRESHOLDS: dict[str, dict[str, Any]] = {
    "pnl_vwap_bps": {
        "mode": "absolute-above", "warning": 10, "critical": 25, "enabled": True},
    "fill_pct": {"mode": "below", "warning": 80, "critical": 50, "enabled": True},
    "volume_pct_adv20": {"mode": "above", "warning": 5, "critical": 10, "enabled": True},
    "volume_pct_interval": {
        "mode": "above", "warning": 20, "critical": 35, "enabled": True},
    "intraday_volatility": {
        "mode": "above", "warning": 2.5, "critical": 4, "enabled": True},
    "price_movement_pct": {
        "mode": "absolute-above", "warning": 1, "critical": 2.5, "enabled": True},
    # 数据质量探针：above-strict（严格大于 100%）—— 完成率恰为 100% 属正常成交满，
    # 只有真正超成交（fill > RouteShares）才入清单，与 AnomalyRoute.overfill 同界
    "overfill_pct": {
        "mode": "above-strict", "warning": 100, "critical": 110, "enabled": True},
    # F2：订单参与率两档均为 above-strict（恰为 100% 不算矛盾），与
    # AnomalyRoute.par_suspect、覆盖率一致性探针三处同界；
    # 越界线（100%）与 critical 档（1000%，疑重复记账 / 分母失真）的唯一实现源
    # 见 report_measure.ORDER_PAR_SUSPECT_RATE / ORDER_PAR_CRITICAL_RATE
    "order_par_single_gt100": {
        "mode": "above-strict",
        "warning": rm.ORDER_PAR_SUSPECT_RATE * 100,
        "critical": rm.ORDER_PAR_CRITICAL_RATE * 100, "enabled": True},
    "route_par_extreme": {
        "mode": "above-strict",
        "warning": rm.ORDER_PAR_SUSPECT_RATE * 100,
        "critical": rm.ORDER_PAR_CRITICAL_RATE * 100, "enabled": True},
}

#: 合法的比较模式白名单（P2-6：payload 内 mode 缺失或非法时 fail-fast，
#: 此前任意字符串会被静默按 above 处理，阈值语义被无声改变）
_VALID_MODES: tuple[str, ...] = ("absolute-above", "above", "above-strict", "below")

#: 规则键重命名迁移：旧 payload 键 → 新键（旧前端 / 旧 localStorage 配置兼容）
#: tracking_error_bps → pnl_vwap_bps（014）；order_par_gt100 → order_par_single_gt100
#: （F2：求和口径废弃，兼容键保留一个版本，语义收敛为「仅单路由订单」）
_LEGACY_RULE_KEYS: dict[str, str] = {
    "tracking_error_bps": "pnl_vwap_bps",
    "order_par_gt100": "order_par_single_gt100",
}


def _normalize_rule_keys(
    payload: Optional[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    """把旧规则键映射为新键（新键已存在时不覆盖，避免静默丢配置）。"""
    if not payload:
        return payload
    normalized = dict(payload)
    for old, new in _LEGACY_RULE_KEYS.items():
        if old in normalized and new not in normalized:
            normalized[new] = normalized.pop(old)
    return normalized


def get_default_thresholds() -> dict[str, dict[str, Any]]:
    """返回异常路由判定默认阈值（后端为唯一真相源，前端从此拉取）。

    返回深拷贝，避免调用方误改模块级常量。
    """
    return {key: dict(value) for key, value in DEFAULT_THRESHOLDS.items()}


#: 规则元数据（对外暴露：键 → 中文标签 / 指标字段 / 缩放系数），供前端构建规则 UI。
ANOMALY_RULE_META: dict[str, dict[str, Any]] = {
    key: {
        "label": _RULE_LABELS[key],
        "metric_field": _METRIC_MAP[key][0],
        "scale": _METRIC_MAP[key][1],
    }
    for key in _RULE_KEYS
}


@dataclass(frozen=True)
class ThresholdRules:
    """解析并校验后的阈值规则集合。"""

    rules: dict[str, dict[str, Any]]

    @classmethod
    def from_payload(cls, payload: Optional[dict[str, Any]]) -> "ThresholdRules":
        """从请求 payload 构造；None/空 → 默认阈值。校验字段类型与白名单。

        支持双档 ``warning`` / ``critical``；同时向后兼容 ADR-0015 单档
        ``threshold`` 写法（等价 warning = critical = threshold，不产生分级）。

        P2-6 整改：
        - mode 必须属于 _VALID_MODES，否则抛 ValueError（调用方转 422），
          不再静默回退为 above；
        - enabled 必须为 JSON 布尔值，不再用 bool() 强转（字符串 "false"
          此前会被强转为 True）。
        """
        payload = _normalize_rule_keys(payload)
        merged: dict[str, dict[str, Any]] = {}
        for key in _RULE_KEYS:
            base = dict(DEFAULT_THRESHOLDS[key])
            if payload and key in payload and isinstance(payload[key], dict):
                base = cls._merge_rule(key, base, payload[key])
            merged[key] = base
        return cls(rules=merged)

    @staticmethod
    def _merge_rule(
        key: str, base: dict[str, Any], src: dict[str, Any],
    ) -> dict[str, Any]:
        """合并单条规则的 payload 覆盖（含单档 threshold 向后兼容）。"""
        if "mode" in src:
            if src["mode"] not in _VALID_MODES:
                raise ValueError(
                    f"规则 {key} 的 mode 非法: {src['mode']!r}，"
                    f"可选: {', '.join(_VALID_MODES)}"
                )
            base["mode"] = src["mode"]
        if "warning" in src:
            base["warning"] = float(src["warning"])
        if "critical" in src:
            base["critical"] = float(src["critical"])
        if "threshold" in src:
            # 向后兼容 ADR-0015 单档 payload：两档同值（不产生分级）
            merged_value = float(src["threshold"])
            base["warning"] = merged_value
            base["critical"] = merged_value
        if "enabled" in src:
            if not isinstance(src["enabled"], bool):
                raise ValueError(
                    f"规则 {key} 的 enabled 必须为布尔值，"
                    f"得到: {src['enabled']!r}"
                )
            base["enabled"] = src["enabled"]
        return base


# ── 异常判定（与前端 evaluateThreshold / getMetricValue 同款逻辑）────────────

#: 严重度排序权重（数值越小越严重），用于明细排序与「最严重档」归并
_SEVERITY_RANK: dict[str, int] = {"critical": 0, "warning": 1, "none": 2}


def _exceeds(value: float, bound: float, strict: bool) -> bool:
    """越界判定：``strict`` 为 True 时用严格大于（边界值不算越界）。

    ``above`` 用 ``>=``、``above-strict`` 用 ``>``，共用同一条告警路径，
    避免严格语义被写成第二份分支而在两处漂移。
    """
    return value > bound if strict else value >= bound


def _evaluate_rule(
    rule: dict[str, Any], raw_value: Optional[float],
) -> str:
    """返回 'none' | 'warning' | 'critical'（none = 未启用或值缺失）。

    进入异常清单的边界为 ``warning`` 档（与 ADR-0015 单档时期的覆盖范围一致）；
    ``critical`` 档仅用于分级标注，不改变清单覆盖范围。below 模式下两档关系
    相反（critical 阈值更小、更严格）；above-strict 与 above 同序，仅「恰好等于
    阈值」（如完成率 100.0%）不算越界。
    """
    if not rule.get("enabled", True) or raw_value is None:
        return "none"
    mode = rule.get("mode", "absolute-above")
    value = abs(raw_value) if mode == "absolute-above" else raw_value
    warning = float(rule.get("warning", rule.get("threshold", 0)))
    critical = float(rule.get("critical", warning))
    if mode == "below":
        if value <= critical:
            return "critical"
        return "warning" if value <= warning else "none"
    strict = mode == "above-strict"
    if _exceeds(value, critical, strict):
        return "critical"
    return "warning" if _exceeds(value, warning, strict) else "none"


def _worst_severity(hits: list[dict[str, Any]]) -> str:
    """取命中项中最严重的档（critical > warning）；无命中返回 'none'。"""
    if any(h.get("severity") == "critical" for h in hits):
        return "critical"
    return "warning" if hits else "none"


def evaluate_metrics(
    values: dict[str, float], rules: ThresholdRules,
) -> list[dict[str, Any]]:
    """按规则键批量评估（路由级与订单级共用的唯一实现，§4.11）。

    ``values`` 的键为规则键、值**已换算到规则单位**（如 ``fill_pct`` 为百分数）；
    缺失键一律不评估（该指标在该层级不可得，不是「通过」）。返回命中的告警列表
    （按 ``_RULE_KEYS`` 顺序），供路由明细与订单级摘要共用同一套阈值常量。
    """
    hits: list[dict[str, Any]] = []
    for key in _RULE_KEYS:
        value = values.get(key)
        if value is None:
            continue
        severity = _evaluate_rule(rules.rules[key], value)
        if severity != "none":
            hits.append({
                "key": key, "label": _RULE_LABELS[key],
                # 命中值统一保留 2 位小数：Brief / Trader 异常摘要与 CSV 共用该源头。
                "value": round(value, 2), "unit": _RULE_UNITS[key],
                "severity": severity,
            })
    return hits


def _route_metric_values(route: dict[str, Any]) -> dict[str, float]:
    """路由行 → 规则键取值（经 ``_METRIC_MAP`` 换算到规则单位）。"""
    values: dict[str, float] = {}
    for key in _RULE_KEYS:
        field_name, scale = _METRIC_MAP[key]
        raw = route.get(field_name)
        if raw is None:
            continue
        try:
            values[key] = float(raw) * scale
        except (TypeError, ValueError):
            continue
    return values


def evaluate_route_thresholds(
    route: dict[str, Any], rules: ThresholdRules,
) -> list[dict[str, Any]]:
    """对单条路由行评估全部规则，返回命中的告警列表（按规则顺序）。"""
    return evaluate_metrics(_route_metric_values(route), rules)


#: 订单级评估可用的规则 → 订单聚合行字段（其余规则依赖路由/逐笔字段，订单层不可得）
_ORDER_METRIC_MAP: dict[str, tuple[str, float]] = {
    "pnl_vwap_bps": ("pnl_vwap", 1.0),
    "fill_pct": ("completion", 100.0),
    "overfill_pct": ("completion", 100.0),
    "volume_pct_adv20": ("max_par_rate", 100.0),
}


def order_rule_values(order: dict[str, Any]) -> dict[str, float]:
    """订单聚合行 → 规则键取值（订单级异常摘要用，§4.11）。

    只有订单层确实可得的指标才进入评估：``pnl_vwap``（成交股数加权）、
    ``completion``（Σfill/ΣRouteShares）、``max_par_rate``（组内最大路由参与率）。
    ``volume_pct_interval`` / ``intraday_volatility`` / ``price_movement_pct`` /
    订单参与率汇总依赖路由或逐笔字段，订单层**不伪造**，因此订单级计数会小于
    路由级明细计数 —— 两个口径在 UI 与文档中分别标注。
    """
    values: dict[str, float] = {}
    for key, (field_name, scale) in _ORDER_METRIC_MAP.items():
        raw = order.get(field_name)
        if raw is None:
            continue
        try:
            values[key] = float(raw) * scale
        except (TypeError, ValueError):
            continue
    return values


# ── 明细行查询 ──────────────────────────────────────────────────────────────


#: overfill 判定容差：fill > RouteShares × (1 + eps) 视为成交超过委托（数据矛盾）
_OVERFILL_EPS = 1e-9


class OrderParStat(NamedTuple):
    """订单参与率组内统计（F2）：``par_sum`` 仅单路由组可解释，多路由判 ``max_rate``。"""

    par_sum: float
    route_count: int
    max_rate: Optional[float]


def _load_order_par_stats(
    conn, start_date: str, end_date: str, scope: rm.ReportScope,
) -> dict[tuple[str, str, str], OrderParStat]:
    """订单级参与率统计（受报告期 + 作用域约束，不受 broker/algo/symbol 维度过滤影响）。

    口径的唯一实现见 ``report_measure.order_par_aggregate_sql``，与覆盖率一致性探针
    共用（两处均传作用域），保证「单路由参与率 / 多路由最大参与率」可对账；作用域
    条件缺失时虽因聚合键含 Exchange 而结果等价，但会无谓聚合全量市场（大区间下
    内存 / 耗时浪费），且一旦作用域细到 symbol 级即静默分叉，故按契约显式传入。
    """
    condition = "order_as_of_date BETWEEN ? AND ?"
    params: list[Any] = [start_date, end_date]
    scope_sql, scope_params = rm.scope_condition(scope)
    if scope_sql:
        condition = f"{condition} AND {scope_sql}"
        params.extend(scope_params)
    cursor = conn.execute(rm.order_par_aggregate_sql(condition), params)
    stats: dict[tuple[str, str, str], OrderParStat] = {}
    for order_id, oad, exchange, par_sum, route_count, max_rate in cursor.fetchall():
        total = _to_float(par_sum)
        if total is None:
            continue
        stats[rm.order_par_key(order_id, oad, exchange)] = OrderParStat(
            par_sum=total,
            route_count=_to_int(route_count) or 0,
            max_rate=_to_float(max_rate),
        )
    return stats


def _order_par_key(row: dict[str, Any]) -> tuple[str, str, str]:
    """订单参与率聚合键：(OrderId, order_as_of_date, Exchange)。

    按交易所分组，避免跨市场求和使订单参与率失去物理意义
    （不同市场的成交量不可直接相加）。
    """
    return rm.order_par_key(
        row.get("OrderId"), row.get("order_as_of_date"), row.get("Exchange"),
    )


@dataclass
class AnomalyRoute:
    """异常路由明细行（供渲染器直接消费）。"""

    order_id: str
    route_id: str
    date: str
    ticker: str
    exchange: Optional[str]
    side: Optional[str]
    broker: Optional[str]
    algo: Optional[str]
    fill: Optional[float]
    fill_count: Optional[int]
    route_shares: Optional[float]
    completion_rate: Optional[float]
    par_rate: Optional[float]
    #: 组内参与率求和（仅单路由组可解释；多路由组展示用，判定改用 order_par_max）
    order_par_rate: Optional[float]
    pnl_vwap: Optional[float]
    arrival_cost_bps: Optional[float]
    wagner_is_bps: Optional[float]
    opportunity_cost: Optional[float]
    unfilled: Optional[float]
    cost_cvar: Optional[float]
    order_duration_sec: Optional[float]
    recovery_truncated: Optional[int]
    currency: Optional[str] = None
    #: 委托股数（tca_route_summary.Amount）—— 股数，**不是金额**，不得按货币渲染
    amount_shares: Optional[float] = None
    #: 成交金额（本币）= fill × p_avg；不是 Amount
    notional_local: Optional[float] = None
    #: 成交金额（USD）= fill × p_avg × 汇率
    notional_usd: Optional[float] = None
    #: 数据质量标记（013）：成交超过委托（fill > RouteShares）
    overfill: bool = False
    #: 订单参与率分组统计（F2）：路由数 / 组内最大路由参与率
    order_par_routes: Optional[int] = None
    order_par_max: Optional[float] = None
    #: 参与率疑似失真（par_suspect）：单路由自身 >100%，或多路由组内最大路由 >100%
    par_suspect: bool = False
    #: 命中项中的最严重档（critical / warning），供明细排序与分级渲染
    severity: str = "warning"
    hits: list[dict[str, Any]] = field(default_factory=list)
    #: 交易员（路由级原值，210 §3.6.2 交易员执行摘要按此归集异常订单数）
    trader: Optional[str] = None


def query_anomaly_routes(
    mgr: ConnectionManager,
    start_date: str,
    end_date: str,
    rules: ThresholdRules,
    *,
    broker: Optional[str] = None,
    algo: Optional[str] = None,
    symbol: Optional[str] = None,
    exchange: Optional[str] = None,
    min_fill_count: int = 10,
    min_notional_usd: float = 10000.0,
    limit: Optional[int] = None,
    scope: Optional[rm.ReportScope] = None,
) -> list[AnomalyRoute]:
    """查询异常路由（便捷封装，返回排序后的明细列表）。

    limit 为 None 时返回全部命中路由；否则仅返回严重度最高的前 limit 条。
    scope 为报告作用域（None → 由 exchange 解析，未给出时取 BDIB 白名单）。
    需要同时获得命中总数时请用 :func:`query_anomaly_routes_page`。
    """
    routes, _ = query_anomaly_routes_page(
        mgr, start_date, end_date, rules,
        broker=broker, algo=algo, symbol=symbol, exchange=exchange,
        min_fill_count=min_fill_count, min_notional_usd=min_notional_usd,
        limit=limit, scope=scope,
    )
    return routes


def query_anomaly_routes_page(
    mgr: ConnectionManager,
    start_date: str,
    end_date: str,
    rules: ThresholdRules,
    *,
    broker: Optional[str] = None,
    algo: Optional[str] = None,
    symbol: Optional[str] = None,
    exchange: Optional[str] = None,
    min_fill_count: int = 10,
    min_notional_usd: float = 10000.0,
    limit: Optional[int] = None,
    scope: Optional[rm.ReportScope] = None,
) -> tuple[list[AnomalyRoute], int]:
    """查询筛选范围内命中阈值（warning 档及以上）的路由，返回 (明细, 命中总数)。

    D6 兼容包装：二元解包签名保留一个版本周期（P1-b 复核接线提醒 ——
    ``query_anomaly_routes`` 与既有消费方按二元解包，直接改三元会同步崩）；
    需要节流统计（阈值命中 / 门槛剔除量披露）时请用
    :func:`query_anomaly_routes_page_ex`。
    其余参数语义见 :func:`query_anomaly_routes_page_ex`。
    """
    routes, total, _ = query_anomaly_routes_page_ex(
        mgr, start_date, end_date, rules,
        broker=broker, algo=algo, symbol=symbol, exchange=exchange,
        min_fill_count=min_fill_count, min_notional_usd=min_notional_usd,
        limit=limit, scope=scope,
    )
    return routes, total


def _anomaly_query_parts(
    conn,
    start_date: str,
    end_date: str,
    *,
    broker: Optional[str],
    algo: Optional[str],
    symbol: Optional[str],
    exchange: Optional[str],
    scope: Optional[rm.ReportScope],
):
    """构建异常明细查询（schema 探测 + 维度/作用域条件 + FX CTE）。

    返回 (sql, params, has_fill_count, order_par_stats, fbfx_ready)。
    """
    # fx_rate 列在旧库可能缺失（向后兼容）：缺失时以 NULL 占位，USD 不换算。
    has_fx = _has_column(conn, Config.TCA_ROUTE_SUMMARY_TABLE, "fx_rate")
    has_fill_count = _has_column(conn, Config.TCA_ROUTE_SUMMARY_TABLE, "fill_count")
    # 报告期 fill_bdib 汇率回填（与 report_aggregator 同源，改用 CTE 以兼容
    # READ 只读事务，避免 CREATE TEMP TABLE 被访问层拒绝），使异常明细的成交
    # 金额(USD) 在 tca.fx_rate 缺失时也能从 fill_bdib 补全。
    fbfx_ready = _prepare_anomaly_fx(conn) if has_fx else False

    # 维度与作用域条件由 report_measure 统一生成：此前此处按 `= ?` 单值匹配，
    # 而聚合器按 IN 匹配 —— 前端多选（逗号拼接）时异常清单会静默清空。
    conditions = ["order_as_of_date BETWEEN ? AND ?"]
    params: list[Any] = [start_date, end_date]
    for column, value in (
        ("Broker", broker), ("algo", algo), ("equ_ticker", symbol),
    ):
        condition, values = rm.dimension_condition(column, value)
        if condition:
            conditions.append(condition)
            params.extend(values)
    resolved_scope = scope or rm.resolve_scope(exchange)
    scope_sql, scope_params = rm.scope_condition(resolved_scope)
    if scope_sql:
        conditions.append(scope_sql)
        params.extend(scope_params)

    # 订单参与率：独立全量聚合（报告期 + 作用域），不受 broker/algo/symbol
    # 维度过滤影响 —— 否则订单拆到多 broker 时过滤视图下只剩子集参与率，
    # 「订单参与率 >100%」探针系统性低估，且与覆盖率一致性探针不可对账。
    order_par_stats = _load_order_par_stats(
        conn, start_date, end_date, resolved_scope,
    )

    join = _anomaly_fx_join() if fbfx_ready else ""
    fx_select = "fx_rate" if has_fx else "NULL AS fx_rate"
    fill_count_select = "fill_count" if has_fill_count else "NULL AS fill_count"
    local_expr, usd_expr, gate_expr = _anomaly_notional_exprs(
        fbfx_ready, has_fx,
    )
    # 阈值规则需要的连续参与率 / 连续盈亏 / RPM 列：旧 schema 缺失时以 NULL 占位，
    # 使 evaluate_metrics 的「缺失键不评估」语义保持显式（而不是 SQL 报错）。
    metric_selects = ", ".join(
        col if _has_column(conn, Config.TCA_ROUTE_SUMMARY_TABLE, col)
        else f"NULL AS {col}"
        for col in ("par_rate_continuous", "pnl_vwap_continuous", "RPM")
    )
    sql = f"""
        SELECT OrderId, RouteId, order_as_of_date, equ_ticker, Exchange,
               Side, Broker, algo, TraderName, fill, p_avg, par_rate, pnl_vwap,
               {metric_selects},
               arrival_cost_bps, wagner_is_bps, opportunity_cost,
               RouteShares, cost_cvar, order_duration_sec, recovery_truncated,
               Amount, Currency, {fill_count_select}, {fx_select},
               {local_expr} AS notional_local_display,
               {usd_expr} AS notional_usd_display,
               {gate_expr} AS notional_usd_gate
        FROM {Config.TCA_ROUTE_SUMMARY_TABLE}{join}
        WHERE {" AND ".join(conditions)}
    """
    if fbfx_ready:
        sql = _ANOMALY_FX_CTE + sql
        params = [start_date, end_date] + params
    return sql, params, has_fill_count, order_par_stats, fbfx_ready


def _completion_metrics(row: dict[str, Any]):
    route_shares = _to_float(row.get("RouteShares"))
    fill = _to_float(row.get("fill"))
    unfilled = None
    completion_rate = None
    overfill = False
    # fill 缺失（旧库 / 异常行）按零成交处理，与 KPI 的 COALESCE(fill, 0) 同口径：
    # 否则 completion_rate 为 None → fill_pct 不命中 → 该路由从异常清单隐身，
    # 而零成交 KPI 卡又能数到它（两处不对称）。fill 的 NULL 原因为 "source"
    # （写入侧始终非空），故正常数据下本分支不触发，仅为旧 schema 兜底。
    if route_shares is not None and route_shares > 0:
        effective_fill = 0.0 if fill is None else fill
        unfilled = route_shares - effective_fill
        completion_rate = effective_fill / route_shares
        overfill = effective_fill > route_shares * (1.0 + _OVERFILL_EPS)
    return route_shares, fill, unfilled, completion_rate, overfill


def _order_par_fields(row: dict[str, Any], order_par_stats):
    stat = order_par_stats.get(_order_par_key(row))
    order_par_rate = stat.par_sum if stat else None
    order_par_routes = stat.route_count if stat else None
    order_par_max = stat.max_rate if stat else None
    # F2：单路由组用自身参与率（= 求和），多路由组用组内最大路由参与率 ——
    # 两档互斥注入，同一数据矛盾不会被两条规则重复计数（求和不可加总）
    par_suspect_rate = (
        order_par_max if (order_par_routes or 0) > 1 else order_par_rate
    )
    par_suspect = (
        par_suspect_rate is not None
        and par_suspect_rate > rm.ORDER_PAR_SUSPECT_RATE
    )
    row["order_par_rate"] = order_par_rate
    row["order_par_routes"] = order_par_routes
    row["order_par_single_rate"] = (
        order_par_rate if order_par_routes == 1 else None
    )
    row["order_par_max_rate"] = (
        order_par_max if (order_par_routes or 0) > 1 else None
    )
    return order_par_rate, order_par_routes, order_par_max, par_suspect


def _to_anomaly_route(
    row: dict[str, Any],
    *,
    route_shares,
    fill,
    unfilled,
    completion_rate,
    overfill,
    order_par_rate,
    order_par_routes,
    order_par_max,
    par_suspect,
    hits,
) -> AnomalyRoute:
    return AnomalyRoute(
        order_id=str(row.get("OrderId") or ""),
        route_id=str(row.get("RouteId") or ""),
        date=str(row.get("order_as_of_date") or ""),
        ticker=row.get("equ_ticker") or "",
        exchange=row.get("Exchange"),
        side=row.get("Side"),
        broker=row.get("Broker"),
        algo=row.get("algo"),
        fill=fill,
        fill_count=_to_int(row.get("fill_count")),
        route_shares=route_shares,
        completion_rate=completion_rate,
        par_rate=_to_float(row.get("par_rate")),
        order_par_rate=order_par_rate,
        order_par_routes=order_par_routes,
        order_par_max=order_par_max,
        pnl_vwap=_to_float(row.get("pnl_vwap")),
        arrival_cost_bps=_to_float(row.get("arrival_cost_bps")),
        wagner_is_bps=_to_float(row.get("wagner_is_bps")),
        opportunity_cost=_to_float(row.get("opportunity_cost")),
        unfilled=unfilled,
        cost_cvar=_to_float(row.get("cost_cvar")),
        order_duration_sec=_to_float(row.get("order_duration_sec")),
        recovery_truncated=row.get("recovery_truncated"),
        currency=row.get("Currency"),
        amount_shares=_to_float(row.get("Amount")),
        notional_local=_to_float(row.get("notional_local_display")),
        notional_usd=_to_float(row.get("notional_usd_display")),
        overfill=overfill,
        par_suspect=par_suspect,
        severity=_worst_severity(hits),
        hits=hits,
        trader=row.get("TraderName"),
    )


def _anomaly_throttle(min_fill_count: int, has_fill_count: bool) -> dict[str, Any]:
    """节流统计初值（D6）：排除量逐层计数并随返回值披露。"""
    return {
        "threshold_hits": 0,
        "excluded_by_fill_count": 0,
        "excluded_by_notional": 0,
        "floor_exempted": 0,
        "fill_count_column_missing": bool(min_fill_count > 0 and not has_fill_count),
    }


def _passes_anomaly_floors(
    row: dict[str, Any],
    *,
    hits,
    floor_active: bool,
    min_fill_count: int,
    min_notional_usd: float,
    throttle: dict[str, Any],
) -> bool:
    exempt = rm.is_floor_exempt(hits)
    if exempt:
        throttle["floor_exempted"] += 1
    # 填充笔数下限过滤：仅对 algo <> "close" 的路由生效（下限为 0 或列缺失时关闭）
    algo_value = (row.get("algo") or "")
    if floor_active and not exempt and algo_value != "close":
        fc = _to_int(row.get("fill_count"))
        if fc is None or fc < min_fill_count:
            throttle["excluded_by_fill_count"] += 1
            return False
    # 成交金额(USD)下限过滤：对全部路由生效（下限为 0 时关闭，含无法换算 USD 的路由）
    if min_notional_usd > 0 and not exempt:
        notional_gate = _to_float(row.get("notional_usd_gate"))
        if notional_gate is None or notional_gate < min_notional_usd:
            throttle["excluded_by_notional"] += 1
            return False
    return True


def query_anomaly_routes_page_ex(
    mgr: ConnectionManager,
    start_date: str,
    end_date: str,
    rules: ThresholdRules,
    *,
    broker: Optional[str] = None,
    algo: Optional[str] = None,
    symbol: Optional[str] = None,
    exchange: Optional[str] = None,
    min_fill_count: int = 10,
    min_notional_usd: float = 10000.0,
    limit: Optional[int] = None,
    scope: Optional[rm.ReportScope] = None,
) -> tuple[list[AnomalyRoute], int, dict[str, Any]]:
    """查询异常路由并返回 (明细, 命中总数, 节流统计)（D6 / DP 定稿口径）。

    broker/algo/symbol 支持逗号分隔多值（IN 匹配，与聚合器共用 report_measure 实现）；
    scope 为报告作用域（默认取 BDIB 白名单，与 KPI / 覆盖率 / 健康扫描同一口径）。
    min_fill_count：异常路由填充笔数下限（默认 10）。仅对 algo <> "close" 的路由生效——
    该档路由填充笔数低于下限时视为样本噪声、不计入异常清单；algo="close" 不做此限制。
    **fill_pct 命中 critical（严重未完成，含零成交）的路由豁免该下限**：该档的目标样本
    恰是低完成率路由，用笔数下限过滤会把「完全未执行」这一最严重情形整体剔除。
    min_notional_usd：异常路由成交金额(USD)下限（默认 10000），对全部路由生效——
    金额 = ``fill × p_avg × 汇率``（零成交路由按 ``RouteShares × p_avg × 汇率`` 计）；
    **Amount 是委托股数，不作金额参与门槛**；严重未完成路由同样豁免（零成交路由
    无 p_avg，否则会被金额门槛二次屏蔽）。
    fill_count 列缺失（旧 schema）时下限不可评估，此时 fail-open 并记录告警，
    不静默清空清单。
    节流统计（throttle_stats）：阈值命中数、笔数/金额下限剔除量、豁免量、
    fill_count 列缺失标记 —— 此前这些排除发生在循环内不进任何返回字段，读者
    无从得知异常清单被截取了多少（D6）。
    明细按「严重度优先 + pnl_vwap 升序」排序（critical 在前，同档内成本由劣到优）；
    limit 截断的是**排序后**的前 N 条，因此截断样本无偏（必为最严重的 N 条）。
    表不存在时返回 ([], 0, 空 stat)。
    """
    conn = None
    try:
        conn = mgr.get_connection("fill_bdib", AccessTier.READ)
        cursor = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ? LIMIT 1",
            [Config.TCA_ROUTE_SUMMARY_TABLE],
        )
        if cursor.fetchone() is None:
            return [], 0, _empty_throttle()

        sql, params, has_fill_count, order_par_stats, _fbfx_ready = _anomaly_query_parts(
            conn, start_date, end_date,
            broker=broker, algo=algo, symbol=symbol, exchange=exchange, scope=scope,
        )
        cursor = conn.execute(sql, params)
        rows = [dict(zip([d[0] for d in cursor.description], r)) for r in cursor.fetchall()]
    except FileNotFoundError:
        # 只读模式下 fill_bdib.db 缺失 → 无异常路由（与表缺失同语义, 009）
        return [], 0, _empty_throttle()
    finally:
        if conn is not None:
            conn.close()

    floor_active = min_fill_count > 0 and has_fill_count
    if min_fill_count > 0 and not has_fill_count:
        logger.warning(
            "tca_route_summary 缺 fill_count 列，填充笔数下限(%s)不生效："
            "异常清单不做笔数过滤（fail-open，避免静默清空）",
            min_fill_count,
        )

    throttle = _anomaly_throttle(min_fill_count, has_fill_count)

    results: list[AnomalyRoute] = []
    for row in rows:
        route_shares, fill, unfilled, completion_rate, overfill = _completion_metrics(row)
        # 预计算完成率与订单参与率注入 row，供 fill_pct / overfill_pct /
        # order_par_single_gt100 / route_par_extreme 规则评估（阈值按百分比 0-100）
        order_par_rate, order_par_routes, order_par_max, par_suspect = _order_par_fields(
            row, order_par_stats,
        )
        row["completion_rate"] = completion_rate
        hits = evaluate_route_thresholds(row, rules)
        if not hits:
            continue
        throttle["threshold_hits"] += 1
        # F1：金额列与门槛同源 = fill × p_avg（本币）/ × 汇率（USD）；
        # Amount 为委托股数，仅作为数量列返回，不参与金额展示与门槛
        if not _passes_anomaly_floors(
            row,
            hits=hits,
            floor_active=floor_active,
            min_fill_count=min_fill_count,
            min_notional_usd=min_notional_usd,
            throttle=throttle,
        ):
            continue
        results.append(_to_anomaly_route(
            row,
            route_shares=route_shares,
            fill=fill,
            unfilled=unfilled,
            completion_rate=completion_rate,
            overfill=overfill,
            order_par_rate=order_par_rate,
            order_par_routes=order_par_routes,
            order_par_max=order_par_max,
            par_suspect=par_suspect,
            hits=hits,
        ))

    results.sort(key=lambda r: (
        _SEVERITY_RANK.get(r.severity, 2),
        r.pnl_vwap if r.pnl_vwap is not None else float("inf"),
        r.date, r.order_id, r.route_id,
    ))
    total = len(results)
    if limit is not None:
        results = results[: max(0, limit)]
    return results, total, throttle


def _empty_throttle() -> dict[str, Any]:
    """空节流统计（表缺失 / 库缺失路径；计数语义与正常路径一致）。"""
    return {
        "threshold_hits": 0,
        "excluded_by_fill_count": 0,
        "excluded_by_notional": 0,
        "floor_exempted": 0,
        "fill_count_column_missing": False,
    }


# ── 类型安全转换与 schema 探测：统一实现见 monitoring/_common.py ──────────────

# ── fx 汇率回填（异常明细成交金额 USD 补全，与 report_aggregator 同源）────────

#: fill_bdib 汇率回填 CTE（替代临时表，兼容 READ 只读事务）。实现收敛至
#: ``report_measure.fbfx_cte``；id 列加 fxf_ 前缀避免与主表同名列冲突
#: （异常查询的 SELECT 列表未加表别名限定）。
_ANOMALY_FX_CTE = rm.fbfx_cte(prefix_id_columns=True)


def _prepare_anomaly_fx(conn) -> bool:
    """探测 fill_bdib 汇率回填可行性（不再建临时表，返回是否可用）。

    无 fill_bdib 表时返回 False（向后兼容；test_anomaly_notional_usd_missing_fx
    的 fixture 即无 fill_bdib 表，notional_usd 仍按 tca.fx_rate 口径为空）。
    """
    try:
        has_fb = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='fill_bdib' LIMIT 1"
        ).fetchone() is not None
    except Exception:
        has_fb = False
    return bool(has_fb)


def _anomaly_fx_join() -> str:
    """fill_bdib 汇率回填 LEFT JOIN 片段（回填可用时生效）。

    P3-4：表名改从 Config 常量取，避免硬编码与配置漂移断裂。
    """
    tca = Config.TCA_ROUTE_SUMMARY_TABLE
    return (
        " LEFT JOIN _fbfx"
        f" ON _fbfx.fxf_oid = {tca}.OrderId"
        f" AND _fbfx.fxf_rid = {tca}.RouteId"
        f" AND _fbfx.fxf_oad = {tca}.order_as_of_date"
    )


def _anomaly_notional_exprs(fbfx_ready: bool, has_fx: bool) -> tuple[str, str, str]:
    """异常明细成交金额的（本币展示, USD 展示, USD 门槛）表达式（F1 定稿）。

    口径修正（2026-11-03）：``tca_route_summary.Amount`` 是**委托股数**，不是金额
    （实测 82.55% 的路由 Amount == RouteShares，99.94% 与 fill×p_avg 相差 >0.5%）。
    此前把它当金额展示与判定门槛，导致异常表「成交金额」列显示股数、US 近 30 天
    82.8% 的路由被金额门槛误剔除。现统一为：

    - 本币展示 = ``fill × p_avg``（成交金额，非委托金额）；
    - USD 展示 = ``fill × p_avg × 汇率``；
    - USD 门槛 = 同 USD 展示；零成交路由改按 ``RouteShares × p_avg × 汇率`` 计
      （保持「严重未完成」可见；该档另有 fill_pct critical 豁免，两处不冲突）。

    有效汇率 = COALESCE(tca.fx_rate, fill_bdib 回填 fb_fx)；
    USD/未知币种缺汇率按 1.0 兜底；非 USD 仍缺汇率时为 NULL（不虚高）。
    无 fx_rate 列时本币展示仍为 fill×p_avg，USD 两式返回 NULL 字面量
    （与门槛在旧 schema 下不可评估的既有语义一致）。
    """
    local = "fill * p_avg"
    if not has_fx:
        return local, "NULL", "NULL"
    tca = Config.TCA_ROUTE_SUMMARY_TABLE
    eff = (
        f"COALESCE({tca}.fx_rate, _fbfx.fb_fx)" if fbfx_ready else f"{tca}.fx_rate"
    )
    # 小计价单位修正与 USD 兜底规则的唯一实现见 report_measure（新增币种只改一处）
    fx = rm.usd_fx_expr(eff)
    usd = f"{local} * ({fx})"
    gate = f"CASE WHEN COALESCE(fill, 0) > 0 THEN {local} ELSE RouteShares * p_avg END * ({fx})"
    return local, usd, gate


# ── 全量明细导出（014：HTML 截断与审计导出分离）──────────────────────────────

#: 异常明细 CSV 列（与报告明细表列一致 + 数据质量标记，便于离线审计核对）
_ANOMALY_CSV_COLUMNS: tuple[str, ...] = (
    "order_id", "route_id", "date", "ticker", "exchange", "side",
    "broker", "algo", "currency",
    # amount_shares = 委托股数（Amount）；notional_* = 成交金额（fill × p_avg）
    "amount_shares", "notional_local", "notional_usd",
    "route_shares", "fill", "unfilled", "completion_rate",
    # order_par_rate = 组内求和（单路由可解释），order_par_max = 组内最大路由参与率
    "par_rate", "order_par_rate", "order_par_routes", "order_par_max", "fill_count",
    "pnl_vwap", "arrival_cost_bps", "wagner_is_bps", "opportunity_cost",
    "cost_cvar", "order_duration_sec",
    "recovery_truncated", "severity", "overfill", "par_suspect",
    "hit_rules",
)


def _format_hit(hit: dict[str, Any]) -> str:
    """命中规则的可读串：``标签 数值单位 (严重度)``；数值统一保留 2 位小数。"""
    label = hit.get("label") or hit.get("key") or ""
    value = hit.get("value")
    value_text = f"{value:.2f}" if isinstance(value, (int, float)) else str(value)
    return f"{label} {value_text}{hit.get('unit')} ({hit.get('severity')})"


def export_anomaly_rows_csv(rows: list[dict[str, Any]], path: str | Path) -> Path:
    """把异常明细行（AnomalyRoute.__dict__ 形态）全量写入 CSV。

    使用 UTF-8-SIG 编码，Excel 可直接打开；命中规则拼接为单列 ``hit_rules``。
    供 HTML 报告以相对链接引用，实现「渲染截断、导出全量」的审计闭环。
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(_ANOMALY_CSV_COLUMNS)
        for row in rows:
            values = [row.get(col) for col in _ANOMALY_CSV_COLUMNS[:-1]]
            values.append("; ".join(_format_hit(h) for h in row.get("hits") or []))
            writer.writerow(values)
    return target
