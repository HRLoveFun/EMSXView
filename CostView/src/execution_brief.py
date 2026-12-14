"""执行简报聚合服务（230）。

面向「当天/上一交易日/最近数据日/每周/每月/每季/每年/自定义区间」的执行管理摘要：以 **订单** 为
主粒度，回答「这段时间执行了什么、完成得怎么样、成本在哪里、哪些单需要处理」。
与 ``trader_service``（订单复盘列表）和 ``report_aggregator``（期间 TCA 报告）
的分工：

- ``report_aggregator``：route 级、全台、审计与排名；
- ``trader_service``：order 级、分页明细、单笔复盘；
- 本模块：order 级、**聚合摘要**、按期间/维度切片的执行简报。

口径复用（禁止第二套实现）：
- 作用域/加权/金额回退：``monitoring.report_measure``；
- 订单级异常：``trader_metrics.compute_anomaly_summary`` +
  ``monitoring.anomaly_query`` 的同一套阈值引擎；
- 时间范围：``monitoring.time_range``（与报告/CLI 共用 last 预设解析）。

数据缺口（组合/账户、TIF、撤销状态、未成交原因、有效价差、显性费用）一律
在 payload 的 ``data_availability`` 中显式披露，不伪造、不静默省略。
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime
from typing import Any, Optional

from data_access.config import Config
from data_access.storage.connection import AccessTier, ConnectionManager

from . import brief_time
from . import trader_models as tmod
from . import trader_query as tq
from .monitoring import _common
from .monitoring import report_measure as rm
from .monitoring import time_range
from .monitoring.anomaly_query import (
    ThresholdRules,
    evaluate_metrics,
    order_rule_values,
)
from . import trader_metrics as tm

#: 简报口径版本（与报告/交易员视图同步演进）
BRIEF_SPEC_VERSION = "2026.11.27"

#: 期间展示文案
PERIOD_LABELS: dict[str, str] = {
    "today": "当天",
    "prev": "上一交易日",
    "day": "最近数据日",
    "trade_date": "指定交易日",
    "week": "每周",
    "month": "每月",
    "quarter": "每季",
    "year": "每年",
    "custom": "自定义区间",
}

#: 单例连接管理器（测试可整体替换；只读连接，mode=ro）
DEFAULT_MANAGER = ConnectionManager()

#: 维度筛选参数名 → tca_route_summary 列（与 trader_query 同语义：任一路由命中）
_DIMENSIONS: tuple[tuple[str, str], ...] = (
    ("trader", "TraderName"),
    ("ticker", "equ_ticker"),
    ("exchange", "Exchange"),
    ("side", "Side"),
    ("strategy_type", "StrategyType"),
    ("algo", "algo"),
    ("broker", "Broker"),
)

#: 方向取值归一：上游 EMSX 实测为 ``B`` / ``S``，API 与前端统一用 ``BUY`` / ``SELL``。
#: 筛选同时接受两套写法（任一别名命中即算命中），避免「界面选买入、库里是 B」静默空结果。
_SIDE_ALIASES: dict[str, tuple[str, ...]] = {
    "BUY": ("B", "BUY"),
    "B": ("B", "BUY"),
    "SELL": ("S", "SELL"),
    "S": ("S", "SELL"),
}


def _normalize_side(value: Any) -> Optional[str]:
    """``B`` / ``S`` / ``BUY`` / ``SELL`` → ``BUY`` / ``SELL``；未知值原样保留。"""
    if value is None:
        return None
    text = str(value).strip().upper()
    if text in ("B", "BUY"):
        return "BUY"
    if text in ("S", "SELL"):
        return "SELL"
    return str(value)


def _side_condition(values: Optional[tuple[str, ...]]) -> tuple[str, list[Any]]:
    """方向筛选 HAVING 片段：把 BUY/SELL 与 B/S 展开为同一组别名。"""
    if not values:
        return "", []
    tokens: list[str] = []
    for value in values:
        aliases = _SIDE_ALIASES.get(str(value).strip().upper(), (str(value),))
        for alias in aliases:
            if alias not in tokens:
                tokens.append(alias)
    marks = ", ".join(["?"] * len(tokens))
    return (
        f"SUM(CASE WHEN UPPER(r.Side) IN ({marks}) THEN 1 ELSE 0 END) > 0",
        list(tokens),
    )


#: 数据可得性声明（缺口必须可见，与 K1–K4 的处理方式一致）
DATA_AVAILABILITY: tuple[dict[str, str], ...] = (
    {
        "key": "portfolio",
        "label": "组合 / 账户维度",
        "status": "unavailable",
        "reason": "tca_route_summary 无 Portfolio / Account 列，需上游管道补字段",
    },
    {
        "key": "tif",
        "label": "TIF / 订单类型",
        "status": "unavailable",
        "reason": "汇总表无 TimeInForce 列；StrategyType/algo 已用于类型分布",
    },
    {
        "key": "order_status",
        "label": "撤销 / 拒单状态",
        "status": "unavailable",
        "reason": "TCA 汇总只含已路由订单；订单状态在 EMSX / 运营库，尚未接入",
    },
    {
        "key": "unfilled_reason",
        "label": "未成交原因分类",
        "status": "unavailable",
        "reason": "无订单状态与算法暂停事件；本简报不做无证据的事后推断",
    },
    {
        "key": "effective_spread",
        "label": "有效价差",
        "status": "unavailable",
        "reason": "无报价级数据（K2）；BDIB 价差代理不等同 effective spread",
    },
    {
        "key": "explicit_fees",
        "label": "显性费用 / 返佣 / 税费",
        "status": "unavailable",
        "reason": "价格偏离口径（K1），不含费用项",
    },
    {
        "key": "order_rule_coverage",
        "label": "订单级异常规则覆盖",
        "status": "partial",
        "reason": "订单级仅评估 pnl_vwap / 完成率 / overfill / ADV 参与率 4 条；"
                  "区间参与率、日内波动、价格移动见 Report → 异常路由明细",
    },
    {
        "key": "fx",
        "label": "USD 换算",
        "status": "partial",
        "reason": "非 USD 且缺汇率时该订单不计入 USD 合计（未换算条数随附披露）",
    },
)

#: 简报固定脚注
BRIEF_NOTES: tuple[str, ...] = (
    "委托金额 = Σ(RouteShares × 价格回退链 × 汇率)；成交金额 = Σ(fill × p_avg × 汇率)。",
    "成本符号沿用上游有符号口径：负 = 不利（跑输基准），正 = 有利。",
    "完成率 = Σfill / ΣRouteShares；完成分桶按订单级聚合后的完成率划分。",
    "多路由订单的交易员 / 方向 / 算法 / 券商 / 策略维度取成交股数最大路由（dominant route）。",
    "加权指标为成交额加权（fill × p_avg）；不可得显示「—」，不按 0 解读。",
    "机会成本沿用上游有符号原值；重点订单按绝对规模排序，不改变符号，也不套用 arrival/IS 的红绿语义。",
)


class DataNotReadyError(Exception):
    """期间内无 TCA 汇总（预设 last=day 且无数据等）→ 路由层 503。"""


# ── 期间与筛选解析 ─────────────────────────────────────────────────────────


def _normalize_markets(markets: Any) -> tuple[str, ...]:
    """市场代码归一（大写下划线），空值丢弃。"""
    return tuple(
        dict.fromkeys(
            str(code).strip().upper()
            for code in (markets or ())
            if str(code).strip()
        )
    )


def _markets_where(markets: Any) -> tuple[str, list[Any]]:
    codes = _normalize_markets(markets)
    if not codes:
        return "", []
    marks = ", ".join("?" for _ in codes)
    return f" WHERE UPPER(Exchange) IN ({marks})", list(codes)


def _markets_and(markets: Any) -> tuple[str, list[Any]]:
    """附加市场条件（用于已有 WHERE 的查询）。"""
    codes = _normalize_markets(markets)
    if not codes:
        return "", []
    marks = ", ".join("?" for _ in codes)
    return f" AND UPPER(Exchange) IN ({marks})", list(codes)


def _latest_formal_date(conn, markets: Any = ()) -> Optional[str]:
    """最近有正式数据的交易日；给定市场时只在该市场内取最大值。"""
    where, params = _markets_where(markets)
    try:
        row = conn.execute(
            f"SELECT MAX(order_as_of_date) FROM {Config.TCA_ROUTE_SUMMARY_TABLE}{where}",
            params,
        ).fetchone()
    except Exception:  # noqa: BLE001 - 表缺失等交由调用方按「无数据」处理
        return None
    return str(row[0]) if row and row[0] else None


def _available_range(conn, markets: Any = ()) -> Optional[dict[str, str]]:
    """正式库可用日期区间（用于空结果时提示「最近可用日」）。"""
    where, params = _markets_where(markets)
    try:
        row = conn.execute(
            f"SELECT MIN(order_as_of_date), MAX(order_as_of_date) "
            f"FROM {Config.TCA_ROUTE_SUMMARY_TABLE}{where}",
            params,
        ).fetchone()
    except Exception:  # noqa: BLE001
        return None
    if not row or not row[0] or not row[1]:
        return None
    return {"start": str(row[0]), "end": str(row[1])}


def latest_formal_date(markets: Any = ()) -> Optional[str]:
    """公开包装：按市场取最近正式数据日（用于路由的 auto 判定）。"""
    try:
        conn = DEFAULT_MANAGER.get_connection("fill_bdib", AccessTier.READ)
        try:
            return _latest_formal_date(conn, markets)
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - 数据源不可用时由调用方走 503
        return None


def formal_date_available(trade_date: Optional[str], markets: Any = ()) -> bool:
    """正式库是否已有目标交易日（按市场过滤，忽略维度筛选）。"""
    if not trade_date:
        return False
    market_clause, params = _markets_and(markets)
    try:
        conn = DEFAULT_MANAGER.get_connection("fill_bdib", AccessTier.READ)
        try:
            row = conn.execute(
                f"SELECT 1 FROM {Config.TCA_ROUTE_SUMMARY_TABLE} "
                f"WHERE order_as_of_date = ?{market_clause} LIMIT 1",
                [trade_date, *params],
            ).fetchone()
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - 表缺失/连接失败一律视为没有该日数据
        return False
    return row is not None


def available_formal_range(markets: Any = ()) -> Optional[dict[str, str]]:
    """公开包装：正式库可用日期区间（空结果时用于提示）。"""
    try:
        conn = DEFAULT_MANAGER.get_connection("fill_bdib", AccessTier.READ)
        try:
            return _available_range(conn, markets)
        finally:
            conn.close()
    except Exception:  # noqa: BLE001
        return None


def _resolve_period(
    conn,
    start_date: Optional[str],
    end_date: Optional[str],
    last: Optional[str],
    *,
    today: Optional[date] = None,
    markets: Any = (),
) -> time_range.TimeRange:
    """解析期间（与报告/CLI 共用 ``time_range``；last=day 需库内已有数据）。

    给定市场时 ``last=day`` 取该市场内的最近数据日，避免拿其它市场的
    更新日期当期间（会得到「这个日期该市场没有订单」的假 0 单）。
    """
    latest = _latest_formal_date(conn, markets) if _normalize_markets(markets) \
        else tq.query_latest_order_date(conn)
    try:
        return time_range.resolve_time_range(
            start_date, end_date, last, today=today, latest_data_date=latest,
        )
    except ValueError as exc:
        if "last day" in str(exc) or "无数据" in str(exc):
            raise DataNotReadyError(
                "tca_route_summary 无可用交易日（数据尚未生成）；"
                "数据更新维护的唯一写入方是独立仓库 EMSXDataPipeline。"
            ) from exc
        raise


def _parse_multi(raw: Optional[str]) -> Optional[tuple[str, ...]]:
    """逗号分隔多值 → 去空白去重元组（与交易员视图同一语义）。"""
    if not raw:
        return None
    values = tuple(dict.fromkeys(v.strip() for v in raw.split(",") if v.strip()))
    return values or None


def _filters(
    period: time_range.TimeRange,
    *,
    trader: Optional[str] = None,
    ticker: Optional[str] = None,
    exchange: Optional[str] = None,
    side: Optional[str] = None,
    strategy_type: Optional[str] = None,
    algo: Optional[str] = None,
    broker: Optional[str] = None,
) -> tmod.TraderFilters:
    """复用 ``TraderFilters`` 承载维度多值筛选（与交易员视图同语义）。"""
    return tmod.TraderFilters(
        start_date=period.start_date,
        end_date=period.end_date,
        trader=_parse_multi(trader),
        ticker=_parse_multi(ticker),
        exchange=_parse_multi(exchange),
        side=_parse_multi(side),
        strategy_type=_parse_multi(strategy_type),
        algo=_parse_multi(algo),
        broker=_parse_multi(broker),
    )


# ── SQL（订单级聚合 + USD 换算）────────────────────────────────────────────


def _fx_context(conn) -> tuple[str, str, str, list[Any]]:
    """返回 (CTE 前缀, LEFT JOIN, 有效汇率表达式, 需前置的参数)。

    换算规则的表达式本身来自 ``report_measure``（唯一实现）；本函数只决定
    「能否用 fill_bdib 回填汇率」。旧 schema 无 ``fx_rate`` 时不假装能换算：
    非 USD 订单的 USD 金额为 NULL，并在 payload 中披露未换算条数。
    """
    columns = _common.tca_summary_columns(conn)
    has_fx = "fx_rate" in columns
    # 回填需要 fill_bdib 同时具备三列；仅判表存在会把「表在但 schema 旧」误判为可回填，
    # 导致整条 SQL 失败而被降级成空简报（数字静默消失）。
    has_fill_bdib = (
        _common.table_exists(conn, "fill_bdib")
        and _common.has_column(conn, "fill_bdib", "fill_volume")
        and _common.has_column(conn, "fill_bdib", "fx_rate")
    )
    if has_fx and has_fill_bdib:
        effective = "COALESCE(r.fx_rate, _fbfx.fb_fx)"
        join = (
            " LEFT JOIN _fbfx"
            " ON _fbfx.OrderId = r.OrderId"
            " AND _fbfx.RouteId = r.RouteId"
            " AND _fbfx.fxf_oad = r.order_as_of_date"
        )
        return rm.fbfx_cte(), join, effective, []
    if has_fx:
        return "", "", "r.fx_rate", []
    # 无 fx 列：USD 按 1.0，其余币种 NULL（不虚高）；无 CTE 参数
    return "", "", "NULL", []


def _order_sql(conn, filters: tmod.TraderFilters) -> tuple[str, list[Any]]:
    """订单级聚合 SQL：一次扫描算出概览 / 成本 / 未成交所需列。"""
    columns = _common.tca_summary_columns(conn)
    price = rm.unfilled_price_expr(columns) or "NULL"
    cte, join, effective, _ = _fx_context(conn)
    fx = rm.usd_fx_expr(effective, "r.Currency")
    table = Config.TCA_ROUTE_SUMMARY_TABLE
    # side 走别名条件（B/S 与 BUY/SELL 等价），其余维度复用交易员视图的任一路由命中语义
    having, having_params = tq._dim_having(replace(filters, side=None))
    side_having, side_params = _side_condition(filters.side)
    if side_having:
        having = f"{having} AND {side_having}" if having else f" HAVING {side_having}"
        having_params = [*having_params, *side_params]

    # 维度头用 ROW_NUMBER 显式取「成交股数最大路由」（dominant route）：
    # 不用 SQLite 的裸列 + MAX() 语义 —— 本查询还有 MAX(par_rate) 等聚合，
    # 多个 max() 聚合时裸列可能来自任一极值行，会把交易员 / 算法头翻到其他路由。
    ranked = f"""
        _ranked AS (
            SELECT r.*, {fx} AS _fx,
                   ROW_NUMBER() OVER (
                       PARTITION BY r.OrderId, r.order_as_of_date
                       ORDER BY COALESCE(r.fill, -1) DESC, r.RouteId ASC
                   ) AS _rn
            FROM {table} r
            {join}
            WHERE r.order_as_of_date BETWEEN ? AND ?
        )
    """
    with_clause = (cte + ", " if cte else "WITH ") + ranked
    sql = f"""
        SELECT
            r.OrderId AS OrderId,
            r.order_as_of_date AS order_as_of_date,
            MAX(CASE WHEN r._rn = 1 THEN r.equ_ticker END) AS equ_ticker,
            MAX(CASE WHEN r._rn = 1 THEN r.Exchange END) AS exchange,
            MAX(CASE WHEN r._rn = 1 THEN r.Side END) AS side,
            MAX(CASE WHEN r._rn = 1 THEN r.StrategyType END) AS strategy_type,
            MAX(CASE WHEN r._rn = 1 THEN r.algo END) AS algo,
            MAX(CASE WHEN r._rn = 1 THEN r.Broker END) AS broker,
            MAX(CASE WHEN r._rn = 1 THEN r.TraderName END) AS trader_name,
            MAX(CASE WHEN r._rn = 1 THEN r.Currency END) AS currency,
            MAX(CASE WHEN r._rn = 1 THEN r.p_decision END) AS p_decision,
            MAX(CASE WHEN r._rn = 1 THEN r.p_arrival END) AS p_arrival,
            MAX(CASE WHEN r._rn = 1 THEN r.p_close END) AS p_close,
            MAX(CASE WHEN r._rn = 1 THEN r.LimitPrice END) AS limit_price,
            COUNT(*) AS route_count,
            COUNT(DISTINCT r.Side) AS n_side,
            COUNT(DISTINCT r.StrategyType) AS n_strategy,
            COUNT(DISTINCT r.algo) AS n_algo,
            COUNT(DISTINCT r.Broker) AS n_broker,
            COUNT(DISTINCT r.TraderName) AS n_trader,
            SUM(COALESCE(r.fill_count, 0)) AS fill_count,
            SUM(COALESCE(r.RouteShares, 0)) AS route_shares,
            SUM(COALESCE(r.fill, 0)) AS fill,
            SUM(r.Amount) AS amount_shares,
            SUM(r.opportunity_cost) AS opportunity_cost_local,
            SUM(r.delay_cost) AS delay_cost_local,
            SUM(r.trading_cost) AS trading_cost_local,
            SUM(r.wagner_is) AS wagner_is_local,
            MAX(r.par_rate) AS max_par_rate,
            MAX(r.order_duration_sec) AS order_duration_sec,
            {rm.weighted_avg_sql("arrival_cost_bps")} AS arrival_cost_bps,
            {rm.weighted_avg_sql("wagner_is_bps")} AS wagner_is_bps,
            {rm.weighted_avg_sql("pnl_vwap")} AS pnl_vwap,
            SUM(CASE WHEN r.fill IS NOT NULL AND r.p_avg IS NOT NULL
                     THEN r.fill * r.p_avg END) AS fill_notional_local,
            SUM(CASE WHEN r.fill IS NOT NULL AND r.p_avg IS NOT NULL
                     THEN r.fill * r.p_avg * r._fx END) AS fill_notional_usd,
            SUM(r.RouteShares * ({price})) AS order_notional_local,
            SUM(r.RouteShares * ({price}) * r._fx) AS order_notional_usd,
            SUM(CASE WHEN r.RouteShares > COALESCE(r.fill, 0)
                     THEN (r.RouteShares - COALESCE(r.fill, 0))
                          * ({price}) ELSE 0 END) AS unfilled_notional_local,
            SUM(CASE WHEN r.RouteShares > COALESCE(r.fill, 0)
                     THEN (r.RouteShares - COALESCE(r.fill, 0))
                          * ({price}) * r._fx ELSE 0 END) AS unfilled_notional_usd,
            SUM(CASE WHEN r.RouteShares > COALESCE(r.fill, 0)
                     THEN r.RouteShares - COALESCE(r.fill, 0) ELSE 0 END) AS unfilled_shares,
            SUM(CASE WHEN r.RouteShares > COALESCE(r.fill, 0)
                     AND ({price}) IS NULL THEN 1 ELSE 0 END) AS unpriced_routes,
            {rm.zero_fill_count_expr()} AS zero_fill_routes,
            SUM(CASE WHEN COALESCE(r.fill, 0) > r.RouteShares
                     THEN 1 ELSE 0 END) AS overfill_routes,
            SUM(COALESCE(r.opportunity_cost, 0) * r._fx) AS opportunity_cost_usd,
            SUM(COALESCE(r.delay_cost, 0) * r._fx) AS delay_cost_usd,
            SUM(COALESCE(r.trading_cost, 0) * r._fx) AS trading_cost_usd,
            SUM(COALESCE(r.wagner_is, 0) * r._fx) AS wagner_is_usd
        FROM _ranked r
        GROUP BY r.OrderId, r.order_as_of_date
        {having}
    """
    params: list[Any] = [filters.start_date, filters.end_date]
    if cte:
        # _fbfx 与 _ranked 各自消费一组日期参数（均为 BETWEEN ? AND ?）
        params = [filters.start_date, filters.end_date] + params
    params.extend(having_params)
    return with_clause + sql, params


def _query_orders(conn, filters: tmod.TraderFilters) -> list[dict[str, Any]]:
    """执行订单级聚合 SQL。

    查询失败**不**降级为空结果：静默 0 会把「SQL / schema 出错」伪装成
    「这段时间没有委托」，与「不可得必须可见」的约定冲突。表缺失由调用方
    先判定并给出 ``data_source_warning``，其余异常向上抛给路由层转 500。
    """
    sql, params = _order_sql(conn, filters)
    cursor = conn.execute(sql, params)
    names = [d[0] for d in cursor.description]
    rows = [dict(zip(names, row)) for row in cursor.fetchall()]
    for row in rows:
        _derive_row(row)
    return rows


def _route_sql(conn, filters: tmod.TraderFilters) -> tuple[str, list[Any]]:
    """Route 级明细 SQL：与订单级共用筛选语义与金额口径，不折叠到订单。

    订单级查询按 ``(OrderId, order_as_of_date)`` 聚合；这里保留每条 route，
    供右栏「Route 级」面板与订单级做同屏对照。维度筛选在行级 WHERE 直接命中
    ——订单级用 ``HAVING`` 是因为「任一路由命中即算命中」，route 级天然逐行判定。
    """
    columns = _common.tca_summary_columns(conn)
    price = rm.unfilled_price_expr(columns) or "NULL"
    cte, join, effective, _ = _fx_context(conn)
    fx = rm.usd_fx_expr(effective, "r.Currency")
    table = Config.TCA_ROUTE_SUMMARY_TABLE

    clauses = ["r.order_as_of_date BETWEEN ? AND ?"]
    params: list[Any] = [filters.start_date, filters.end_date]
    for field, column in _DIMENSIONS:
        values = getattr(filters, field)
        if not values:
            continue
        if field == "side":
            tokens: list[str] = []
            for value in values:
                for alias in _SIDE_ALIASES.get(str(value).strip().upper(), (str(value),)):
                    if alias not in tokens:
                        tokens.append(alias)
            marks = ", ".join(["?"] * len(tokens))
            clauses.append(f"UPPER(r.Side) IN ({marks})")
            params.extend(tokens)
        else:
            marks = ", ".join(["?"] * len(values))
            clauses.append(f"r.{column} IN ({marks})")
            params.extend(values)
    if cte:
        # _fbfx（若启用）与主查询各消费一组日期参数。
        params = [filters.start_date, filters.end_date] + params
    sql = f"""
        SELECT
            r.OrderId AS OrderId,
            r.RouteId AS RouteId,
            r.order_as_of_date AS order_as_of_date,
            r.equ_ticker AS equ_ticker,
            r.Exchange AS exchange,
            r.Side AS side,
            r.StrategyType AS strategy_type,
            r.algo AS algo,
            r.Broker AS broker,
            r.TraderName AS trader_name,
            r.Currency AS currency,
            1 AS route_count,
            1 AS n_side,
            COALESCE(r.fill_count, 0) AS fill_count,
            COALESCE(r.RouteShares, 0) AS route_shares,
            COALESCE(r.fill, 0) AS fill,
            r.opportunity_cost AS opportunity_cost_local,
            r.delay_cost AS delay_cost_local,
            r.trading_cost AS trading_cost_local,
            r.wagner_is AS wagner_is_local,
            r.arrival_cost_bps AS arrival_cost_bps,
            r.wagner_is_bps AS wagner_is_bps,
            r.pnl_vwap AS pnl_vwap,
            CASE WHEN r.fill IS NOT NULL AND r.p_avg IS NOT NULL
                 THEN r.fill * r.p_avg END AS fill_notional_local,
            CASE WHEN r.fill IS NOT NULL AND r.p_avg IS NOT NULL
                 THEN r.fill * r.p_avg * {fx} END AS fill_notional_usd,
            COALESCE(r.RouteShares, 0) * ({price}) AS order_notional_local,
            COALESCE(r.RouteShares, 0) * ({price}) * {fx} AS order_notional_usd,
            CASE WHEN COALESCE(r.RouteShares, 0) > COALESCE(r.fill, 0)
                 THEN (r.RouteShares - COALESCE(r.fill, 0)) * ({price}) ELSE 0 END
                AS unfilled_notional_local,
            CASE WHEN COALESCE(r.RouteShares, 0) > COALESCE(r.fill, 0)
                 THEN (r.RouteShares - COALESCE(r.fill, 0)) * ({price}) * {fx} ELSE 0 END
                AS unfilled_notional_usd,
            COALESCE(r.opportunity_cost, 0) * {fx} AS opportunity_cost_usd,
            COALESCE(r.delay_cost, 0) * {fx} AS delay_cost_usd,
            COALESCE(r.trading_cost, 0) * {fx} AS trading_cost_usd
        FROM {table} r
        {join}
        WHERE {" AND ".join(clauses)}
    """
    if cte:
        # cte 自带 ``WITH ... AS (...)``；route 查询没有第二个 CTE，直接拼接 SELECT。
        sql = cte + sql
    return sql, params


def _query_routes(conn, filters: tmod.TraderFilters) -> list[dict[str, Any]]:
    """执行 Route 级明细 SQL，并复用 ``_derive_row`` 补完成率等派生字段。"""
    sql, params = _route_sql(conn, filters)
    cursor = conn.execute(sql, params)
    names = [d[0] for d in cursor.description]
    rows = [dict(zip(names, row)) for row in cursor.fetchall()]
    for row in rows:
        _derive_row(row)
    return rows


def _derive_row(row: dict[str, Any]) -> None:
    """把 SQL 行补成 Python 聚合所需的派生字段（完成率 / 质量旗标）。"""
    route_shares = _float(row.get("route_shares"))
    fill = _float(row.get("fill")) or 0.0
    row["order_id"] = str(row.get("OrderId") or "")
    row["side"] = _normalize_side(row.get("side"))
    # 完成率唯一实现（与 trader_query / analyze-orders 共用，避免三套口径）
    row["completion"] = rm.completion_ratio(fill, route_shares)
    # 成交均价（本币）：成交金额 / 成交股数；零成交为 None。
    fill_notional_local = _float(row.get("fill_notional_local"))
    row["vwap"] = (
        fill_notional_local / fill if fill > 0 and fill_notional_local is not None else None
    )
    row["flag_overfill"] = 1 if route_shares is not None and fill > route_shares else 0
    amount = _float(row.get("amount_shares"))
    row["flag_amount_mismatch"] = (
        1
        if amount is not None and route_shares is not None
        and abs(amount - route_shares) > 0.005 * max(abs(amount), 1.0)
        else 0
    )
    row["flag_cost_missing"] = (
        1
        if row.get("arrival_cost_bps") is None
        or row.get("wagner_is_bps") is None
        or row.get("opportunity_cost_local") is None
        else 0
    )
    fill_count = _float(row.get("fill_count")) or 0.0
    row["flag_single_fill"] = 1 if fill_count < 2 else 0


# ── 聚合 ───────────────────────────────────────────────────────────────────


def _float(value: Any) -> Optional[float]:
    return _common.to_float(value)


def _int(value: Any) -> Optional[int]:
    return _common.to_int(value)


def _sum(values: list[Optional[float]]) -> Optional[float]:
    """可空求和：全空返回 None（不把「不可得」写成 0）。"""
    present = [v for v in values if v is not None]
    return sum(present) if present else None


def _local_sum(
    rows: list[dict[str, Any]], field: str,
) -> tuple[Optional[float], Optional[str]]:
    """本币金额求和：只有全部可计价行属于同一非空币种时才返回 (金额, 币种)。

    多币种直接相加没有业务含义（1 USD ≠ 1 HKD），此时返回 ``(None, None)``，
    由前端显示「—」并在币种行披露多币种，避免把不可加总写成合计。
    """
    present = [
        (_float(row.get(field)), str(row.get("currency") or "").strip().upper())
        for row in rows
    ]
    present = [(value, ccy) for value, ccy in present if value is not None]
    currencies = {ccy for _, ccy in present if ccy}
    if not present or len(currencies) != 1 or any(not ccy for _, ccy in present):
        return None, None
    return sum(value for value, _ in present), next(iter(currencies))


def _weighted(rows: list[dict[str, Any]], field: str) -> Optional[float]:
    """成交额加权均值（权重 fill_notional_local；缺权重的行不参与）。"""
    return rm.weighted_mean(
        [_float(r.get(field)) for r in rows],
        [_float(r.get("fill_notional_local")) for r in rows],
    )


def _completion(rows: list[dict[str, Any]]) -> Optional[float]:
    fill = _sum([_float(r.get("fill")) for r in rows])
    shares = _sum([_float(r.get("route_shares")) for r in rows])
    return fill / shares if fill is not None and shares and shares > 0 else None


def _block(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """一组订单的汇总块（买/卖、策略、交易员共用）。"""
    order_local, currency = _local_sum(rows, "order_notional_local")
    fill_local, _ = _local_sum(rows, "fill_notional_local")
    unfilled_local, _ = _local_sum(rows, "unfilled_notional_local")
    opportunity_local, _ = _local_sum(rows, "opportunity_cost_local")
    return {
        "orders": len(rows),
        "route_count": sum(_int(r.get("route_count")) or 0 for r in rows),
        "order_shares": _sum([_float(r.get("route_shares")) for r in rows]),
        "fill_shares": _sum([_float(r.get("fill")) for r in rows]),
        "currency": currency,
        "order_notional_usd": _sum([_float(r.get("order_notional_usd")) for r in rows]),
        "fill_notional_usd": _sum([_float(r.get("fill_notional_usd")) for r in rows]),
        "unfilled_notional_usd": _sum(
            [_float(r.get("unfilled_notional_usd")) for r in rows]
        ),
        "order_notional_local": order_local,
        "fill_notional_local": fill_local,
        "unfilled_notional_local": unfilled_local,
        "completion": _completion(rows),
        "arrival_cost_bps": _weighted(rows, "arrival_cost_bps"),
        "wagner_is_bps": _weighted(rows, "wagner_is_bps"),
        "pnl_vwap": _weighted(rows, "pnl_vwap"),
        "opportunity_cost_usd": _sum(
            [_float(r.get("opportunity_cost_usd")) for r in rows]
        ),
        "opportunity_cost_local": opportunity_local,
        "delay_cost_usd": _sum([_float(r.get("delay_cost_usd")) for r in rows]),
        "trading_cost_usd": _sum([_float(r.get("trading_cost_usd")) for r in rows]),
    }


def _group(rows: list[dict[str, Any]], field: str) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        key = str(row.get(field) or "UNKNOWN")
        grouped.setdefault(key, []).append(row)
    return grouped


def _route_block(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Route 级汇总块：``orders`` 仍为去重订单数，``route_count`` 为 route 行数。

    ``_block`` 默认把每一行当作一个「订单」；route 级明细每行是一条 route，
    必须把订单数还原为去重计数，否则左右两栏的「订单」不可比。
    """
    block = _block(rows)
    block["orders"] = len({
        (row.get("order_id"), row.get("order_as_of_date")) for row in rows
    })
    block["route_count"] = len(rows)
    return block


