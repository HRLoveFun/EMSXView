"""TCA Query Service — orchestrator for Transaction Cost Analysis.

All SQL parameters are bound via ? placeholders (never f-string interpolation
of user input) to prevent SQL injection.

Delegates heavy lifting to sub-modules:
    tca_utils.py         — pure functions (date/time, numeric, cohort bucketing, scorecard)
    tca_query_builder.py — SQL query functions

Type definitions live in platform_data/contracts/tca_contracts.py
and are re-exported here for caller convenience.
"""

from __future__ import annotations

import copy
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

from platform_data.contracts import (
    SCORECARD_COHORTS,
    ScorecardFilters,
    ScorecardReport,
    TcaFilters,
    TcaOrderAggregate,
    TcaReport,
    TcaRouteSummary,
)
from data_access.storage.connection import AccessTier, ConnectionManager
from data_access.config import Config

from .monitoring import _common

from .tca_utils import (
    aggregate_cohorts as _aggregate_cohorts,
    filters_to_dict as _filters_to_dict,
    resolve_date_defaults as _resolve_date_defaults,
    scorecard_filters_to_dict as _scorecard_filters_to_dict,
)

from .tca_query_builder import (
    get_tca_route_summaries as _get_tca_route_summaries,
    get_time_series as _get_time_series,
)

from .monitoring import report_measure as rm
from .monitoring.env_context import (
    ENV_DIMENSIONS,
    build_route_env_context,
    env_coverage,
)
from .monitoring.report_spec import SPEC_VERSION as REPORT_SPEC_VERSION
from .tca_cache import LRUCache, TcaCacheManager, db_set_signature

# 027：评估层（依赖方向 tca_query_service → evaluation，无环）。
# 评估形态为「按时间范围自动产出的综合评估报告」—— 不再有 dimension / benchmark /
# method 等「用户选择」参数（这是 027 对 026 形态的修正）。
from .evaluation import (
    BENCHMARK_METRICS,
    DEFAULT_MIN_GROUP_SAMPLE,
    DEFAULT_REPORT_BOOTSTRAP,
    PRIMARY_BENCHMARK,
    build_broker_scores,
    build_evaluation_report,
    rank_brokers,
)

logger = logging.getLogger(__name__)

# order 聚合的 route 分页拉取页大小（P1-1：流式分组，避免整表载入内存）
_ROUTE_PAGE_SIZE = 500
# order 聚合的订单数防御上限（与 scorecard max_orders 默认值同量级）；
# 达到上限时在订单边界截断，绝不产生半截订单指标
_ORDER_AGG_MAX_ORDERS = 10_000
# 评估报告进程内缓存：Report 内嵌章节与独立 Evaluation 端点共用同一 key，
# 避免同一筛选被重复计算；DB 签名（路径 + mtime/size）保证数据更新后自动失效。
_EVALUATION_CACHE = LRUCache(32)
_EVALUATION_CACHE_TTL = 300


def _as_number(value: Any) -> Optional[float]:
    """转为有限浮点；None/非数字/NaN 一律返回 None。"""
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def _first_value(routes: list[dict], attr: str) -> Optional[Any]:
    for route in routes:
        value = route.get(attr)
        if value is not None:
            return value
    return None


def _sum_numbers(routes: list[dict], attr: str) -> Optional[float]:
    values = [_as_number(route.get(attr)) for route in routes]
    present = [value for value in values if value is not None]
    return sum(present) if present else None


def _max_number(routes: list[dict], attr: str) -> Optional[float]:
    values = [_as_number(route.get(attr)) for route in routes]
    present = [value for value in values if value is not None]
    return max(present) if present else None


def _weighted_bps(routes: list[dict], attr: str) -> Optional[float]:
    """成交额加权 bps（Python 侧唯一实现，与 SQL / Brief 同口径）。"""
    values: list[Optional[float]] = []
    weights: list[Optional[float]] = []
    for route in routes:
        fill = _as_number(route.get("fill"))
        p_avg = _as_number(route.get("p_avg"))
        values.append(_as_number(route.get(attr)))
        weights.append(fill * p_avg if fill is not None and p_avg is not None else None)
    return rm.weighted_mean(values, weights)


