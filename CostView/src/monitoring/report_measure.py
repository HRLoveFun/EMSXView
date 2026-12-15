"""报告共享口径层 — 作用域 / 成交额加权 / 样本覆盖 / 订单级聚合 / 金额回退的唯一实现源。

与 ``report_spec.py`` 的分工：``report_spec`` 是口径**声明**（脚注与测试断言的事实源），
本模块是口径**实现**（SQL 片段与聚合规则的唯一来源）。``report_aggregator`` /
``anomaly_query`` / ``metric_coverage`` / ``bdib_health`` 一律引用此处，禁止各自重写
同类表达式 —— 历史缺陷的根因正是「同一契约两处实现，只有一处演进」：

- 多值过滤：聚合器按 ``IN`` 匹配、异常查询按 ``=`` 匹配 → 前端多选时异常清单静默清空；
- 作用域：覆盖率按 BDIB 白名单、KPI / 异常按全量 → 同一报告内数字不可对账；
- 订单参与率：异常按维度过滤后的行求和、一致性探针按全量 → 过滤视图下探针失效；
- 金额回退：小计价单位与 fx 兜底在多处硬编码，新增币种需多点同步。

契约要点：
1. **作用域**：默认 = BDIB 白名单（``Config.BDIB_EXCHANGE``）内全量；用户显式指定
   exchange 时为用户口径，白名单外的选择记入 ``out_of_scope`` 由报告显式披露。
2. **加权**：权重恒为 ``fill × p_avg``（成交额口径），与「总成交金额」同源；
   加权均值必须同时披露样本覆盖与权重覆盖（条数覆盖 90% ≠ 权重覆盖 90%）。
3. **订单级聚合**：按 ``(OrderId, order_as_of_date, Exchange)`` 求和，且只受报告期与
   作用域约束、不受 broker / algo / symbol 维度过滤影响。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, NamedTuple, Optional, Sequence

from data_access.config import Config

# ── 1. 作用域（BDIB 白名单 / 用户指定市场）─────────────────────────────────

#: 作用域模式：白名单内全量（默认口径）
WHITELIST_MODE = "bdib_whitelist"
#: 作用域模式：用户显式指定市场
USER_MODE = "user_exchange_filter"

#: 样本（权重）覆盖率提示阈值（%）：低于该值在报告中标注「结论仅供参考」
SAMPLE_COVERAGE_MIN_PCT = 90.0


def bdib_whitelist() -> tuple[str, ...]:
    """BDIB 白名单交易所（大写、去空、去重、升序）。

    ``Config.BDIB_EXCHANGE`` 为唯一真相源，白名单外市场（CN/BZ 等）本就不拉取
    BDIB 行情，其指标必然为 NULL，计入任何分母都会造成口径失真。
    """
    return tuple(sorted({
        str(ex).strip().upper() for ex in Config.BDIB_EXCHANGE if str(ex).strip()
    }))


def split_values(raw: Optional[str | list[str] | tuple[str, ...]]) -> tuple[str, ...]:
    """多值解析：None/空 → ``()``；保序去重（供 IN 匹配统一使用）。

    同时接受逗号分隔字符串与序列：共用筛选面板对同一字段统一用数组承载，
    Report / Trader / Brief 侧历史上传逗号串，两种形态必须落到同一口径。
    """
    if not raw:
        return ()
    items = raw.split(",") if isinstance(raw, str) else raw
    seen: dict[str, None] = {}
    for item in items:
        value = str(item).strip()
        if value:
            seen.setdefault(value, None)
    return tuple(seen)


@dataclass(frozen=True)
class ReportScope:
    """报告作用域：默认 = BDIB 白名单内全量；用户指定 exchange 时 = 用户口径。"""

    mode: str
    exchanges: tuple[str, ...]
    #: 用户口径下被选中、但不在白名单内的市场（需在报告中显式提示）
    out_of_scope: tuple[str, ...] = ()

    @property
    def is_whitelist(self) -> bool:
        """是否为默认的白名单口径。"""
        return self.mode == WHITELIST_MODE

    def describe(self) -> str:
        """报告头展示用的作用域文案。"""
        if self.is_whitelist:
            return f"BDIB 白名单内 {len(self.exchanges)} 个市场"
        return "用户指定市场 " + ", ".join(self.exchanges)

    def to_payload(self) -> dict[str, Any]:
        """供 ``report["filters"]["scope"]`` 落库（渲染与前端消费）。"""
        return {
            "mode": self.mode,
            "exchanges": list(self.exchanges),
            "out_of_scope": list(self.out_of_scope),
            "label": self.describe(),
        }


def resolve_scope(exchange: Optional[str]) -> ReportScope:
    """解析报告作用域：用户给出 exchange → 用户口径；否则 → BDIB 白名单口径。

    白名单外市场被用户显式选中时记入 ``out_of_scope``：此前该情形下覆盖率与
    异常清单会静默剔除这些市场，用户无法察觉数字被口径截断。
    """
    values = split_values(exchange)
    if not values:
        return ReportScope(mode=WHITELIST_MODE, exchanges=bdib_whitelist())
    # 大写归一后再去重（'US, us' → 单值），避免 IN 子句与 describe() 出现重复市场
    normalized = tuple(dict.fromkeys(str(v).upper() for v in values))
    whitelist = set(bdib_whitelist())
    outside = tuple(v for v in normalized if v not in whitelist)
    return ReportScope(mode=USER_MODE, exchanges=normalized, out_of_scope=outside)


def scope_condition(
    scope: ReportScope, column: str = "Exchange",
) -> tuple[str, list[Any]]:
    """作用域 WHERE 片段与参数（大小写不敏感，与白名单大写归一一致）。

    空集合 → 返回 ``("", [])``（不过滤，兼容无白名单配置的场景）。
    """
    if not scope.exchanges:
        return "", []
    placeholders = ", ".join(["?"] * len(scope.exchanges))
    return f"UPPER({column}) IN ({placeholders})", list(scope.exchanges)


def dimension_condition(
    column: str, raw: Optional[str | list[str] | tuple[str, ...]],
) -> tuple[str, list[Any]]:
    """维度过滤片段与参数：多值 → ``IN``；单值等价 ``=``；空 → 不过滤。

    聚合器、异常查询与 TCA 查询共用本函数，避免「一处支持多选、另一处只支持单值」
    导致前端多选过滤器下异常清单静默为空。raw 同时接受逗号串与序列。
    """
    values = split_values(raw)
    if not values:
        return "", []
    placeholders = ", ".join(["?"] * len(values))
    return f"{column} IN ({placeholders})", list(values)


# ── 1.5 买卖方向归一（B/S 与 BUY/SELL 等价）──────────────────────────────

#: 方向桶（报告层统一口径）：买 / 卖 / 其他（含 NULL 与未知值）
SIDE_BUY = "BUY"
SIDE_SELL = "SELL"
SIDE_OTHER = "OTHER"
SIDE_BUCKETS: tuple[str, ...] = (SIDE_BUY, SIDE_SELL, SIDE_OTHER)

_SIDE_BUY_TOKENS: tuple[str, ...] = ("B", "BUY")
_SIDE_SELL_TOKENS: tuple[str, ...] = ("S", "SELL")


def normalize_side(value: Any) -> str:
    """``B`` / ``S`` / ``BUY`` / ``SELL`` → ``BUY`` / ``SELL``；其余（含 NULL）→ ``OTHER``。

    上游 EMSX 实测 Side 为 ``B`` / ``S``，旧数据/接口可能为 ``BUY`` / ``SELL``；
    报告层与 Brief 保持同一归一，避免把同方向拆成两条互不可见的桶。
    """
    text = str(value or "").strip().upper()
    if text in _SIDE_BUY_TOKENS:
        return SIDE_BUY
    if text in _SIDE_SELL_TOKENS:
        return SIDE_SELL
    return SIDE_OTHER


def side_case_sql(column: str = "Side") -> str:
    """方向归一 SQL 表达式（唯一实现，与 ``normalize_side`` 同语义）。

    ``column`` 仅接受内部列名常量，调用方不得拼接用户输入。
    """
    normalized = f"UPPER(TRIM(COALESCE({column}, '')))"
    return (
        f"CASE WHEN {normalized} IN ('B', 'BUY') THEN '{SIDE_BUY}' "
        f"WHEN {normalized} IN ('S', 'SELL') THEN '{SIDE_SELL}' "
        f"ELSE '{SIDE_OTHER}' END"
    )


# ── 2. 成交额加权与样本（权重）覆盖 ────────────────────────────────────────

#: 需披露「样本 / 权重覆盖」的加权指标（KPI 卡 + 附加 KPI + 冲击分解表 + PWP 曲线）
WEIGHTED_METRICS: tuple[str, ...] = (
    "pnl_vwap", "par_rate", "RPM",
    "arrival_cost_bps", "wagner_is_bps",
    "cost_stddev", "cost_cvar", "cost_p95",
    "temp_impact_5min_bps", "temp_impact_10min_bps", "temp_impact_30min_bps",
    "perm_impact_bps", "close_cost_bps",
    # D5：PWP 五档纳入加权体系（此前等权 AVG 与加权 KPI 不可对账）
    "pwp_5", "pwp_10", "pwp_15", "pwp_20", "pwp_25",
)

#: 加权权重表达式（与「总成交金额」同源；report_spec 的 weight_expression 即此串）
WEIGHT_EXPRESSION = "fill * p_avg"


def completion_sql(
    fill_col: str = "fill", shares_col: str = "RouteShares",
) -> str:
    """完成率 SQL 片段（0-1 小数；订单/组合层唯一实现）。

    列名仅接受内部白名单常量，调用方不得拼接用户输入。
    """
    return f"CASE WHEN {shares_col} > 0 THEN {fill_col} * 1.0 / {shares_col} END"


#: 完成率 SQL 片段（route 明细层列名）
COMPLETION_SQL = completion_sql()


def completion_ratio(fill: Any, route_shares: Any) -> Optional[float]:
    """完成率（0-1 小数）：fill / RouteShares；委托股数缺失或 ≤0 时返回 None。

    Python 聚合与 SQL 片段（``COMPLETION_SQL``）同口径；调用方不得再各写一份。
    """
    try:
        f = float(fill) if fill is not None else 0.0
        s = float(route_shares) if route_shares is not None else 0.0
    except (TypeError, ValueError):
        return None
    return (f / s) if s > 0 else None


def completion_pct(fill: Any, route_shares: Any) -> Optional[float]:
    """完成率百分比（0-100），供订单级 ``fill_pct`` 字段使用。"""
    ratio = completion_ratio(fill, route_shares)
    return ratio * 100.0 if ratio is not None else None


def weighted_mean(
    values: Sequence[Optional[float]],
    weights: Sequence[Optional[float]],
) -> Optional[float]:
    """加权均值（Python 侧唯一实现）：跳过空值与 ≤0 权重；分母为 0 返回 None。

    与 SQL 的 ``weighted_avg_sql`` 同口径（权重由调用方传入，通常为 fill×p_avg）。
    """
    numerator = 0.0
    denominator = 0.0
    for value, weight in zip(values, weights):
        if value is None or weight is None:
            continue
        try:
            v = float(value)
            w = float(weight)
        except (TypeError, ValueError):
            continue
        if w <= 0:
            continue
        numerator += v * w
        denominator += w
    return (numerator / denominator) if denominator > 0 else None


def weight_cond(metric: str) -> str:
    """加权均值中单条路由的纳入条件（指标 / fill / p_avg 三者齐备）。"""
    return f"{metric} IS NOT NULL AND fill IS NOT NULL AND p_avg IS NOT NULL"


def weighted_avg_sql(metric: str, condition: Optional[str] = None) -> str:
    """成交额加权均值 SQL 片段（唯一实现；metric 为内部白名单值，无注入风险）。

    ``condition`` 为可选的附加行条件（如 ``Side`` 方向桶），与指标/权重条件取交集；
    SUM 在无命中行时返回 NULL，与「不可得」语义一致。
    """
    cond = weight_cond(metric)
    if condition:
        cond = f"({cond}) AND ({condition})"
    return (
        f"SUM(CASE WHEN {cond} THEN {metric} * {WEIGHT_EXPRESSION} END) / "
        f"NULLIF(SUM(CASE WHEN {cond} THEN {WEIGHT_EXPRESSION} END), 0)"
    )


def weight_coverage_select(metrics: Sequence[str]) -> str:
    """批量产出「样本量 + 权重覆盖」SELECT 片段（列序固定，供索引化解析）。

    列序：``n_total``、``total_weight``，随后每指标依次 ``n_used_i``、``used_weight_i``。
    分母 ``total_weight`` 为「可加权路由」（fill 与 p_avg 均非 NULL）的成交额合计，
    即加权均值自身的分母上限 —— 权重覆盖率 = ``used_weight / total_weight``。
    """
    columns = [
        "COUNT(*) AS n_total",
        f"SUM(CASE WHEN fill IS NOT NULL AND p_avg IS NOT NULL "
        f"THEN {WEIGHT_EXPRESSION} ELSE 0 END) AS total_weight",
    ]
    for index, metric in enumerate(metrics):
        cond = weight_cond(metric)
        columns.append(f"SUM(CASE WHEN {cond} THEN 1 ELSE 0 END) AS n_used_{index}")
        columns.append(
            f"SUM(CASE WHEN {cond} THEN {WEIGHT_EXPRESSION} ELSE 0 END) "
            f"AS used_weight_{index}"
        )
    return ", ".join(columns)


def weight_coverage_entry(
    n_used: int, n_total: int, used_weight: float, total_weight: float,
) -> dict[str, Any]:
    """组装单指标覆盖条目（含「结论仅供参考」判定，渲染层直接消费）。"""
    sample_pct = round(n_used / n_total * 100.0, 2) if n_total else None
    weight_pct = round(used_weight / total_weight * 100.0, 2) if total_weight else None
    measured = [pct for pct in (sample_pct, weight_pct) if pct is not None]
    return {
        "n_used": n_used,
        "n_total": n_total,
        "sample_pct": sample_pct,
        "used_weight": used_weight,
        "total_weight": total_weight,
        "weight_pct": weight_pct,
        "insufficient": bool(measured) and min(measured) < SAMPLE_COVERAGE_MIN_PCT,
    }


# ── 3. 订单级聚合（唯一实现；只受报告期与作用域约束）───────────────────────

#: 订单参与率聚合键：跨市场求和无物理意义，故按交易所分组
ORDER_PAR_GROUP_COLUMNS: str = "OrderId, order_as_of_date, Exchange"


def _order_group_sql(
    columns: str, metrics: str, where: str, *, alias: Optional[str] = None,
) -> str:
    """订单级分组聚合 SQL 外壳（分组键 + 指标列 + 可选派生表别名）。

    ``where`` 只应含报告期与作用域，禁止含维度过滤；作为派生表使用时必须传
    ``alias``（SQLite 要求派生表有别名）。两个订单级聚合（参与率 / 委托股数）
    共用此外壳，避免各自重写 FROM / GROUP BY / 别名处理。
    """
    sql = (
        f"SELECT {columns}, {metrics} "
        f"FROM {Config.TCA_ROUTE_SUMMARY_TABLE} WHERE {where} "
        f"GROUP BY {columns}"
    )
    return f"({sql}) AS {alias}" if alias else sql


def order_par_aggregate_sql(where: str, *, alias: Optional[str] = None) -> str:
    """订单参与率聚合 SQL（``where`` 只应含报告期与作用域，禁止含维度过滤）。

    输出 ``par_sum`` / ``route_count`` / ``max_par_rate`` 三列：

    - ``par_sum`` 仅对**单路由组**可解释（= 该路由自身参与率）；
    - 多路由组各路由共享同一市场成交量分母，求和不可加总（F2），判定改用
      ``max_par_rate``，``par_sum`` 仅保留供展示/追溯。

    异常明细与覆盖率一致性探针共用本定义，保证「同一订单参与率」两处可对账。
    """
    metrics = (
        "SUM(par_rate) AS par_sum, COUNT(*) AS route_count, "
        "MAX(par_rate) AS max_par_rate"
    )
    return _order_group_sql(
        ORDER_PAR_GROUP_COLUMNS, metrics, where, alias=alias,
    )


def order_par_key(order_id: Any, date: Any, exchange: Any) -> tuple[str, str, str]:
    """订单级聚合键（字段顺序与 ``ORDER_PAR_GROUP_COLUMNS`` 一致）。"""
    return (str(order_id or ""), str(date or ""), str(exchange or ""))


#: 订单级「委托股数一致性」容差（§4.12 ``amount_qty_mismatch``）：0.5%。
#: 比的是 ``ΣAmount`` 与 ``ΣRouteShares``（**股数 vs 股数**），与成交金额无关 ——
#: F1 已确认 Amount 是委托股数，把它与 fill×p_avg 对比会恒误报 99.94%，不属缺陷信号。
#: 交易员视图 ``trader_query._QUALITY_SQL`` 的 ``flag_amount_mismatch`` 与本探针同界，
#: 两处改动须同步（本常量为报告层的唯一实现源）。
ORDER_AMOUNT_QTY_TOLERANCE: float = 0.005


def order_amount_qty_aggregate_sql(where: str, *, alias: Optional[str] = None) -> str:
    """订单级委托股数聚合 SQL（``where`` 只应含报告期与作用域，禁止含维度过滤）。

    输出 ``amount_shares`` / ``route_shares`` / ``qty_mismatch`` 三列：``amount_shares``
    为订单级委托股数（各路由 Amount 求和，与 ``trader_query._agg_select`` 同口径），
    ``route_shares`` 为委托股数合计，``qty_mismatch`` 为 1 表示两者偏差超容差 ——
    委托股数在路由间分配不一致，属数量口径矛盾（影响完成率分母）。

    作为派生表使用时传 ``alias``（SQLite 要求派生表有别名），否则返回裸 SELECT。
    """
    tolerance = ORDER_AMOUNT_QTY_TOLERANCE
    metrics = (
        "SUM(Amount) AS amount_shares, SUM(RouteShares) AS route_shares, "
        "CASE WHEN SUM(Amount) IS NOT NULL AND SUM(RouteShares) IS NOT NULL "
        f"AND ABS(SUM(Amount) - SUM(RouteShares)) > {tolerance} "
        "* MAX(ABS(SUM(Amount)), 1.0) THEN 1 ELSE 0 END AS qty_mismatch"
    )
    return _order_group_sql(
        "OrderId, order_as_of_date", metrics, where, alias=alias,
    )


#: 单条路由参与率越界线（par_suspect 起点，100%）。
#: 异常规则 ``DEFAULT_THRESHOLDS["order_par_single_gt100"]`` / ``route_par_extreme``
#: 与覆盖率一致性探针共同引用本常量 —— 唯一实现源（F2：不再以组内求和判定）。
ORDER_PAR_SUSPECT_RATE: float = 1.0

#: 路由参与率极端值（critical 档，1000% = 市场成交量的 10 倍，疑重复记账 / 分母失真）。
#: 单路由与多路由（取组内最大路由参与率）共用同一条线。
ORDER_PAR_CRITICAL_RATE: float = 10.0


# ── 3.5 异常明细下限门槛的豁免（严重未完成必须可见）────────────────────────

#: 豁免笔数 / 金额下限的规则键（fill_pct = 完成率规则）
FLOOR_EXEMPT_RULE: str = "fill_pct"
#: 触发豁免的严重度档（critical = 严重未完成，含零成交）
FLOOR_EXEMPT_SEVERITY: str = "critical"


def is_floor_exempt(hits: Sequence[dict[str, Any]]) -> bool:
    """命中列表是否含「豁免下限」的严重档。

    该档的目标样本恰是低完成率路由（含完全未执行），用笔数 / 金额下限过滤会把最严重
    的情形整体剔除，故必须豁免；口径声明见 ``report_spec.anomaly_floor_exempt``，
    两者由测试断言一致（改规则名时声明层不会静默脱钩）。
    """
    return any(
        hit.get("key") == FLOOR_EXEMPT_RULE
        and hit.get("severity") == FLOOR_EXEMPT_SEVERITY
        for hit in hits
    )


# ── 4. 金额换算与价格回退 ──────────────────────────────────────────────────

#: 小计价单位货币 → 汇率折算系数（Bloomberg 以最小计价单位报价，需再乘系数）
MINOR_UNIT_FACTORS: dict[str, float] = {"GBp": 0.01, "ILs": 0.01, "ZAr": 0.01}

#: 未成交金额的价格回退链（p_avg 缺失时用可比价格，避免该路由贡献 NULL）
UNFILLED_PRICE_FALLBACKS: tuple[str, ...] = (
    "p_avg", "p_arrival", "p_decision", "p_close",
)


def minor_unit_expr(column: str = "Currency") -> str:
    """小计价单位修正表达式（单一真相源；新增币种只改 ``MINOR_UNIT_FACTORS``）。"""
    cases = " ".join(
        f"WHEN {column} = '{ccy}' THEN {factor}"
        for ccy, factor in MINOR_UNIT_FACTORS.items()
    )
    return f"CASE {cases} ELSE 1.0 END"


def usd_fx_expr(effective_rate: str, currency_column: str = "Currency") -> str:
    """USD 换算因子：有效汇率 × 小计价单位修正；USD/未知币种缺汇率按 1.0 兜底。

    非 USD 且无有效汇率 → NULL（该路由贡献为 NULL，SUM 忽略：不虚高、亦不整体置空）。
    """
    minor = minor_unit_expr(currency_column)
    return (
        f"CASE WHEN {effective_rate} IS NOT NULL THEN {effective_rate} * ({minor}) "
        f"WHEN {currency_column} IS NULL OR {currency_column} = 'USD' THEN 1.0 "
        f"ELSE NULL END"
    )


def fbfx_cte(*, prefix_id_columns: bool = False) -> str:
    """fill_bdib 汇率回填 CTE（替代临时表，兼容 READ 只读事务）。

    按 ``(OrderId, RouteId, order_as_of_date)`` 以 ``fill_volume`` 加权聚合 fx_rate，
    用于回填 ``tca_route_summary`` 缺失的 fx_rate。这是该换算口径的**唯一实现**：
    2026-09-15 前 ``report_aggregator`` / ``bdib_health`` / ``anomaly_query`` 各持
    一份拷贝（历史上已多次只改其中一处），此处收敛成单一函数。

    ``prefix_id_columns=True`` 时 id 列输出 ``fxf_oid`` / ``fxf_rid``——用于主查询
    SELECT 列表未加表别名限定的场景，避免 CTE 与主表同名列产生歧义。

    ⚠ **双形态是有意设计，不是冗余，禁止合并为单一形态**：
    - ``prefix_id_columns=False``（裸列名）：``report_aggregator`` / ``bdib_health``
      ——两处主查询均以表别名（或全表名）限定列，裸名无歧义；
    - ``prefix_id_columns=True``（``fxf_oid`` / ``fxf_rid`` 前缀）：仅
      ``anomaly_query``——其主查询 SELECT 列表未加表别名限定，若改用裸列名，
      SQLite 会因 ``OrderId`` / ``RouteId`` 同时存在于 CTE 与主表而抛
      "ambiguous column name"（或在更宽松的引擎里静默错绑）。
    两形态的 SQL 字面量已与 2026-09-15 收敛前的三份原始拷贝逐字节等价（含
    ``fxf_oad`` 两形态共用的别名）。

    参数约定：CTE 内的 ``BETWEEN ? AND ?`` 复用查询的前两个日期参数，调用方须把
    ``[start_date, end_date]`` 前置到参数列表最前（三处调用方共用此约定）。
    """
    select_expr = (
        "SELECT OrderId AS fxf_oid, RouteId AS fxf_rid, "
        "order_as_of_date AS fxf_oad, "
        if prefix_id_columns
        else "SELECT OrderId, RouteId, order_as_of_date AS fxf_oad, "
    )
    return (
        "WITH _fbfx AS ("
        + select_expr
        + "SUM(fill_volume * fx_rate) / NULLIF(SUM(fill_volume), 0) AS fb_fx "
        "FROM fill_bdib WHERE fx_rate IS NOT NULL "
        "AND order_as_of_date BETWEEN ? AND ? "
        "GROUP BY OrderId, RouteId, order_as_of_date) "
    )


def unfilled_price_expr(available: Sequence[str]) -> Optional[str]:
    """未成交金额的价格回退表达式（按 ``UNFILLED_PRICE_FALLBACKS`` 保序取可用列）。

    可用列全缺（旧 schema）时返回 ``None``，调用方据此降级为不计算。
    """
    columns = [col for col in UNFILLED_PRICE_FALLBACKS if col in set(available)]
    if not columns:
        return None
    if len(columns) == 1:
        return columns[0]
    return "COALESCE(" + ", ".join(columns) + ")"


def unfilled_notional_expr(price_expr: str, fx_expr: str, *, usd: bool) -> str:
    """未成交金额缺口表达式：正缺口计入，零成交路由不再因 p_avg 缺失被跳过。

    - 缺口 = ``RouteShares − COALESCE(fill, 0)``（fill 为 NULL 视作零成交）；
    - 价格缺失（回退链全空）时该路由贡献 NULL（不虚高、不虚低）；
    - ``usd=False`` 或 ``fx_expr`` 为空时按本币口径计算。
    """
    gap = "COALESCE(fill, 0)"
    amount = f"(RouteShares - {gap}) * ({price_expr})"
    if usd and fx_expr:
        amount = f"{amount} * ({fx_expr})"
    return f"SUM(CASE WHEN RouteShares > {gap} THEN {amount} ELSE 0 END)"


def unfilled_unpriced_expr(price_expr: str) -> str:
    """因价格回退链全空而无法计入缺口的路由数（披露剩余低估规模）。"""
    gap = "COALESCE(fill, 0)"
    return (
        f"SUM(CASE WHEN RouteShares > {gap} AND ({price_expr}) IS NULL "
        f"THEN 1 ELSE 0 END)"
    )


def zero_fill_count_expr() -> str:
    """零成交路由数（fill 为 0/NULL 且有委托股数）。"""
    return (
        "SUM(CASE WHEN COALESCE(fill, 0) = 0 AND RouteShares > 0 THEN 1 ELSE 0 END)"
    )


def zero_fill_notional_expr(price_expr: str, fx_expr: str, *, usd: bool) -> str:
    """零成交路由的委托金额（完全未执行的机会成本规模）。

    「未成交金额缺口」只统计部分成交路由的正缺口，零成交路由若价格缺失会被
    整条跳过；本表达式单独度量「计划成交但一股未成」的规模，避免该情形隐身。
    """
    amount = f"RouteShares * ({price_expr})"
    if usd and fx_expr:
        amount = f"{amount} * ({fx_expr})"
    return (
        f"SUM(CASE WHEN COALESCE(fill, 0) = 0 AND RouteShares > 0 "
        f"THEN {amount} ELSE 0 END)"
    )


# ── 5. 聚合粒度与期间键（周度 / 月度聚合的唯一实现）──────────────────────────

#: 支持的聚合粒度；``day`` 为默认，保持既有按日产出不变
GRANULARITIES: tuple[str, ...] = ("day", "week", "month")

#: 默认粒度（既有全部报表口径均为按日）
DEFAULT_GRANULARITY: str = "day"

#: 期间键在聚合结果集中的统一别名（三种粒度共用同一列名，便于消费方统一引用）
PERIOD_KEY_ALIAS: str = "period_key"


def validate_granularity(granularity: Optional[str]) -> str:
    """校验并归一化粒度；空值取默认 ``day``，非法值抛 ``ValueError``。

    非法值**不静默降级**为 ``day``：静默降级会让调用方误以为拿到了周度结果，
    与「口径必须显式」的既有约定冲突（同作用域越界须显式告警的处置方式）。
    """
    if granularity is None or not str(granularity).strip():
        return DEFAULT_GRANULARITY
    normalized = str(granularity).strip().lower()
    if normalized not in GRANULARITIES:
        raise ValueError(
            f"不支持的粒度 {granularity!r}；可用值：{', '.join(GRANULARITIES)}"
        )
    return normalized


def iso_date_expr(column: str = "order_as_of_date") -> str:
    """``YYYYMMDD`` → ``YYYY-MM-DD``（SQLite 日期函数输入的唯一实现）。

    库内 ``order_as_of_date`` 恒为 8 位 ``YYYYMMDD``、无 NULL / 空串
    （实测 173,672 行全部 8 位，见 plan §3.1.0 Q1-2），故不做空值兜底。
    """
    return (
        f"substr({column}, 1, 4) || '-' || substr({column}, 5, 2) "
        f"|| '-' || substr({column}, 7, 2)"
    )


def iso_week_expr(column: str = "order_as_of_date") -> str:
    """ISO 8601 周键表达式（``YYYY-Www``）—— 纯 SQL 算术实现。

    为何不用 ``strftime('%G-%V')``：本环境 SQLite 3.45.3 不支持该格式符
    （返回 NULL）；``%Y-%W`` 亦不可用——它把跨年周拆成两个键
    （``2025-12-29`` → ``2025-52``、``2026-01-01`` → ``2026-00``），
    违背跨年归属要求。实测过程与裁定见 plan §3.1.0。

    实现原理（ISO 8601：W01 为含 1 月 4 日的那一周）：

    - ``monday``：当周周一（ISO 周起点）= ``date(d, '-6 days', 'weekday 1')``。
      先退 6 天保证落在上一周内，再推进到下一个周一；当天已是周一时
      ``weekday 1`` 不动，退回 6 天正好落在「上上周一 ~ 本周日」区间内。
    - ``iso_year``：该周周四所在年份 = ``strftime('%Y', monday, '+3 days')``。
    - ``w01_monday``：该 ISO 年 W01 的周一 = ``date(iso_year || '-01-04', '-6 days', 'weekday 1')``。
    - 周号 = ``(julianday(monday) − julianday(w01_monday)) / 7 + 1``；
      两侧同为周一，差值必为 7 的整数倍，``round()`` 吸收浮点误差。

    正确性验证：边界日期 73 个 + 真实库 194 个 distinct 交易日对照
    ``date.isocalendar()``，零不一致（plan §3.1.0）。
    """
    monday = f"date({iso_date_expr(column)}, '-6 days', 'weekday 1')"
    iso_year = f"strftime('%Y', {monday}, '+3 days')"
    w01_monday = f"date({iso_year} || '-01-04', '-6 days', 'weekday 1')"
    week_no = (
        f"CAST(round((julianday({monday}) - julianday({w01_monday})) / 7.0) "
        f"AS INTEGER) + 1"
    )
    return f"({iso_year} || '-W' || printf('%02d', {week_no}))"


def month_expr(column: str = "order_as_of_date") -> str:
    """自然月键表达式（``YYYY-MM``）。"""
    return f"substr({column}, 1, 4) || '-' || substr({column}, 5, 2)"


def period_key_expr(granularity: str, column: str = "order_as_of_date") -> str:
    """粒度 → 期间键 SQL 表达式（唯一实现，禁止消费方各自重写）。

    ``day`` 粒度**直接返回原始列名**（不做任何转换）：分组键的值与类型保持
    逐字节不变，避免「引入粒度参数」对既有按日产出产生隐性变更
    —— 这是 Checkpoint 1-B「按日产出等价」的实现基础。
    """
    normalized = validate_granularity(granularity)
    if normalized == "day":
        return column
    if normalized == "week":
        return iso_week_expr(column)
    return month_expr(column)


def period_key_select(granularity: str, column: str = "order_as_of_date") -> str:
    """期间键 SELECT 片段（统一别名 ``period_key``，供三种粒度的消费方共用）。"""
    return f"{period_key_expr(granularity, column)} AS {PERIOD_KEY_ALIAS}"


# ── 4. 全局可信度横幅（§4.12；四类检查的唯一声明源）────────────────────────


class CredibilityCheck(NamedTuple):
    """一类可信度检查的声明（``unit`` 为英文键，中文单位由渲染层映射）。"""

    id: str
    unit: str
    affected_kpis: tuple[str, ...]


#: 四类检查及其影响的 KPI（顺序即展示顺序）。
#: ``affected_kpis`` 只列被该类缺陷**污染**的指标，不含无关指标；触发项的并集
#: 即横幅的「影响 N 个 KPI」。
#: 第 4 类（逐笔质量）在报告层恒为「未检查」：它需要 processed_fills ↔ raw_fills
#: 跨库聚合与全量 Liquidity 占比，实测 30 天窗口分别 3.2s / 13.5s（2026-11-04，
#: D:\db），远超横幅预算；逐笔口径由 CostView → Trader Review 按当前页承载。
CREDIBILITY_CHECKS: tuple[CredibilityCheck, ...] = (
    CredibilityCheck("quantity", "routes", ("completion", "opportunity_cost")),
    CredibilityCheck(
        "participation", "orders", ("par_rate", "anomaly_orders"),
    ),
    CredibilityCheck(
        "cost_missing", "routes",
        ("arrival_cost_bps", "wagner_is_bps", "opportunity_cost"),
    ),
    CredibilityCheck(
        "fill_quality", "signals",
        ("passive_ratio", "peer_percentile", "release_delay"),
    ),
)