def _side_split(
    rows: list[dict[str, Any]], block_fn=_block,
) -> dict[str, Any]:
    """买卖拆分 + 跨方向订单计数（多路由方向不一致时单列）。"""
    result: dict[str, Any] = {}
    for side in ("BUY", "SELL"):
        side_rows = [r for r in rows if str(r.get("side") or "").upper() == side]
        result[side.lower()] = block_fn(side_rows)
    other = [r for r in rows if str(r.get("side") or "").upper() not in ("BUY", "SELL")]
    result["other"] = block_fn(other)
    result["mixed_orders"] = sum(
        1 for r in rows if (_int(r.get("n_side")) or 0) > 1
    )
    return result


_COMPLETION_BUCKETS: tuple[tuple[str, str], ...] = (
    ("overfill", "超成交（数据矛盾）"),
    ("zero", "零成交"),
    ("partial", "部分成交"),
    ("complete", "完全成交"),
)


def _bucket_key(row: dict[str, Any]) -> str:
    completion = _float(row.get("completion"))
    fill = _float(row.get("fill")) or 0.0
    if fill <= 0 or completion is None:
        return "zero"
    if completion > 1.0 + 1e-9:
        return "overfill"
    if completion >= 1.0 - 1e-9:
        return "complete"
    return "partial"