class TcaQueryService:
    """Builds dynamic parameterized TCA queries and assembles TcaReports."""

    def __init__(
        self,
        connection_manager: Optional[ConnectionManager] = None,
        proc_fills_db_path: Optional[str] = None,
        fill_bdib_db_path: Optional[str] = None,
        raw_bdib_db_path: Optional[str] = None,
        raw_fills_db_path: Optional[str] = None,
    ):
        if connection_manager is not None:
            self._mgr = connection_manager
        elif any([proc_fills_db_path, fill_bdib_db_path, raw_bdib_db_path, raw_fills_db_path]):
            overrides: dict[str, Path] = {}
            if proc_fills_db_path:
                overrides["processed_fills"] = Path(proc_fills_db_path)
            if fill_bdib_db_path:
                overrides["fill_bdib"] = Path(fill_bdib_db_path)
            if raw_bdib_db_path:
                overrides["raw_bdib"] = Path(raw_bdib_db_path)
            if raw_fills_db_path:
                overrides["raw_fills"] = Path(raw_fills_db_path)
            self._mgr = ConnectionManager(path_overrides=overrides)
        else:
            self._mgr = ConnectionManager()

    def has_data_for_date(self, date_str: str) -> bool:
        """tca_route_summary 在指定日期（YYYYMMDD）是否有数据。

        用于 analyze 端点在"默认日期"场景下探测数据是否已生成，
        表不存在或无记录均返回 False。

        009-external-data-store：只读连接在库文件缺失时抛 FileNotFoundError，
        与表缺失同样降级为 False。
        """
        conn = None
        try:
            conn = self._mgr.get_connection("fill_bdib", AccessTier.READ)
            cursor = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ? LIMIT 1",
                [Config.TCA_ROUTE_SUMMARY_TABLE],
            )
            if cursor.fetchone() is None:
                return False
            row = conn.execute(
                f"SELECT 1 FROM {Config.TCA_ROUTE_SUMMARY_TABLE} "
                "WHERE order_as_of_date = ? LIMIT 1",
                [date_str],
            ).fetchone()
            return row is not None
        except Exception as exc:
            logger.warning("探测 tca_route_summary 数据失败(%s): %s", date_str, exc)
            return False
        finally:
            if conn is not None:
                conn.close()

    def get_latest_tca_date(self) -> Optional[str]:
        """返回 tca_route_summary 的最新数据日（YYYYMMDD），无数据返回 None。

        供 /api/tca/data-freshness 计算新鲜度分级（B2 整改）。
        表不存在 / 库缺失 / 查询异常一律降级为 None（fail-safe，不抛出）。
        """
        conn = None
        try:
            conn = self._mgr.get_connection("fill_bdib", AccessTier.READ)
            if not _common.table_exists(conn, Config.TCA_ROUTE_SUMMARY_TABLE):
                return None
            row = conn.execute(
                f"SELECT MAX(order_as_of_date) FROM {Config.TCA_ROUTE_SUMMARY_TABLE}"
            ).fetchone()
            return row[0] if row and row[0] else None
        except Exception as exc:
            logger.warning("查询 tca_route_summary 最新数据日失败: %s", exc)
            return None
        finally:
            if conn is not None:
                conn.close()

    def _empty_result_warning(self) -> str:
        """空结果成因文案：区分「整表为空」与「本次筛选零命中」。

        两者都走 ``rows == []`` 分支，但对用户的含义完全不同：
        - 表内已有其他日期数据 → 只是本次条件没命中，提示放宽筛选；
        - 表确实为空 → 才是 pipeline S5.5 未产出。
        此前一律报「tca_route_summary is empty」，Scorecard / Evaluation 在
        显式筛选零命中时会误导用户去重跑整条管道。
        """
        if self.get_latest_tca_date() is not None:
            return (
                "no routes matched the current filters — tca_route_summary has data "
                "for other dates, but none fall inside this query's scope. "
                "Widen the date range or clear filters and retry."
            )
        return (
            "tca_route_summary is empty — pipeline stage 5.5 has not yet run. "
            "Data updates are maintained by the independent EMSXDataPipeline "
            "repository; trigger via its Runner (POST /run)."
        )

    def build_tca_report(
        self, filters: TcaFilters, *, include_time_series: bool = True,
    ) -> TcaReport:
        """Assemble a complete TcaReport for the given filters.

        主路径：从 tca_route_summary 表直读 34 字段 per-route 数据。
        零结果时返回 data_source_warning：区分「整表为空（提示运行 pipeline S5.5）」
        与「本次筛选零命中（提示放宽筛选）」。

        P1-2 整改：include_time_series=False 时跳过 fill_bdib 全量时序拉取
        （每订单数千行的重负载），供不消费时序数据的调用方（如 scorecard
        分页）使用，避免数百万行查询后丢弃。
        """
        filters = _resolve_date_defaults(filters)

        rows, total = _get_tca_route_summaries(self._mgr, filters)
        if not rows:
            return TcaReport(
                filters=_filters_to_dict(filters),
                total_orders=0, offset=filters.offset, limit=filters.limit,
                orders=[],
                data_source_warning=self._empty_result_warning(),
            )

        # 为图表保留 fallback 时序数据（include_time_series=False 时置空跳过）
        time_series_map: dict[tuple[str, str, str], list[dict]] = {}
        if include_time_series:
            route_keys = [(r["OrderId"], r["RouteId"], r["order_as_of_date"]) for r in rows]
            time_series_map = _get_time_series(self._mgr, route_keys)

        orders = self._assemble_report(rows, time_series_map)

        return TcaReport(
            filters=_filters_to_dict(filters),
            total_orders=total, offset=filters.offset, limit=filters.limit,
            orders=orders,
        )

    def build_scorecard(self, filters: ScorecardFilters) -> ScorecardReport:
        """Build broker/strategy cohort scorecard over completed TCA routes."""
        cohort = (filters.cohort or "broker_strategy").strip().lower()
        if cohort not in SCORECARD_COHORTS:
            raise ValueError(
                f"Unsupported scorecard cohort {cohort!r}; "
                f"expected one of {SCORECARD_COHORTS}"
            )
        min_sample = max(1, int(filters.min_sample_size or 1))
        max_routes = max(1, int(filters.max_orders or 2000))

        # P1-2：scorecard 只消费聚合字段，跳过全量时序拉取
        collected, capped, warning = self._collect_routes(filters, max_routes)

        filters_dict = _scorecard_filters_to_dict(filters)
        if warning and not collected:
            return ScorecardReport(
                filters=filters_dict, cohort=cohort,
                min_sample_size=min_sample, total_orders_considered=0,
                total_orders_capped=False, cohorts=[],
                data_source_warning=warning,
            )

        # 026 阶段二：仅环境 cohort 才取环境数据（非环境 cohort 零额外查询）
        env_by_route = None
        if cohort in ENV_DIMENSIONS and collected:
            env_by_route = self._build_env_context(collected)
            # 降级必须可见：可得率随 scorecard payload 披露（plan §4.3 硬约束）
            filters_dict = {
                **filters_dict,
                "env_coverage": env_coverage(collected, env_by_route),
            }

        cohorts = _aggregate_cohorts(collected, cohort, min_sample, env_by_route)
        return ScorecardReport(
            filters=filters_dict, cohort=cohort,
            min_sample_size=min_sample,
            total_orders_considered=len(collected),
            total_orders_capped=capped, cohorts=cohorts,
            data_source_warning=warning,
        )

    def _collect_routes(
        self, filters: ScorecardFilters, max_routes: int,
    ) -> tuple[list[TcaRouteSummary], bool, Optional[str]]:
        """分页收集作用域内路由（scorecard 与评估层共用的取数范式）。

        P1-2：只消费聚合字段，跳过全量时序拉取；达 ``max_routes`` 时在**路由边界**
        截断并置 ``capped=True``。返回 ``(routes, capped, data_source_warning)``。
        """
        page_size = min(500, max_routes)
        collected: list[TcaRouteSummary] = []
        warning: Optional[str] = None
        capped = False
        offset = 0
        while True:
            base_filters = TcaFilters(
                order_ids=filters.order_ids, algo=filters.algo,
                start_date=filters.start_date, end_date=filters.end_date,
                broker=filters.broker, symbol=filters.symbol,
                exchange=filters.exchange,
                aggregation="per_order", limit=page_size, offset=offset,
            )
            page = self.build_tca_report(base_filters, include_time_series=False)
            if page.data_source_warning and not collected:
                warning = page.data_source_warning
            collected.extend(page.orders)
            if len(collected) >= max_routes:
                collected = collected[:max_routes]
                if page.total_orders > max_routes:
                    capped = True
                break
            if len(collected) >= page.total_orders or not page.orders:
                break
            offset += page.limit
        return collected, capped, warning

    def build_evaluation_report(
        self,
        filters: ScorecardFilters,
        *,
        granularity: str = "day",
        correction: str = "bh",
        alpha: float = 0.05,
        min_group_sample: int = DEFAULT_MIN_GROUP_SAMPLE,
        max_routes: int = 2000,
        bootstrap: int = DEFAULT_REPORT_BOOTSTRAP,
    ) -> dict[str, Any]:
        """算法执行质量综合评估报告（027）。

        **唯一输入是时间范围与作用域过滤** —— 比较维度、基准、检验方法均不由调用方
        选择（遍历全部维度、并列全部基准与方法）。这是 027 相对 026 的核心形态修正：
        026 的「用户选维度 / 基准 / 方法」形态与需求错位。

        第二处修正是可比性：不再有「不可比即拒绝输出」的终止态。组间比较改为在
        **控制维度的共同层内**进行、按层样本量加权合并，可信度以 ``confidence`` /
        ``coverage`` 显式披露（原因见 ``evaluation.comparability`` 模块说明）。
        """
        resolved_granularity = rm.validate_granularity(granularity)
        # 仅对「真实取数」启用缓存：测试或调用方替换 _collect_routes 时，
        # 同一筛选可能对应不同内存数据，必须跳过缓存避免串结果。
        real_collector = TcaQueryService._collect_routes
        collector = getattr(self._collect_routes, "__func__", None)
        cache_key: Optional[str] = None
        db_signature = self._db_cache_signature() if collector is real_collector else "disabled"
        if collector is real_collector and db_signature != "unavailable":
            cache_key = TcaCacheManager.make_key(
                "evaluation:report",
                {
                    "filters": _scorecard_filters_to_dict(filters),
                    "granularity": resolved_granularity,
                    "correction": correction,
                    "alpha": alpha,
                    "min_group_sample": min_group_sample,
                    "max_routes": max_routes,
                    "bootstrap": bootstrap,
                    "db": db_signature,
                },
            )
            cached = _EVALUATION_CACHE.get(cache_key)
            if cached is not None:
                return copy.deepcopy(cached)

        routes, capped, warning = self._collect_routes(filters, max_routes)
        env_by_route = self._build_env_context(routes)

        payload = build_evaluation_report(
            routes, env_by_route,
            start_date=filters.start_date or "",
            end_date=filters.end_date or "",
            granularity=resolved_granularity,
            min_group_sample=min_group_sample,
            correction=correction,
            alpha=alpha,
            bootstrap=bootstrap,
        )
        payload["filters"] = _scorecard_filters_to_dict(filters)
        payload["total_routes_considered"] = len(routes)
        payload["total_routes_capped"] = capped
        payload["data_source_warning"] = warning
        if cache_key is not None:
            _EVALUATION_CACHE.set(
                cache_key, copy.deepcopy(payload), ttl=_EVALUATION_CACHE_TTL,
            )
        return payload

    def _db_cache_signature(self) -> str:
        """TCA 库签名（fill_bdib 真实路径 + processed_fills + raw_bdib 主库/WAL）。

        评估环境分层还读取 processed_fills 与 raw_bdib；任一源库更新或测试换库时
        缓存自动失效。
        """
        conn = None
        try:
            conn = self._mgr.get_connection("fill_bdib", AccessTier.READ)
            rows = conn.execute("PRAGMA database_list").fetchall()
            path = next((str(r[2]) for r in rows if r[1] == "main" and r[2]), "")
            if not path:
                return str(Config.DATA_DIR)
            paths = tuple(dict.fromkeys((
                Path(path),
                Path(Config.PROCESSED_FILLS_DB),
                Path(Config.RAW_BDIB_DB),
            )))
            return db_set_signature(paths)
        except Exception:
            return "unavailable"
        finally:
            if conn is not None:
                conn.close()

    def build_broker_scores(
        self, filters: ScorecardFilters, *, max_routes: int = 2000,
    ) -> dict[str, Any]:
        """券商分项得分快照（DL-24/217）；与评估报告共用取数口径。"""
        routes, capped, warning = self._collect_routes(filters, max_routes)
        ranking = rank_brokers(routes, metric=BENCHMARK_METRICS[PRIMARY_BENCHMARK])
        payload = build_broker_scores(
            routes,
            ranking,
            as_of=datetime.now(timezone.utc).isoformat(timespec="seconds"),
            window_start=filters.start_date or "",
            window_end=filters.end_date or "",
            spec_version=REPORT_SPEC_VERSION,
            benchmark=PRIMARY_BENCHMARK,
        )
        payload["total_routes_considered"] = len(routes)
        payload["total_routes_capped"] = capped
        payload["data_source_warning"] = warning
        return payload

    def attach_evaluation_summary(
        self, report: dict[str, Any], filters: TcaFilters,
    ) -> None:
        """为报告 dict 就地附加 027 评估章节（``report["evaluation"]``）。

        与 `POST /api/tca/evaluation/report` 使用**同一编排函数** —— plan §2.2 硬约束：
        报告内嵌与独立视图消费同一份 payload，禁止各自拼装（否则形成两套口径）。

        评估不可得时置 ``None`` 且**不抛错**：评估是报告的附加章节，其失败不应使
        整份报告不可用（与各小节可独立降级的既有约定一致）。
        """
        try:
            report["evaluation"] = self.build_evaluation_report(
                ScorecardFilters(
                    start_date=getattr(filters, "start_date", None),
                    end_date=getattr(filters, "end_date", None),
                    broker=getattr(filters, "broker", None),
                    algo=getattr(filters, "algo", None),
                    symbol=getattr(filters, "symbol", None),
                    exchange=getattr(filters, "exchange", None),
                    order_ids=getattr(filters, "order_ids", None),
                ),
                granularity=(report.get("filters") or {}).get("granularity", "day"),
            )
        except Exception as exc:  # noqa: BLE001 - 评估章节不阻断报告生成
            logger.warning("评估摘要构建失败，报告将不含评估章节: %s", exc)
            report["evaluation"] = None

    def _build_env_context(
        self, routes: list[TcaRouteSummary],
    ) -> dict[tuple[str, str, str], Any]:
        """构建「路由键 → 环境上下文」（026 阶段二，仅环境 cohort 调用）。

        取数范围取所选路由的**实际日期跨度**（而非全报告期），避免无谓扫描；任一来源
        不可得都不阻断 scorecard —— 返回空映射即整体回退代理口径（L3）并记录警告，
        与「静默丢样本比降级更有害」的取舍一致。
        """
        dates = sorted({r.order_as_of_date for r in routes if r.order_as_of_date})
        if not dates:
            return {}
        try:
            return build_route_env_context(self._mgr, routes, dates[0], dates[-1])
        except Exception as exc:  # noqa: BLE001 - 环境数据不可得不应阻断 scorecard
            logger.warning("环境上下文构建失败，回退代理口径: %s", exc)
            return {}

    def build_order_report(self, filters: TcaFilters) -> list[TcaOrderAggregate]:
        """将路由级 TCA 结果聚合为 order 级汇总（003-tca-core-benchmarks）。

        聚合规则（见 docs/archive/2026-09-16/003-tca-core-benchmarks/plan.md §3.2）:
        - 货币成本: SUM
        - 价格基准: 最早 route（按 order_as_of_date + RouteId 排序稳定取首）
        - bps 绩效: 成交额加权平均 (权重 = fill × p_avg)
        - 完成率: Σfill / Σroute_shares
        - 风险: order 取 max（保守）
        - 时点: min(route 历时) / 最大成交额 route 的历时

        P1-1 整改：聚合在全部匹配 route 上完成（流式分页收集），不再叠加
        route 级 limit/offset —— 跨页订单不会再出现半截聚合；分页语义由
        调用方对聚合结果切片实现。达到 _ORDER_AGG_MAX_ORDERS 上限时在
        订单边界截断（结果只含完整订单）。

        仅当 TCA_ORDER_AGG_ENABLED 开启时聚合（否则返回空列表）。
        """
        if not Config.TCA_ORDER_AGG_ENABLED:
            return []

        filters = _resolve_date_defaults(filters)
        aggregates: list[TcaOrderAggregate] = []
        for (order_id, oad), routes in self._iter_route_groups(filters):
            aggregates.append(self._aggregate_order(order_id, oad, routes))
            if len(aggregates) >= _ORDER_AGG_MAX_ORDERS:
                logger.warning(
                    "order 聚合达到上限 %d，结果在订单边界截断",
                    _ORDER_AGG_MAX_ORDERS,
                )
                break
        return aggregates

    def _iter_route_groups(
        self, filters: TcaFilters,
    ) -> Iterator[tuple[tuple[str, str], list[dict]]]:
        """按页拉取匹配 route 并按 (OrderId, order_as_of_date) 逐组 yield。

        依赖 _get_tca_route_summaries 的稳定排序
        （order_as_of_date DESC, OrderId, RouteId）：同一订单的全部 route
        连续出现，遇到新 key 即前一组完整、可安全聚合——既保证跨页订单
        聚合正确（P1-1），又无需把全表行载入内存。
        """
        offset = 0
        group: list[dict] = []
        group_key: Optional[tuple[str, str]] = None
        while True:
            page_filters = TcaFilters(
                order_ids=filters.order_ids, algo=filters.algo,
                start_date=filters.start_date, end_date=filters.end_date,
                broker=filters.broker, symbol=filters.symbol,
                exchange=getattr(filters, "exchange", None),
                aggregation="aggregated", limit=_ROUTE_PAGE_SIZE, offset=offset,
            )
            rows, total = _get_tca_route_summaries(self._mgr, page_filters)
            if not rows:
                break
            for r in rows:
                key = (r["OrderId"], r["order_as_of_date"])
                if group_key is not None and key != group_key:
                    yield group_key, group
                    group = []
                group_key = key
                group.append(r)
            offset += _ROUTE_PAGE_SIZE
            if len(rows) < _ROUTE_PAGE_SIZE or offset >= total:
                break
        if group and group_key is not None:
            yield group_key, group

    @staticmethod
    def _aggregate_order(order_id: str, oad: str, routes: list[dict]) -> TcaOrderAggregate:
        """按聚合策略合并单订单的多条 route。"""
        route_shares = sum(
            (_as_number(r.get("RouteShares")) or 0) for r in routes
        )
        fill = sum((_as_number(r.get("fill")) or 0) for r in routes)

        return TcaOrderAggregate(
            OrderId=order_id,
            order_as_of_date=oad,
            equ_ticker=_first_value(routes, "equ_ticker"),
            Exchange=_first_value(routes, "Exchange"),
            Side=_first_value(routes, "Side"),
            Broker=_first_value(routes, "Broker"),
            algo=_first_value(routes, "algo"),
            TraderName=_first_value(routes, "TraderName"),
            route_count=len(routes),
            fill_count=sum((_as_number(r.get("fill_count")) or 0) for r in routes),
            delay_cost=_sum_numbers(routes, "delay_cost"),
            trading_cost=_sum_numbers(routes, "trading_cost"),
            opportunity_cost=_sum_numbers(routes, "opportunity_cost"),
            wagner_is=_sum_numbers(routes, "wagner_is"),
            p_arrival=_first_value(routes, "p_arrival"),
            p_decision=_first_value(routes, "p_decision"),
            p_close=_first_value(routes, "p_close"),
            arrival_cost_bps=_weighted_bps(routes, "arrival_cost_bps"),
            close_cost_bps=_weighted_bps(routes, "close_cost_bps"),
            wagner_is_bps=_weighted_bps(routes, "wagner_is_bps"),
            temp_impact_5min_bps=_weighted_bps(routes, "temp_impact_5min_bps"),
            temp_impact_10min_bps=_weighted_bps(routes, "temp_impact_10min_bps"),
            temp_impact_30min_bps=_weighted_bps(routes, "temp_impact_30min_bps"),
            perm_impact_bps=_weighted_bps(routes, "perm_impact_bps"),
            fill=fill if fill > 0 else None,
            route_shares=route_shares if route_shares > 0 else None,
            # 完成率：订单级唯一口径 Σfill/ΣRouteShares×100（不再复用 par_rate 字段）
            fill_pct=rm.completion_pct(fill, route_shares),
            # 参与率：多路由不可求和，取组内最大路由参与率（与订单参与率探针同口径）
            par_rate=_max_number(routes, "par_rate"),
            cost_stddev=_max_number(routes, "cost_stddev"),
            cost_p95=_max_number(routes, "cost_p95"),
            cost_cvar=_max_number(routes, "cost_cvar"),
            order_duration_sec=_max_number(routes, "order_duration_sec"),
            exec_rate_shares_per_min=(
                (fill / max(_max_number(routes, "order_duration_sec") or 1, 1) * 60.0)
                if _max_number(routes, "order_duration_sec")
                else None
            ),
            recovery_truncated=max((_as_number(r.get("recovery_truncated")) or 0) for r in routes) if routes else None,
        )

    def _assemble_report(
        self, route_rows: list[dict], time_series_map: dict,
    ) -> list[TcaRouteSummary]:
        """将 tca_route_summary 行转换为 TcaRouteSummary 对象。"""
        summaries: list[TcaRouteSummary] = []
        for r in route_rows:
            key = (r["OrderId"], r["RouteId"], r["order_as_of_date"])
            ts = time_series_map.get(key, [])
            summaries.append(self._row_to_route_summary(r, ts))
        return summaries

    def _row_to_route_summary(self, row: dict, time_series: list[dict]) -> TcaRouteSummary:
        """把数据库行映射为 TcaRouteSummary 数据类。"""
        # 将数据库行中的字段名直接映射到 TcaRouteSummary；时序数据作为额外字段
        # 附加在返回的 dict 中供前端使用（不在数据类定义内）。
        data = {k: row.get(k) for k in TcaRouteSummary.__dataclass_fields__}
        # 清理 NaN
        for k, v in data.items():
            if isinstance(v, float) and v != v:
                data[k] = None
        # 时序数据作为额外字段注入
        data["time_series"] = time_series
        return TcaRouteSummary(**data)

