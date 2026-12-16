"""TCA cross-module contracts.

Defines the stable data types for Transaction Cost Analysis that CostView
publishes and ExecutionView consumes. Each contract is a pure dataclass
with no business logic, no DB imports, and no external dependencies beyond
the standard library.

Ownership:
  - CostView owns the data; these contracts are the projection it publishes.
  - Consumers (ExecutionView, MarketView) import from this package only.
  - When CostView's internal DTOs evolve, contracts are updated here with
    an explicit version bump so downstream breakage is caught early.

Canonical source of TCA cross-module types (Iteration 7).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional


# ── Scorecard cohort dimension registry ────────────────────────────────────────

SCORECARD_COHORTS: tuple[str, ...] = (
    "broker",
    "strategy",
    "broker_strategy",
    "asset_class",
    # 212（DL-19）：意图 × 算法族；意图可选，缺失记 UNKNOWN，不做反推
    "intent_family",
    "time_of_day",
    "liquidity_adv20",
    "volatility",
)


# ── TCA filter / report contracts ─────────────────────────────────────────────

@dataclass
class TcaFilters:
    """Filter specification for a TCA query.

    All fields are optional. An empty TcaFilters instance defaults to the
    most recent available trading day.
    """
    order_ids: Optional[list[str]] = None
    # algo / broker / symbol 接受单值、逗号串或序列（多值 → IN），与 Report 侧同口径
    algo: Optional[str | list[str]] = None
    start_date: Optional[str] = None   # YYYYMMDD
    end_date: Optional[str] = None     # YYYYMMDD
    broker: Optional[str | list[str]] = None
    symbol: Optional[str | list[str]] = None  # equ_ticker  e.g. "AAPL US Equity"
    exchange: Optional[str | list[str]] = None  # Report 市场作用域（Exchange IN）
    aggregation: str = "per_order"     # "per_order" | "aggregated"
    limit: int = 50
    offset: int = 0


@dataclass
class TcaRouteSummary:
    """路由级 TCA 汇总，严格匹配 tca_route_summary 的消费字段。

    CCP-20261112-sqlite.tca_route_summary（A 类增量）新增 ``adv_20d`` /
    ``daily_volatility`` 两列：均可空，缺失即 ``None``，**禁止用 0 填充**。
    """
    # ── Group 1: Source values (17) ──
    OrderId: str
    RouteId: str
    order_as_of_date: str
    Exchange: Optional[str]
    Account: Optional[str]
    equ_ticker: Optional[str]
    Currency: Optional[str]
    Side: Optional[str]
    Amount: Optional[float]
    RouteShares: Optional[float]
    Type: Optional[str]
    LimitPrice: Optional[float]
    StopPrice: Optional[float]
    Broker: Optional[str]
    StrategyType: Optional[str]
    algo: Optional[str]
    TraderName: Optional[str]
    # ── Group 2-7: Computed metrics (18) ──
    # fill_count 为该路由下 FillId 的去重计数，位于 fill 左侧
    fill_count: Optional[int]
    fill: Optional[float]
    fill_continuous: Optional[float]
    fill_close: Optional[float]
    par_rate: Optional[float]
    par_rate_continuous: Optional[float]
    par_rate_close: Optional[float]
    p_avg: Optional[float]
    p_avg_continuous: Optional[float]
    pnl_vwap: Optional[float]
    pnl_vwap_continuous: Optional[float]
    RPM: Optional[float]
    RPM_continuous: Optional[float]
    pwp_5: Optional[str | float]
    pwp_10: Optional[str | float]
    pwp_15: Optional[str | float]
    pwp_20: Optional[str | float]
    pwp_25: Optional[str | float]
    # ── 003-tca-core-benchmarks: Phase 0 核心基准 (5) ──
    p_arrival: Optional[float] = None
    p_close: Optional[float] = None
    arrival_cost_bps: Optional[float] = None
    close_cost_bps: Optional[float] = None
    opportunity_cost: Optional[float] = None
    # ── 003-tca-core-benchmarks: Phase 1 Wagner IS / 风险 / 冲击 (15) ──
    p_decision: Optional[float] = None
    delay_cost: Optional[float] = None
    trading_cost: Optional[float] = None
    wagner_is: Optional[float] = None
    wagner_is_bps: Optional[float] = None
    cost_stddev: Optional[float] = None
    cost_p95: Optional[float] = None
    cost_cvar: Optional[float] = None
    order_duration_sec: Optional[float] = None
    exec_rate_shares_per_min: Optional[float] = None
    temp_impact_5min_bps: Optional[float] = None
    temp_impact_10min_bps: Optional[float] = None
    temp_impact_30min_bps: Optional[float] = None
    perm_impact_bps: Optional[float] = None
    recovery_truncated: Optional[int] = None
    # ── CCP-20261112-sqlite.tca_route_summary: 路由级流动性 / 波动率 (2) ──
    # adv_20d: 20 交易日平均日成交量（shares）
    # daily_volatility: 年化历史波动率（百分比，26.0 = 26%）
    # 两列均可空：当日行情缺失或样本不足即 None（旧 schema 无此列时同样为 None）
    adv_20d: Optional[float] = None
    daily_volatility: Optional[float] = None
    # 附加时序数据（非数据库列，供前端图表使用）
    time_series: list[dict] = field(default_factory=list)



@dataclass
class TcaRouteDetail:
    """TCA metrics for a single broker route (legacy nested detail).

    Deprecated: 新 /api/tca/analyze 返回扁平 TcaRouteSummary，本类型保留仅用于
    兼容旧归档代码与历史序列化数据。

    2026-09-16 收敛：本类型**已不再**由 ``platform_data.contracts`` 包顶层 re-export
    （双仓库 AST 核查 + 数据根归档取证确认零消费者）；定义保留，观察期结束后再评估删除。
    需要时按显式子模块路径导入::

        from platform_data.contracts.tca_contracts import TcaRouteDetail
    """
    order_id: str
    route_id: str
    order_as_of_date: str
    broker: Optional[str]
    side: Optional[str]
    start_time: Optional[str]          # Local exchange HH:MM:SS
    end_time: Optional[str]            # Local exchange HH:MM:SS
    fill_pct: Optional[float]          # 0-100
    exec_price: Optional[float]        # cum_fill_vwap (execution VWAP)
    interval_vwap: Optional[float]     # cum_vwap (market VWAP = benchmark)
    tracking_error_bps: Optional[float]
    volume_pct_interval: Optional[float]  # % of interval traded volume
    time_series: list[dict] = field(default_factory=list)


@dataclass
class TcaOrderSummary:
    """TCA summary for a single order (may contain multiple routes).

    Deprecated: 新 /api/tca/analyze 返回扁平路由列表 (TcaRouteSummary)，本类型保留仅
    用于兼容旧归档代码与历史序列化数据。

    2026-09-16 收敛：本类型**已不再**由 ``platform_data.contracts`` 包顶层 re-export
    （双仓库 AST 核查 + 数据根归档取证确认零消费者）；定义保留，观察期结束后再评估删除。
    需要时按显式子模块路径导入::

        from platform_data.contracts.tca_contracts import TcaOrderSummary
    """
    order_id: str
    order_as_of_date: str
    equ_ticker: Optional[str]
    side: Optional[str]
    algo: Optional[str]
    start_time: Optional[str]
    end_time: Optional[str]
    fill_pct: Optional[float]
    exec_price: Optional[float]
    interval_vwap: Optional[float]
    tracking_error_bps: Optional[float]
    volume_pct_interval: Optional[float]
    volume_pct_adv5: Optional[float]
    volume_pct_adv20: Optional[float]
    daily_volatility: Optional[float]
    intraday_volatility: Optional[float]
    price_movement_pct: Optional[float]
    data_quality_warning: bool = False
    routes: list[TcaRouteDetail] = field(default_factory=list)


@dataclass
class TcaOrderAggregate:
    """Order 级 TCA 汇总（由 route 值按聚合策略合并，003-tca-core-benchmarks）。

    聚合规则（详见 docs/archive/2026-09-16/003-tca-core-benchmarks/plan.md §3.2）:
    - 货币成本 (delay/trading/opportunity/wagner_is): SUM
    - 价格基准 (p_arrival/p_decision/p_close): 最早 route 取值
    - bps 绩效 (arrival/close/temp/perm_impact): 成交额加权平均
    - 完成率 (fill_pct): Σfill / Σroute_shares × 100
    - 参与率 (par_rate): 组内各 route 的最大 par_rate（不可求和）
    - 风险 (cost_stddev/p95/cvar): 各 route 独立，order 取 max（保守）
    - 时点 (order_duration_sec): min(route_as_of) → max(last_fill)
    - 执行速率: Σfill / (duration/60)
    """
    OrderId: str
    order_as_of_date: str
    equ_ticker: Optional[str]
    Exchange: Optional[str]
    Side: Optional[str]
    Broker: Optional[str]
    algo: Optional[str]
    TraderName: Optional[str]
    route_count: int
    fill_count: Optional[int] = None
    # 货币成本（SUM）
    delay_cost: Optional[float] = None
    trading_cost: Optional[float] = None
    opportunity_cost: Optional[float] = None
    wagner_is: Optional[float] = None
    # 价格基准（最早 route）
    p_arrival: Optional[float] = None
    p_decision: Optional[float] = None
    p_close: Optional[float] = None
    # bps 绩效（成交额加权）
    arrival_cost_bps: Optional[float] = None
    close_cost_bps: Optional[float] = None
    wagner_is_bps: Optional[float] = None
    temp_impact_5min_bps: Optional[float] = None
    temp_impact_10min_bps: Optional[float] = None
    temp_impact_30min_bps: Optional[float] = None
    perm_impact_bps: Optional[float] = None
    # 完成率 / 参与率
    fill: Optional[float] = None
    route_shares: Optional[float] = None
    # 完成率百分比（0-100）：Σfill / ΣRouteShares × 100（订单级唯一完成率口径）
    fill_pct: Optional[float] = None
    # 参与率（0-1 小数）：组内各 route 的最大 par_rate；多路由不可求和
    par_rate: Optional[float] = None
    # 风险（order 取 max，保守）
    cost_stddev: Optional[float] = None
    cost_p95: Optional[float] = None
    cost_cvar: Optional[float] = None
    # 时点 / 速率
    order_duration_sec: Optional[float] = None
    exec_rate_shares_per_min: Optional[float] = None
    # 附加
    recovery_truncated: Optional[int] = None


@dataclass
class TcaReport:
    """Full TCA report for a set of filtered orders.

    orders 字段现在为路由级扁平列表 (TcaRouteSummary)，每个元素对应一条
    独立路由；旧的订单嵌套结构 (TcaOrderSummary) 已弃用。
    """
    filters: dict
    total_orders: int
    offset: int
    limit: int
    orders: list[TcaRouteSummary]
    generated_at: str = field(
        default_factory=lambda: datetime.now().isoformat()
    )
    data_source_warning: Optional[str] = None



@dataclass
class ScorecardFilters:
    """Filter specification for a broker/strategy scorecard query."""
    cohort: str = "intent_family"
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    # 与 TcaFilters 同口径：单值 / 逗号串 / 序列均可（多值 → IN）
    broker: Optional[str | list[str]] = None
    algo: Optional[str | list[str]] = None
    symbol: Optional[str | list[str]] = None
    exchange: Optional[str | list[str]] = None  # Report 市场作用域（与报告主体同口径）
    order_ids: Optional[list[str]] = None
    min_sample_size: int = 10
    max_orders: int = 2000


@dataclass
class ScorecardCohortMetrics:
    """Aggregated TCA metrics for a single cohort."""
    cohort_key: str
    cohort_label: str
    sample_size: int
    order_count: int
    avg_tracking_error_bps: Optional[float]
    median_tracking_error_bps: Optional[float]
    p95_tracking_error_bps: Optional[float]
    stddev_tracking_error_bps: Optional[float]
    avg_fill_pct: Optional[float]
    avg_volume_pct_interval: Optional[float]
    avg_volume_pct_adv20: Optional[float]
    avg_daily_volatility: Optional[float]
    # 真实日内波动率列当前不在 tca_route_summary；保留字段并显式置 None
    avg_intraday_volatility: Optional[float]
    # 代理量：cohort 内 |pnl_vwap_continuous| 均值（bps），不再冒充波动率
    avg_abs_pnl_vwap_continuous_bps: Optional[float] = None
    avg_price_movement_pct: Optional[float] = None
    # 每指标样本覆盖：{metric: {n_used, n_total, pct}}
    metric_coverage: dict[str, dict[str, Any]] = field(default_factory=dict)
    data_quality_ratio: float = 0.0
    sample_size_warning: bool = False
    anomaly_flags: list[str] = field(default_factory=list)
    # 212（DL-19）：intent_family cohort 的附加披露；其它 cohort 留空
    intent_source: str = ""
    algo_family: str = ""


@dataclass
class ScorecardReport:
    """Full scorecard output for a cohort dimension."""
    filters: dict
    cohort: str
    min_sample_size: int
    total_orders_considered: int
    total_orders_capped: bool = False
    cohorts: list[ScorecardCohortMetrics] = field(default_factory=list)
    generated_at: str = field(default_factory=lambda: datetime.now().isoformat())
    data_source_warning: Optional[str] = None