def _completion_buckets(
    rows: list[dict[str, Any]],
    block_fn=_block,
) -> list[dict[str, Any]]:
    """完成状态分桶；同时输出订单占比与 Route 占比（两种粒度都有意义）。"""
    total_orders = len({
        (row.get("order_id"), row.get("order_as_of_date")) for row in rows
    })
    total_routes = sum(_int(r.get("route_count")) or 0 for r in rows)
    total_notional = _sum([_float(r.get("order_notional_usd")) for r in rows])
    buckets = []
    for key, label in _COMPLETION_BUCKETS:
        bucket_rows = [r for r in rows if _bucket_key(r) == key]
        block = block_fn(bucket_rows)
        buckets.append({
            "key": key,
            "label": label,
            "orders": block["orders"],
            "route_count": block["route_count"],
            "order_shares": block["order_shares"],
            "fill_shares": block["fill_shares"],
            "currency": block["currency"],
            "order_notional_usd": block["order_notional_usd"],
            "order_notional_local": block["order_notional_local"],
            "completion": block["completion"],
            "share_of_orders": (
                block["orders"] / total_orders if total_orders else None
            ),
            "share_of_routes": (
                block["route_count"] / total_routes if total_routes else None
            ),
            "share_of_notional": (
                block["order_notional_usd"] / total_notional
                if block["order_notional_usd"] is not None and total_notional
                else None
            ),
        })
    return buckets


def _dimension_rows(
    rows: list[dict[str, Any]],
    field: str,
    limit: int,
    block_fn=_block,
) -> list[dict[str, Any]]:
    """按维度分组并附占比；按订单数降序、金额降序取前 N。"""
    # 订单级每行即一单；route 级需要去重，否则「订单占比」会按 route 数计算。
    total_orders = len({
        (row.get("order_id"), row.get("order_as_of_date")) for row in rows
    })
    total_routes = sum(_int(row.get("route_count")) or 0 for row in rows)
    grouped = _group(rows, field)
    items = []
    for key, group_rows in grouped.items():
        block = block_fn(group_rows)
        items.append({
            "key": key,
            "label": key,
            "orders": block["orders"],
            "route_count": block["route_count"],
            "currency": block["currency"],
            "order_notional_usd": block["order_notional_usd"],
            "fill_notional_usd": block["fill_notional_usd"],
            "order_notional_local": block["order_notional_local"],
            "fill_notional_local": block["fill_notional_local"],
            "completion": block["completion"],
            "arrival_cost_bps": block["arrival_cost_bps"],
            "wagner_is_bps": block["wagner_is_bps"],
            "opportunity_cost_usd": block["opportunity_cost_usd"],
            "opportunity_cost_local": block["opportunity_cost_local"],
            "share_of_orders": block["orders"] / total_orders if total_orders else None,
            "share_of_routes": (
                block["route_count"] / total_routes if total_routes else None
            ),
        })
    items.sort(
        key=lambda item: (
            -(item["orders"] or 0),
            -(item["order_notional_usd"] or 0.0),
        )
    )
    return items[:limit]


def _top_orders(rows: list[dict[str, Any]], top_n: int) -> dict[str, list[dict[str, Any]]]:
    """重点订单 Top N：成本最不利 / 未成交金额最大 / 机会成本最不利。"""

    def serialize(row: dict[str, Any]) -> dict[str, Any]:
        return {
            "order_id": row.get("order_id"),
            "order_as_of_date": row.get("order_as_of_date"),
            "ticker": row.get("equ_ticker"),
            "exchange": row.get("exchange"),
            "side": row.get("side"),
            "strategy_type": row.get("strategy_type"),
            "algo": row.get("algo"),
            "broker": row.get("broker"),
            "trader_name": row.get("trader_name"),
            "route_count": _int(row.get("route_count")),
            "order_shares": _float(row.get("route_shares")),
            "fill_shares": _float(row.get("fill")),
            "completion": _float(row.get("completion")),
            "vwap": _float(row.get("vwap")),
            "arrival_cost_bps": _float(row.get("arrival_cost_bps")),
            "wagner_is_bps": _float(row.get("wagner_is_bps")),
            "pnl_vwap": _float(row.get("pnl_vwap")),
            "currency": (
                str(row.get("currency") or "").strip().upper() or None
            ),
            "order_notional_usd": _float(row.get("order_notional_usd")),
            "fill_notional_usd": _float(row.get("fill_notional_usd")),
            "order_notional_local": _float(row.get("order_notional_local")),
            "fill_notional_local": _float(row.get("fill_notional_local")),
            "unfilled_shares": _float(row.get("unfilled_shares")),
            "unfilled_notional_usd": _float(row.get("unfilled_notional_usd")),
            "unfilled_notional_local": _float(row.get("unfilled_notional_local")),
            "opportunity_cost_usd": _float(row.get("opportunity_cost_usd")),
            "opportunity_cost_local": _float(row.get("opportunity_cost_local")),
        }

    arrival = sorted(
        (r for r in rows if _float(r.get("arrival_cost_bps")) is not None),
        key=lambda r: _float(r.get("arrival_cost_bps")) or 0.0,
    )[:top_n]
    unfilled = sorted(
        (r for r in rows
         if (_float(r.get("unfilled_notional_usd")) or 0.0) > 0),
        key=lambda r: _float(r.get("unfilled_notional_usd")) or 0.0,
        reverse=True,
    )[:top_n]
    # 机会成本的上游符号方向对不同方向不统一（实测 BUY/SELL 均出现正负混合），
    # 因此按**绝对规模**排序，避免把「符号解释」当成事实；原值照常展示。
    opportunity = sorted(
        (r for r in rows if _float(r.get("opportunity_cost_usd")) is not None),
        key=lambda r: abs(_float(r.get("opportunity_cost_usd")) or 0.0),
        reverse=True,
    )[:top_n]
    return {
        "by_arrival": [serialize(r) for r in arrival],
        "by_unfilled": [serialize(r) for r in unfilled],
        "by_opportunity": [serialize(r) for r in opportunity],
    }


def _anomaly(
    rows: list[dict[str, Any]],
    thresholds: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """订单级异常摘要（复用交易员视图同一套阈值引擎，不复制常量）。"""
    rules = ThresholdRules.from_payload(thresholds)
    return tm.compute_anomaly_summary(
        rows, lambda row: evaluate_metrics(order_rule_values(row), rules),
    )


def _coverage(rows: list[dict[str, Any]]) -> dict[str, Any]:
    fill_notional = [_float(r.get("fill_notional_usd")) for r in rows]
    order_notional = [_float(r.get("order_notional_usd")) for r in rows]
    order_local, _ = _local_sum(rows, "order_notional_local")
    fill_local, _ = _local_sum(rows, "fill_notional_local")
    fx_missing = sum(
        1
        for r in rows
        if (_float(r.get("fill_notional_local")) or 0.0) > 0
        and _float(r.get("fill_notional_usd")) is None
    )
    unpriced_orders = sum(
        1
        for r in rows
        if (_float(r.get("route_shares")) or 0.0) > 0
        and _float(r.get("order_notional_usd")) is None
    )
    return {
        "orders": len(rows),
        "symbols": len({str(r.get("equ_ticker")) for r in rows if r.get("equ_ticker")}),
        "traders": len({str(r.get("trader_name")) for r in rows if r.get("trader_name")}),
        "exchanges": sorted({str(r.get("exchange")) for r in rows if r.get("exchange")}),
        "route_count": sum(_int(r.get("route_count")) or 0 for r in rows),
        "currencies": sorted(
            {str(r.get("currency") or "").strip().upper() for r in rows
             if str(r.get("currency") or "").strip()}
        ),
        "fill_notional_usd": _sum(fill_notional),
        "order_notional_usd": _sum(order_notional),
        "fill_notional_local": fill_local,
        "order_notional_local": order_local,
        "fx_missing_orders": fx_missing,
        "order_notional_unpriced_orders": unpriced_orders,
        "unpriced_routes": sum(_int(r.get("unpriced_routes")) or 0 for r in rows),
    }


def _route_stats(route_rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Route 级对照统计：买卖拆分 / 完成分桶 / 维度分布与订单级逐块对应。

    占比按 route 数计算（``share_of_orders`` 字段在该分组下语义为 route 占比），
    避免右栏的「占比」仍按订单数解释而无法与左栏对照。
    """
    return {
        "available": True,
        "overview": _route_block(route_rows),
        "sides": _side_split(route_rows, _route_block),
        "completion_buckets": _completion_buckets(route_rows, _route_block),
        "algo_mix": _dimension_rows(route_rows, "algo", 20, _route_block),
        "broker_mix": _dimension_rows(route_rows, "broker", 20, _route_block),
        "top_traders": _dimension_rows(route_rows, "trader_name", 20, _route_block),
    }


ROUTE_STATS_UNAVAILABLE = (
    "盘中临时口径只有订单快照，没有逐 route 明细；"
    "请切换到正式口径查看 Route 级对照。"
)


def _period_payload(
    period: time_range.TimeRange,
    *,
    data_as_of: Optional[str] = None,
    reference_date: Optional[str] = None,
) -> dict[str, Any]:
    preset = period.preset or "custom"
    return {
        "start_date": period.start_date,
        "end_date": period.end_date,
        "preset": preset,
        "label": PERIOD_LABELS.get(preset, preset),
        "as_of_date": period.as_of_date,
        # 参考日（相对期间的计算基准）与期间内实际最新成交日分开，
        # 避免把「今天」当成「数据截至日」展示。
        "reference_date": reference_date or period.as_of_date,
        "data_as_of": data_as_of,
    }


def _filters_payload(filters: tmod.TraderFilters) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    for key, _ in _DIMENSIONS:
        values = getattr(filters, key)
        payload[key] = list(values) if values else []
    return payload


def build_brief(
    *,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    last: Optional[str] = None,
    trader: Optional[str] = None,
    ticker: Optional[str] = None,
    exchange: Optional[str] = None,
    side: Optional[str] = None,
    strategy_type: Optional[str] = None,
    algo: Optional[str] = None,
    broker: Optional[str] = None,
    top_n: int = 10,
    today: Optional[date] = None,
    thresholds: Optional[dict[str, Any]] = None,
    mgr: Optional[ConnectionManager] = None,
    markets: Any = (),
    resolved_period: Optional[time_range.TimeRange] = None,
) -> dict[str, Any]:
    """组装执行简报 payload（单次只读连接内完成）。

    ``resolved_period`` 由 Brief 路由按市场本地日期解析后传入；直接调用时
    缺省按 ``time_range`` 的通用规则解析（此时不支持 today/prev 预设）。
    """
    manager = mgr or DEFAULT_MANAGER
    conn = manager.get_connection("fill_bdib", AccessTier.READ)
    table_ready = False
    available: Optional[dict[str, str]] = None
    try:
        period = resolved_period or _resolve_period(
            conn, start_date, end_date, last, today=today, markets=markets,
        )
        filters = _filters(
            period,
            trader=trader, ticker=ticker, exchange=exchange, side=side,
            strategy_type=strategy_type, algo=algo, broker=broker,
        )
        table_ready = _common.tca_summary_exists(conn)
        rows = _query_orders(conn, filters) if table_ready else []
        # Route 级对照与订单级共用同一筛选/金额口径，保留逐 route 明细供右栏使用。
        route_rows = _query_routes(conn, filters) if table_ready else []
        if table_ready and not rows:
            available = _available_range(conn, markets)
    finally:
        conn.close()

    coverage = _coverage(rows)
    overview = _block(rows)
    sides = _side_split(rows)
    zero_fill_orders = sum(1 for r in rows if _bucket_key(r) == "zero")
    data_as_of = max(
        (str(row.get("order_as_of_date")) for row in rows if row.get("order_as_of_date")),
        default=None,
    )
    payload: dict[str, Any] = {
        "spec_version": BRIEF_SPEC_VERSION,
        "generated_at": datetime.now().astimezone().isoformat(),
        "source": "formal",
        "data_status": "not_ready" if not table_ready else ("no_data" if not rows else "ok"),
        "period": _period_payload(period, data_as_of=data_as_of),
        "filters": _filters_payload(filters),
        "coverage": coverage,
        "overview": {
            **overview,
            "zero_fill_orders": zero_fill_orders,
            "order_notional_usd": coverage["order_notional_usd"],
            "fill_notional_usd": coverage["fill_notional_usd"],
        },
        "sides": sides,
        "completion_buckets": _completion_buckets(rows),
        "route_stats": (
            _route_stats(route_rows) if table_ready else {
                "available": False,
                "reason": "tca_route_summary 不可用，无法生成 Route 级对照。",
            }
        ),
        "algo_mix": _dimension_rows(rows, "algo", 20),
        "broker_mix": _dimension_rows(rows, "broker", 20),
        "top_traders": _dimension_rows(rows, "trader_name", 20),
        "top_orders": _top_orders(rows, max(1, top_n)),
        "anomaly": _anomaly(rows, thresholds),
        "data_availability": [dict(item) for item in DATA_AVAILABILITY],
        "notes": list(BRIEF_NOTES),
        "available_range": available,
    }
    if not table_ready:
        payload["data_source_warning"] = (
            "tca_route_summary 表/视图不存在：本次简报为空，"
            "不等于期间内没有委托。请先运行数据管道 S5.5。"
        )
    elif not rows:
        suggestion = (
            f"可用区间 {available['start']}~{available['end']}。"
            if available else "库里尚无任何可用交易日。"
        )
        payload["notes"].append(
            "所选期间内无 TCA 数据（可能为非交易日、数据尚未生成或筛选过窄）；"
            + suggestion
        )
    return payload


# ── 盘中临时简报（provisional）──────────────────────────────────────────────

INTRADAY_NOTE = (
    "临时口径：来自盘中运营库快照，与次日日更正式数据可能有差异；"
    "排名与对外结论只用正式数据。"
)

INTRADAY_EMPTY_NOTE = (
    "筛选范围内当日没有订单或成交（临时口径），"
    "这里不回退到前一交易日的正式数据。"
)

# 盘中不可得的指标（依赖收盘价 / 决策价 / 当日 bar）：显式披露，不静默填 0
_INTRADAY_UNAVAILABLE = (
    ("wagner_is", "Wagner IS", "需决策价与收盘价，盘中不可得"),
    ("opportunity_cost", "机会成本", "需收盘后价格路径，盘中不可得"),
    ("delay_cost", "延迟成本", "需决策价与下单时点，盘中不可得"),
)


def _merge_availability(overrides: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """按 key 覆盖基础缺口声明，避免同一 key 在列表中出现两次（React key 冲突）。"""
    pending = dict(overrides)
    merged = [pending.pop(item["key"], dict(item)) for item in DATA_AVAILABILITY]
    merged.extend(pending.values())
    return merged


def build_intraday_brief(
    *,
    trade_date: Optional[str] = None,
    trader: Optional[str] = None,
    ticker: Optional[str] = None,
    exchange: Optional[str] = None,
    side: Optional[str] = None,
    strategy_type: Optional[str] = None,
    broker: Optional[str] = None,
    top_n: int = 10,
    thresholds: Optional[dict[str, Any]] = None,
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    """盘中临时简报：读当日 ``intraday_order_snapshots``（运营库订单投影快照）。

    只填当日可算字段（成交量/额、完成率、arrival 成本、维度分布）；IS / 机会成本 /
    延迟成本依赖收盘价与决策价，盘中不可得，保持 None 并在 data_availability 披露。

    文件存在不等于数据可用：按「文件 → 表 → 行 → 清单」四级状态判定，
    缺表/不可读/清单日期不一致一律 ``DataNotReadyError``，只有清单可用且
    确实没有订单时才返回 ``data_status=no_trades`` 的空简报。
    """
    from data_access.storage.intraday_store_reader import IntradayStoreReader

    markets = sorted(_multi_csv(exchange))
    clock = brief_time.market_clock(markets, now)
    if not trade_date and clock.mixed:
        raise DataNotReadyError(
            "所选市场当前不在同一交易日（" + clock.describe() + "）；"
            "单日口径请只选一个市场，或显式指定交易日"
        )
    target = trade_date or clock.today.strftime("%Y%m%d")
    reader = IntradayStoreReader(target)
    state = reader.dataset_status()
    if state == "missing_file":
        raise DataNotReadyError(f"盘中库不存在：{target}（{reader.db_path}）")
    if state in ("unreadable", "missing_table"):
        raise DataNotReadyError(
            f"盘中库 {target} 无订单快照表或无法读取；"
            "请确认 J1 已写入 intraday_order_snapshots"
        )

    manifest = reader.load_manifest()
    # 清单是全局文件、按最近一次运行覆盖：只有 trade_date 与目标日一致时才可信；
    # 历史盘中库（仍有行）允许在没有可信清单时读取，但不冒充「新鲜」。
    manifest_matches = manifest is not None and (
        not manifest.trade_date or manifest.trade_date == target
    )
    entry = (
        _manifest_entry(manifest, "intraday_order_snapshots")
        if manifest_matches else None
    )
    if entry is not None and entry.status not in ("ok", "partial"):
        raise DataNotReadyError(
            f"盘中数据集状态 {entry.status}：{entry.last_error or '未就绪'}"
        )
    if state == "empty" and entry is None:
        raise DataNotReadyError(
            f"盘中库 {target} 订单快照为空且无可信清单；请确认 "
            "EMSXVIEW_INTRADAY_ENABLED、EMSXVIEW_OPS_DB 与 J1 运行状态"
        )

    snapshots = reader.read_order_snapshots()
    wanted = {
        "exchange": _multi_csv(exchange),
        "trader": _multi_csv(trader),
        "ticker": _multi_csv(ticker),
        "side": _multi_csv(side),
        "strategy_type": _multi_csv(strategy_type),
        "broker": _multi_csv(broker),
    }
    # 快照非空、筛选后为空 = 当日该市场确实没有订单，不是数据源缺失：
    # 返回空临时简报，避免回退到前一交易日的正式数据造成误读。
    snapshots = [item for item in snapshots if _snapshot_matches(item, wanted)]

    fx_map = _usd_fx_map()
    rows = [_intraday_row(item, fx_map) for item in snapshots]
    as_of = (entry.as_of or None) if entry is not None else None
    # 清单与目标日不一致时不把「最近一次运行」的滞后贴到历史日期上。
    stale_minutes = _stale_minutes(reader, now) if manifest_matches else None
    market_today = clock.today.strftime("%Y%m%d")
    coverage = _coverage(rows)
    overview = _block(rows)
    payload: dict[str, Any] = {
        "spec_version": BRIEF_SPEC_VERSION,
        "generated_at": datetime.now().astimezone().isoformat(),
        "provisional": True,
        "source": "intraday",
        "data_status": "ok" if rows else "no_trades",
        "stale_minutes": stale_minutes,
        "as_of": as_of,
        "period": {
            "start_date": target, "end_date": target,
            "preset": "today" if target == market_today else "trade_date",
            "label": "当日（临时）" if target == market_today else "指定日（临时）",
            "as_of_date": target,
            "reference_date": market_today,
            "data_as_of": target,
        },
        "filters": {
            "trader": sorted(wanted["trader"]),
            "ticker": sorted(wanted["ticker"]),
            "exchange": sorted(wanted["exchange"]),
            "side": sorted(wanted["side"]),
            "strategy_type": sorted(wanted["strategy_type"]),
            "algo": [],
            "broker": sorted(wanted["broker"]),
        },
        "coverage": coverage,
        "overview": {
            **overview,
            "zero_fill_orders": sum(1 for r in rows if _bucket_key(r) == "zero"),
            "order_notional_usd": coverage["order_notional_usd"],
            "fill_notional_usd": coverage["fill_notional_usd"],
        },
        "sides": _side_split(rows),
        "completion_buckets": _completion_buckets(rows),
        "route_stats": {
            "available": False,
            "reason": ROUTE_STATS_UNAVAILABLE,
        },
        "algo_mix": _dimension_rows(rows, "algo", 20),
        "broker_mix": _dimension_rows(rows, "broker", 20),
        "top_traders": _dimension_rows(rows, "trader_name", 20),
        "top_orders": _top_orders(rows, max(1, top_n)),
        "anomaly": _anomaly(rows, thresholds),
        "data_availability": _merge_availability({
            **{
                key: {"key": key, "label": label, "status": "unavailable", "reason": reason}
                for key, label, reason in _INTRADAY_UNAVAILABLE
            },
            "arrival_cost": {
                "key": "arrival_cost",
                "label": "到达价成本",
                "status": "partial",
                "reason": "运营库仅部分订单提供 arrivalPrice，缺失订单不计入加权",
            },
            "order_status": {
                "key": "order_status",
                "label": "订单状态",
                "status": "partial",
                "reason": "盘中仅有下单与成交进度，撤单/拒单需正式库",
            },
        }),
        "notes": [
            *BRIEF_NOTES,
            INTRADAY_NOTE,
            *([INTRADAY_EMPTY_NOTE] if not rows else []),
            *(
                [f"盘中快照滞后 {stale_minutes} 分钟，可能未反映最新成交。"]
                if stale_minutes is not None and stale_minutes > 15 else []
            ),
        ],
        "available_range": None,
    }
    return payload


def _intraday_row(
    snapshot: dict[str, Any], fx_map: Optional[dict[str, float]] = None,
) -> dict[str, Any]:
    """把订单快照映射成 ``_query_orders`` 的行形状，再复用同一套聚合。"""
    quantity = _float(snapshot.get("quantity")) or 0.0
    fill = _float(snapshot.get("filled_shares")) or 0.0
    avg = _float(snapshot.get("avg_price"))
    arrival = _float(snapshot.get("arrival_price"))
    currency = str(snapshot.get("currency") or "").upper()
    fx = _float(snapshot.get("fx_rate"))
    if fx is None and fx_map:
        # 运营库 fxRate 常为空：用正式库 fx_rates 的最新日期回填本币 → USD 乘数
        fx = fx_map.get(currency)
    if fx is None and currency == "USD":
        fx = 1.0

    ref_price = arrival if arrival is not None else avg
    fill_notional_local = fill * avg if avg is not None and fill > 0 else None
    fill_notional_usd = (
        fill_notional_local * fx
        if fill_notional_local is not None and fx is not None
        else None
    )
    order_notional_local = (
        quantity * ref_price
        if ref_price is not None and quantity > 0
        else None
    )
    order_notional_usd = (
        order_notional_local * fx
        if order_notional_local is not None and fx is not None
        else None
    )
    unfilled = max(quantity - fill, 0.0)
    unfilled_notional_local = (
        unfilled * ref_price
        if ref_price is not None and unfilled > 0
        else None
    )
    unfilled_notional_usd = (
        unfilled_notional_local * fx
        if unfilled_notional_local is not None and fx is not None
        else None
    )

    row: dict[str, Any] = {
        "OrderId": snapshot.get("sequence"),
        "order_as_of_date": snapshot.get("trade_date"),
        "equ_ticker": snapshot.get("symbol"),
        "exchange": snapshot.get("exchange"),
        "side": snapshot.get("side"),
        "strategy_type": snapshot.get("strategy_type"),
        "algo": "",
        "broker": snapshot.get("broker"),
        "trader_name": snapshot.get("trader"),
        "currency": currency,
        "route_count": _int(snapshot.get("route_count")) or 0,
        "n_side": 1 if snapshot.get("side") else 0,
        "fill_count": None,
        "route_shares": quantity,
        "fill": fill,
        "fill_notional_local": fill_notional_local,
        "fill_notional_usd": fill_notional_usd,
        "order_notional_local": order_notional_local,
        "order_notional_usd": order_notional_usd,
        "unfilled_notional_local": unfilled_notional_local,
        "unfilled_notional_usd": unfilled_notional_usd,
        "unfilled_shares": unfilled,
        "arrival_cost_bps": _arrival_cost_bps(snapshot.get("side"), avg, arrival),
        "wagner_is_bps": None,
        "pnl_vwap": None,
        "opportunity_cost_usd": None,
        "opportunity_cost_local": None,
        "delay_cost_usd": None,
        "trading_cost_usd": None,
        "amount_shares": None,
        "max_par_rate": None,
        "order_duration_sec": None,
        "zero_fill_routes": 0,
        "overfill_routes": 0,
        "unpriced_routes": 0,
    }
    _derive_row(row)
    return row


def _arrival_cost_bps(
    side: Any, avg: Optional[float], arrival: Optional[float],
) -> Optional[float]:
    """arrival cost（bps，负 = 不利）：买入用 (arrival-avg)，卖出用 (avg-arrival)。"""
    if avg is None or arrival is None or arrival == 0:
        return None
    sign = 1.0 if str(side or "").upper() == "BUY" else -1.0
    return sign * (arrival - avg) / arrival * 10000.0


def _usd_fx_map() -> dict[str, float]:
    """本币 → USD 乘数（取 ``fx_rates`` 最新日期）；读取失败只保留 USD=1.0。

    ``fx_rates.ccy_ticker`` 形如 ``USDMYR CURNCY``，其 ``fx_rate`` 已是
    「1 本币 = x USD」乘数（实测 MYR≈0.239 / JPY≈0.0062 / GBP≈1.299），直接使用。
    """
    base = {"USD": 1.0}
    try:
        conn = DEFAULT_MANAGER.get_connection("fill_bdib", AccessTier.READ)
        try:
            latest = conn.execute(
                f"SELECT MAX(order_as_of_date) FROM {Config.FX_RATES_TABLE}"
            ).fetchone()
            if not latest or not latest[0]:
                return base
            rows = conn.execute(
                f"SELECT ccy_ticker, fx_rate FROM {Config.FX_RATES_TABLE} "
                "WHERE order_as_of_date = ?",
                (latest[0],),
            ).fetchall()
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - 汇率缺失时按「未换算」披露，不阻断简报
        return base
    for ticker, rate in rows:
        text = str(ticker or "").upper()
        if not (text.startswith("USD") and text.endswith("CURNCY")):
            continue
        try:
            base[text[3:6]] = float(rate)
        except (TypeError, ValueError):
            continue
    return base


def _manifest_entry(manifest: Any, dataset_name: str) -> Any:
    """清单中指定数据集的状态条目；清单缺失或未登记返回 None。"""
    if manifest is None:
        return None
    for entry in manifest.datasets:
        if entry.dataset == dataset_name:
            return entry
    return None


def _stale_minutes(reader: Any, now: Optional[datetime]) -> Optional[float]:
    """盘中快照滞后分钟数；无清单 / 无 as_of / 解析失败返回 None。"""
    try:
        for item in reader.freshness(now):
            if item.dataset == "intraday_order_snapshots":
                return round(item.lag_minutes, 1) if item.lag_minutes >= 0 else None
    except Exception:  # noqa: BLE001 - 新鲜度探测失败不影响简报主体
        return None
    return None


def _multi_csv(raw: Optional[str]) -> set[str]:
    """逗号分隔多值 → 大写集合（与正式端点同语义）。"""
    if not raw:
        return set()
    return {part.strip().upper() for part in str(raw).split(",") if part.strip()}


def _snapshot_matches(snapshot: dict[str, Any], wanted: dict[str, set[str]]) -> bool:
    """订单快照是否命中全部维度筛选（空集合 = 不限）。"""
    fields = (
        ("exchange", "exchange"),
        ("trader", "trader"),
        ("ticker", "symbol"),
        ("side", "side"),
        ("strategy_type", "strategy_type"),
        ("broker", "broker"),
    )
    for key, snapshot_field in fields:
        allowed = wanted.get(key) or set()
        if allowed and str(snapshot.get(snapshot_field) or "").upper() not in allowed:
            return False
    return True
