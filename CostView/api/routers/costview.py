"""
CostView TCA router — /api/tca/* endpoints.

Provides:
  POST /api/tca/analyze          — run TCA analysis with optional filters

Data constraint: CostView 为只读消费方——全部指标经 `data_access`（`mode=ro`
连接）从 TCA 预计算表 `tca_route_summary` 派生，分析过程中不做任何外部
API 调用，也不写任何数据库。
"""

from __future__ import annotations

import logging
import re
from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from data_access.config import Config as DataAccessConfig
# 2026-09-16：契约类型统一从 platform_data.contracts 导入（此前经
# platform_data.adapters 的兼容 re-export，与「跨域数据类型只从契约包导入」规则冲突）。
from platform_data.contracts import (
    SCORECARD_COHORTS,
    ScorecardFilters,
    ScorecardReport,
    TcaFilters,
    TcaOrderAggregate,
    TcaReport,
    TcaRouteSummary,
)
from platform_data.regime_query import (
    get_latest_regime_date,
    get_regime_distribution,
)
from CostView.api.concurrency import QueryTimeoutError, run_bounded
from CostView.src.tca_query_service import TcaQueryService
from CostView.src.tca_utils import business_days_lag
from CostView.src.tca_utils import filters_to_dict as _filters_to_dict
from CostView.src.tca_utils import resolve_date_defaults



logger = logging.getLogger(__name__)
router = APIRouter(tags=["CostView TCA"])
_analytics = TcaQueryService()


# ── Pydantic request/response models ─────────────────────────────────────────

class TcaFilterPayload(BaseModel):
    """Flexible filter input — all fields optional.

    algo / broker / symbol 同时接受单值字符串与数组（多值 → IN），与
    Report / Trader / Brief 侧同口径：共用筛选面板对同一字段逻辑统一。
    """
    order_ids: Optional[list[str]] = Field(
        default=None,
        description="Specific order IDs to include",
        max_length=500,
    )
    algo: Optional[str | list[str]] = Field(
        default=None,
        description="Algorithm name(s) e.g. VWAP, TWAP, POV",
    )
    start_date: Optional[str] = Field(
        default=None, pattern=r"^\d{8}$",
        description="Start date YYYYMMDD"
    )
    end_date: Optional[str] = Field(
        default=None, pattern=r"^\d{8}$",
        description="End date YYYYMMDD"
    )
    broker: Optional[str | list[str]] = Field(default=None)
    symbol: Optional[str | list[str]] = Field(
        default=None,
        description="Bloomberg equity ticker(s) e.g. AAPL US Equity"
    )
    exchange: Optional[str | list[str]] = Field(
        default=None,
        description="Market scope (Exchange IN, case-insensitive) e.g. US / HK",
    )

    @field_validator("order_ids")
    @classmethod
    def validate_order_ids(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if v is not None and len(v) > 500:
            raise ValueError("order_ids must not exceed 500 entries")
        return v


class TcaAnalyzeRequest(BaseModel):
    filters: TcaFilterPayload = Field(default_factory=TcaFilterPayload)
    aggregation: str = Field(
        default="per_order",
        pattern=r"^(per_order|aggregated)$",
    )
    limit: int = Field(default=50, ge=1, le=500)
    offset: int = Field(default=0, ge=0)
    # P2-3 余项：表格场景可不拉取每订单全日时序（响应体积显著下降）；
    # 默认 True 保持向后兼容（前端图表依赖 time_series）
    include_time_series: bool = Field(
        default=True,
        description="是否附带你订单的全日时序数据（图表场景开启，表格场景可关闭）",
    )


class TcaAnalyzeResponse(BaseModel):
    success: bool
    data: Optional[dict] = None
    message: str = ""


class ScorecardRequest(BaseModel):
    """Broker/strategy cohort scorecard request."""
    cohort: str = Field(
        default="broker_strategy",
        description=f"Cohort dimension; one of {list(SCORECARD_COHORTS)}",
    )
    filters: TcaFilterPayload = Field(default_factory=TcaFilterPayload)
    min_sample_size: int = Field(default=10, ge=1, le=1000)
    max_orders: int = Field(default=2000, ge=1, le=10000)

    @field_validator("cohort")
    @classmethod
    def validate_cohort(cls, v: str) -> str:
        v = (v or "").strip().lower()
        if v not in SCORECARD_COHORTS:
            raise ValueError(
                f"cohort must be one of {list(SCORECARD_COHORTS)}"
            )
        return v


class ScorecardResponse(BaseModel):
    success: bool
    data: Optional[dict] = None
    message: str = ""


# ── Endpoints ─────────────────────────────────────────────────────────────────

def _default_query_date(f: TcaFilterPayload) -> Optional[str]:
    """仅当请求未显式指定日期/订单时，返回默认目标日期（上一工作日）。

    显式给出过滤条件的查询不做自动跑数探测。
    """
    if f.start_date or f.end_date or f.order_ids:
        return None
    resolved = resolve_date_defaults(TcaFilters())
    return resolved.start_date


def _apply_default_query_date(f: TcaFilterPayload) -> Optional[str]:
    """把「默认查询日」落到库内当前可用的最新交易日。

    未显式指定日期/订单时，名义默认日（上一工作日）在每天管道产出前还没有
    数据；若因此直接 503，Overview / Analysis / Scorecard / Evaluation 四个
    默认落地页会在数据产出前集体不可用（且 Scorecard/Evaluation 会把
    「当日无数据」误报成「整表为空、pipeline stage 5.5 未运行」）。
    这里回退到库内最新数据日，并**改写请求筛选**，使 build_* 用同一日查询；
    库内完全无数据时才抛 503，message 使用与 analyze 一致的准确文案。

    返回 ``None``：显式筛选或名义默认日已有数据，无需处理；
    返回 ``YYYYMMDD``：已回退到该最新数据日。
    """
    nominal = _default_query_date(f)
    if nominal is None or _analytics.has_data_for_date(nominal):
        return None
    latest = _analytics.get_latest_tca_date()
    if latest:
        f.start_date = latest
        f.end_date = latest
        logger.info(
            "默认查询日 %s 无数据，回退到库内最新数据日 %s", nominal, latest,
        )
        return latest
    raise HTTPException(
        status_code=503,
        detail={
            "code": "data_not_ready",
            "message": (
                f"{nominal} 数据尚未生成。数据更新维护已迁独立项目 "
                "EMSXDataPipeline；请通过其 Runner（POST /run）触发后再查询。"
            ),
        },
    )


@router.post("/api/tca/analyze", response_model=TcaAnalyzeResponse)
async def analyze_tca(request: TcaAnalyzeRequest, raw_request: Request):
    """Run TCA analysis over the filtered order set.

    All metrics are derived from the local fill and BDIB SQLite databases.
    No Bloomberg or external API calls are made during this endpoint.

    Returns a structured report with flat per-route summaries (34 fields each).

    两种「空结果」语义严格区分（2026-09-21 整改）：

    - **数据未就绪** —— 未显式指定日期且名义默认日（上一工作日）无数据时，
      先回退到库内最新数据日；库内完全无数据（表缺失 / 整表为空）：返回
      503 ``data_not_ready``；
    - **筛选零匹配** —— 库内有数据、但本次过滤条件命中 0 行：返回 200 且
      ``total_orders=0``，并随 payload 下发 ``data_source_warning`` 供前端提示。
      此前两者共用 503，用户按自己的条件筛不出数据时会看到"数据未生成"，
      经全局 5xx 遮蔽后更是只剩 "Internal server error"。
    """

    f = request.filters
    _apply_default_query_date(f)
    filters = TcaFilters(
        order_ids=f.order_ids,
        algo=f.algo,
        start_date=f.start_date,
        end_date=f.end_date,
        broker=f.broker,
        symbol=f.symbol,
        exchange=f.exchange,
        aggregation=request.aggregation,
        limit=request.limit,
        offset=request.offset,
    )

    try:
        # P2 并发护栏：线程池卸载 + 信号量限流 + 超时，防止重查询阻塞事件循环
        report = await run_bounded(
            _analytics.build_tca_report,
            filters, include_time_series=request.include_time_series,
        )
    except QueryTimeoutError as exc:
        raise HTTPException(status_code=503, detail={"code": "query_timeout", "message": str(exc)})
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_source_unavailable",
                "message": f"CostView database not found: {exc}. Run the data pipeline first.",
            },
        )
    except Exception as exc:
        logger.error(f"TCA analysis failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"TCA analysis error: {exc}")

    # 零匹配 ≠ 数据未就绪：build_tca_report 在「本次过滤条件命中 0 行」时同样置
    # data_source_warning，此前一律当 503，用户按自己的条件筛不出数据时会被
    # 误导为「数据未生成」。仅当库内确实无任何数据（表缺失 / 整表为空）才 503；
    # 筛选零匹配走 200 + total_orders=0，warning 随 payload 显式下发。
    latest_date = _analytics.get_latest_tca_date()
    if report.data_source_warning and latest_date is None:
        raise HTTPException(
            status_code=503,
            detail={"code": "data_not_ready", "message": report.data_source_warning},
        )

    # Serialize dataclasses to dict
    report_dict = _serialize_report(report)
    if report.data_source_warning:
        return TcaAnalyzeResponse(
            success=True,
            data=report_dict,
            message=(
                f"该筛选条件下无匹配路由（库内最新数据日 {latest_date}）；"
                "total_orders=0 仅表示本次条件未命中，不代表数据未生成。"
            ),
        )
    return TcaAnalyzeResponse(
        success=True,
        data=report_dict,
        message=f"TCA report: {report.total_orders} routes matched",
    )


@router.post("/api/tca/analyze-orders", response_model=TcaAnalyzeResponse)
async def analyze_tca_orders(request: TcaAnalyzeRequest):
    """Run TCA analysis aggregated at order level (003-tca-core-benchmarks).

    Aggregates per-route TCA metrics to order level via the documented
    aggregation strategy (SUM for currency costs, turnover-weighted for
    bps, first-route for price benchmarks, etc.). Gated by
    TCA_ORDER_AGG_ENABLED — when disabled returns empty orders.

    P1-1 整改：聚合在全部匹配 route 上完成后，limit/offset 才作用于
    聚合后的订单切片；total_orders 为真实聚合订单总数（此前分页发生在
    route 层，跨页订单会产生半截聚合指标）。
    """
    f = request.filters
    filters = TcaFilters(
        order_ids=f.order_ids,
        algo=f.algo,
        start_date=f.start_date,
        end_date=f.end_date,
        broker=f.broker,
        symbol=f.symbol,
        exchange=f.exchange,
        aggregation="aggregated",
        limit=request.limit,
        offset=request.offset,
    )

    # P0 整改（降级可见性）：TCA_ORDER_AGG_ENABLED 关闭时此前返回
    # success=True + 空 orders，与"业务上确实无数据"无法区分，属静默误导。
    # 现显式携带 order_agg_enabled 标志与说明文案；调用方应检查该标志，
    # 而不是把空列表当成"无匹配订单"。
    if not DataAccessConfig.TCA_ORDER_AGG_ENABLED:
        return TcaAnalyzeResponse(
            success=True,
            data={
                "filters": _filters_to_dict(filters),
                "total_orders": 0,
                "offset": request.offset,
                "limit": request.limit,
                "generated_at": datetime.now().isoformat(),
                "orders": [],
                "order_agg_enabled": False,
            },
            message=(
                "订单级 TCA 未启用 (TCA_ORDER_AGG_ENABLED=0)，"
                "orders 为空不代表无匹配数据；可用 /api/tca/analyze 查询路由级结果。"
            ),
        )

    # 与 analyze 一致的默认日期数据探测：未显式过滤且默认日期数据未生成 → 503
    default_date = _default_query_date(f)
    if default_date and not _analytics.has_data_for_date(default_date):
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_not_ready",
                "message": (
                    f"{default_date} 数据尚未生成。数据更新维护已迁独立项目 "
                    "EMSXDataPipeline；请通过其 Runner（POST /run）触发后再查询。"
                ),
            },
        )

    try:
        # P2 并发护栏：与 analyze 同一套限流/超时语义
        aggregates = await run_bounded(_analytics.build_order_report, filters)
    except QueryTimeoutError as exc:
        raise HTTPException(status_code=503, detail={"code": "query_timeout", "message": str(exc)})
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_source_unavailable",
                "message": f"CostView database not found: {exc}. Run the data pipeline first.",
            },
        )
    except Exception as exc:
        logger.error(f"TCA order aggregation failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"TCA order aggregation error: {exc}")

    # 分页作用于聚合结果（切片），total_orders 为真实聚合订单总数
    total_orders = len(aggregates)
    page = aggregates[request.offset:request.offset + request.limit]

    return TcaAnalyzeResponse(
        success=True,
        data={
            "filters": _filters_to_dict(filters),
            "total_orders": total_orders,
            "offset": request.offset,
            "limit": request.limit,
            "generated_at": datetime.now().isoformat(),
            "orders": [_serialize_order_aggregate(a) for a in page],
            "order_agg_enabled": True,
        },
        message=f"TCA order report: {len(page)} of {total_orders} orders matched",
    )



@router.post("/api/tca/scorecard", response_model=ScorecardResponse)
async def analyze_scorecard(request: ScorecardRequest):
    """Build a broker/strategy cohort scorecard.

    Aggregates per-route TCA metrics across the requested cohort dimension
    (broker, strategy, broker_strategy, asset_class, time_of_day,
    liquidity_adv20, or volatility). Cohorts with fewer than
    ``min_sample_size`` routes carry a sample_size_warning so the frontend
    can de-emphasize them rather than display unstable rankings.
    """

    f = request.filters
    # 与 analyze 同口径：名义默认日无数据时回退到库内最新数据日，
    # 避免午夜后把「当日未产出」误判成「整表为空、stage 5.5 未运行」。
    _apply_default_query_date(f)
    filters = ScorecardFilters(
        cohort=request.cohort,
        order_ids=f.order_ids,
        algo=f.algo,
        start_date=f.start_date,
        end_date=f.end_date,
        broker=f.broker,
        symbol=f.symbol,
        exchange=f.exchange,
        min_sample_size=request.min_sample_size,
        max_orders=request.max_orders,
    )
    try:
        # P2 并发护栏：与 analyze 同一套限流/超时语义
        report = await run_bounded(_analytics.build_scorecard, filters)
    except QueryTimeoutError as exc:
        raise HTTPException(status_code=503, detail={"code": "query_timeout", "message": str(exc)})
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_source_unavailable",
                "message": f"CostView database not found: {exc}. Run the data pipeline first.",
            },
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:  # pragma: no cover - defensive
        logger.error(f"Scorecard analysis failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Scorecard error: {exc}")

    if report.data_source_warning and not report.cohorts:
        raise HTTPException(
            status_code=503,
            detail={"code": "data_not_ready", "message": report.data_source_warning},
        )

    return ScorecardResponse(
        success=True,
        data=_serialize_scorecard(report),
        message=(
            f"Scorecard across {len(report.cohorts)} {request.cohort} cohort(s) "
            f"({report.total_orders_considered} routes)"
        ),
    )



# ── 027：算法执行质量综合评估报告 ─────────────────────────────────────────────

class EvaluationReportRequest(BaseModel):
    """综合评估报告请求。

    **只有时间范围与作用域过滤** —— 比较维度、基准、检验方法均不由调用方选择：
    维度遍历全部、基准与方法并列呈现。这是 027 对 026「选维度 / 选基准 / 选方法」
    形态的修正（026 的 `/api/tca/evaluation/compare` 已随之移除）。
    """

    filters: TcaFilterPayload = Field(default_factory=TcaFilterPayload)
    granularity: str = Field(
        default="day",
        description="趋势与稳定性小节的聚合粒度：day / week（ISO 周）/ month",
    )


class EvaluationReportResponse(BaseModel):
    success: bool
    data: Optional[dict] = None
    message: str = ""


@router.post("/api/tca/evaluation/report", response_model=EvaluationReportResponse)
async def evaluation_report(request: EvaluationReportRequest):
    """算法执行质量综合评估报告（027）。

    输出覆盖六个内容领域：

    - ``dimensions``：7 个比较维度逐一的「各组 vs 其余」，含层内加权差异、可信区间、
      t / KS / χ² 三方法 p 值与 BH 校正后 p、置信度与层覆盖率；
    - ``trend``：按粒度的成本趋势与稳定性；
    - ``risk``：各基准的波动、CVaR、p95 与尾部占比；
    - ``market``：分市场执行质量；
    - ``credibility``：覆盖率、环境可得率、校正方式等披露。

    与 026 的两处关键差别：

    1. **无「不可比」终止态** —— 组间比较在控制维度的**共同层内**进行、按层样本量
       加权合并，可信度以 ``confidence`` / ``coverage`` 披露，而不是拒绝输出结论
       （026 的整体分布门禁在真实数据上恒为拒绝，见 `evaluation/comparability.py`）；
    2. **无可选择项** —— 唯一输入是时间范围（+ 作用域过滤与粒度）。

    门控关闭（``TCA_EVAL_ENABLED=0``）时返回**显式不可用**，不回退到未校验的均值比较。
    """
    if not DataAccessConfig.TCA_EVAL_ENABLED:
        return EvaluationReportResponse(
            success=True,
            data={"enabled": False, "sections": None},
            message=(
                "评估层未启用 (TCA_EVAL_ENABLED=0)；sections 为空不代表无数据，"
                "且不提供未校验的均值比较作为回退。"
            ),
        )

    f = request.filters
    # 与 analyze / scorecard 同口径：默认日无数据时回退到库内最新数据日。
    _apply_default_query_date(f)
    filters = ScorecardFilters(
        order_ids=f.order_ids,
        algo=f.algo,
        start_date=f.start_date,
        end_date=f.end_date,
        broker=f.broker,
        symbol=f.symbol,
        exchange=f.exchange,
    )
    try:
        data = await run_bounded(
            _analytics.build_evaluation_report,
            filters,
            granularity=request.granularity,
            max_routes=DataAccessConfig.TCA_EVAL_MAX_ROUTES,
        )
    except QueryTimeoutError as exc:
        raise HTTPException(status_code=503, detail={"code": "query_timeout", "message": str(exc)})
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_source_unavailable",
                "message": f"CostView database not found: {exc}. Run the data pipeline first.",
            },
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:  # pragma: no cover - defensive
        logger.error(f"Evaluation report failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Evaluation error: {exc}")

    data["enabled"] = True
    blocks = (data.get("sections") or {}).get("dimensions") or []
    return EvaluationReportResponse(
        success=True,
        data=data,
        message=(
            f"评估完成：{len(blocks)} 个比较维度，"
            f"{data.get('total_routes_considered', 0)} 条路由"
            f"（主基准 {data.get('primary_benchmark')}）"
        ),
    )


@router.get("/api/tca/broker-scores", response_model=EvaluationReportResponse)
async def broker_scores(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    broker: Optional[str] = None,
    algo: Optional[str] = None,
    exchange: Optional[str] = None,
):
    """券商分项得分快照（DL-24/217）；只出分项，不合成（D-5）。"""
    if not DataAccessConfig.TCA_EVAL_ENABLED:
        return EvaluationReportResponse(
            success=True,
            data={"enabled": False, "snapshots": []},
            message="评估层未启用 (TCA_EVAL_ENABLED=0)；不提供未校验的分项得分。",
        )

    filters = ScorecardFilters(
        start_date=start_date, end_date=end_date, broker=broker, algo=algo,
        exchange=exchange,
    )
    try:
        data = await run_bounded(
            _analytics.build_broker_scores,
            filters,
            max_routes=DataAccessConfig.TCA_EVAL_MAX_ROUTES,
        )
    except QueryTimeoutError as exc:
        raise HTTPException(status_code=503, detail={"code": "query_timeout", "message": str(exc)})
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_source_unavailable",
                "message": f"CostView database not found: {exc}. Run the data pipeline first.",
            },
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:  # pragma: no cover - defensive
        logger.error(f"Broker scores failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Broker score error: {exc}")

    data["enabled"] = True
    return EvaluationReportResponse(
        success=True,
        data=data,
        message=f"券商分项快照：{len(data.get('snapshots') or [])} 个券商",
    )


# ─── WBS-08 handoff contract: CostView → ExecutionView ───────────────────────


class PinRecommendationRequest(BaseModel):
    cohort: str = Field(min_length=1, max_length=50)
    asset_class: Optional[str] = None
    broker: Optional[str] = None
    strategy: Optional[str] = None
    urgency: Optional[str] = None
    sample_size: int = Field(ge=0, le=1_000_000)
    arrival_bps: Optional[float] = None
    implementation_bps: Optional[float] = None
    severity: str = Field(default="normal")
    rationale: str = Field(default="", max_length=500)
    source_report_trace_id: Optional[str] = None


class PinRecommendationResponse(BaseModel):
    success: bool
    data: Optional[dict] = None
    message: str = ""


@router.post(
    "/api/tca/recommendations/pin",
    response_model=PinRecommendationResponse,
)
async def pin_broker_strategy_recommendation(request: PinRecommendationRequest):
    """Pin a CostView cohort conclusion as a recommendation for ExecutionView.

    ExecutionView reads pinned recommendations via
    GET /api/broker-recommendations. Keeping the publish endpoint here keeps
    write-ownership with the analytics domain.
    """
    from fastapi.responses import JSONResponse
    from platform_data import get_shared_handoff_exchange, is_handoff_redis_unavailable
    from platform_data.contracts import CostToExecutionHandoffRequest

    try:
        rec = get_shared_handoff_exchange().publish_cost_to_execution(
            CostToExecutionHandoffRequest(
                cohort=request.cohort,
                asset_class=request.asset_class,
                broker=request.broker,
                strategy=request.strategy,
                urgency=request.urgency,
                sample_size=request.sample_size,
                arrival_bps=request.arrival_bps,
                implementation_bps=request.implementation_bps,
                severity=request.severity,
                rationale=request.rationale,
                source_report_trace_id=request.source_report_trace_id,
            )
        )
    except Exception as exc:  # noqa: BLE001 - 仅 Redis 不可用转 503
        if is_handoff_redis_unavailable(exc):
            return JSONResponse(
                status_code=503,
                content={
                    "success": False,
                    "data": None,
                    "error": "handoff_redis_unavailable",
                    "message": "handoff Redis unavailable",
                },
            )
        raise
    return PinRecommendationResponse(
        success=True,
        data={
            "metadata": {
                "contract_version": rec.metadata.contract_version,
                "source": rec.metadata.source,
                "handoff_target": rec.metadata.handoff_target,
                "generated_at": rec.metadata.generated_at,
                "trace_id": rec.metadata.trace_id,
                "source_maturity": rec.metadata.source_maturity,
            },
            "cohort": rec.cohort,
            "broker": rec.broker,
            "strategy": rec.strategy,
            "severity": rec.severity,
        },
        message=f"Pinned recommendation (trace_id={rec.metadata.trace_id})",
    )


@router.get(
    "/api/tca/handoff/post-trade/{order_id}",
    response_model=PinRecommendationResponse,
)
async def get_post_trade_handoff(order_id: str):
    """Peek the ExecutionView → CostView post-trade handoff for a given order."""
    from fastapi.responses import JSONResponse
    from platform_data import get_shared_handoff_exchange, is_handoff_redis_unavailable

    try:
        handoff = get_shared_handoff_exchange().get_execution_to_cost(order_id)
    except Exception as exc:  # noqa: BLE001 - 仅 Redis 不可用转 503
        if is_handoff_redis_unavailable(exc):
            return JSONResponse(
                status_code=503,
                content={
                    "success": False,
                    "data": None,
                    "error": "handoff_redis_unavailable",
                    "message": "handoff Redis unavailable",
                },
            )
        raise
    if handoff is None:
        return PinRecommendationResponse(
            success=True,
            data=None,
            message=f"No post-trade handoff recorded for order {order_id}",
        )
    return PinRecommendationResponse(
        success=True,
        data={
            "metadata": {
                "contract_version": handoff.metadata.contract_version,
                "source": handoff.metadata.source,
                "handoff_target": handoff.metadata.handoff_target,
                "generated_at": handoff.metadata.generated_at,
                "trace_id": handoff.metadata.trace_id,
                "origin_trace_id": handoff.metadata.origin_trace_id,
                "source_maturity": handoff.metadata.source_maturity,
            },
            "order_id": handoff.order_id,
            "parent_execution_id": handoff.parent_execution_id,
            "broker": handoff.broker,
            "strategy": handoff.strategy,
            "asset_class": handoff.asset_class,
            "urgency": handoff.urgency,
            "route_ids": list(handoff.route_ids),
            "strategy_params": dict(handoff.strategy_params),
            "candidate_trace_id": handoff.candidate_trace_id,
        },
        message=f"Post-trade handoff trace_id={handoff.metadata.trace_id}",
    )


# ── Data freshness（数据新鲜度可见性，B2/B6 整改）────────────────────────────

class DataFreshnessResponse(BaseModel):
    success: bool
    data: Optional[dict] = None
    message: str = ""


def _intraday_freshness() -> dict:
    """盘中库可用性（供前端决定是否展示「当日临时」入口）。

    交易日优先取清单 ``manifest.trade_date``（管道最近一次运行日），
    避免服务器时区跨日时按 ``date.today()`` 找不到当天库文件；
    只看「文件 + 表 + 清单状态」，不读订单行，保持探测轻量。
    """
    from data_access.storage.intraday_store_reader import IntradayStoreReader

    server_today = date.today().strftime("%Y%m%d")
    trade_date = server_today
    try:
        manifest = IntradayStoreReader(server_today).load_latest_manifest()
        if manifest is not None and manifest.trade_date:
            trade_date = manifest.trade_date
        reader = IntradayStoreReader(trade_date)
        status = reader.dataset_status()
        if status not in ("ok", "empty"):
            return {
                "available": False, "trade_date": trade_date,
                "as_of": None, "stale_minutes": None,
            }
        entry = next(
            (
                item for item in (manifest.datasets if manifest else [])
                if item.dataset == "intraday_order_snapshots"
            ),
            None,
        )
        if entry is not None and entry.status not in ("ok", "partial"):
            return {
                "available": False, "trade_date": trade_date,
                "as_of": None, "stale_minutes": None,
            }
        stale = None
        for item in reader.freshness():
            if item.dataset == "intraday_order_snapshots" and item.lag_minutes >= 0:
                stale = round(item.lag_minutes, 1)
        return {
            "available": True,
            "trade_date": trade_date,
            "as_of": (entry.as_of or None) if entry is not None else None,
            "stale_minutes": stale,
            "data_status": "provisional",
            "market": (entry.market or None) if entry is not None else None,
        }
    except Exception:  # noqa: BLE001 - 盘中探测失败不得影响正式新鲜度
        return {
            "available": False, "trade_date": trade_date,
            "as_of": None, "stale_minutes": None,
        }


@router.get("/api/tca/data-freshness", response_model=DataFreshnessResponse)
async def data_freshness():
    """tca_route_summary 数据新鲜度分级（ok/warn/fail）。

    计量口径与数据管道 SLA 一致：滞后"交易日"数对照
    Config.FRESHNESS_WARN/FAIL_BUSINESS_DAYS（B2）。warn/fail 时记录
    WARNING 日志（B6：接 guardrail 类告警留痕，本仓只读不写 guardrail 文件）。
    数据完全缺失时 status=fail 且 latest_date=None，绝不静默伪装健康。
    """
    latest = _analytics.get_latest_tca_date()
    warn_at = DataAccessConfig.FRESHNESS_WARN_BUSINESS_DAYS
    fail_at = DataAccessConfig.FRESHNESS_FAIL_BUSINESS_DAYS

    if latest is None:
        status = "fail"
        lag: Optional[int] = None
        logger.warning("data-freshness: tca_route_summary 无任何数据 (status=fail)")
    else:
        lag = business_days_lag(latest, date.today())
        if lag >= fail_at:
            status = "fail"
            logger.warning(
                "data-freshness: 数据滞后 %d 个交易日 (latest=%s, fail 阈值=%d)",
                lag, latest, fail_at,
            )
        elif lag >= warn_at:
            status = "warn"
            logger.warning(
                "data-freshness: 数据滞后 %d 个交易日 (latest=%s, warn 阈值=%d)",
                lag, latest, warn_at,
            )
        else:
            status = "ok"

    return DataFreshnessResponse(
        success=True,
        data={
            "latest_date": latest,
            "lag_business_days": lag,
            "status": status,
            "thresholds": {"warn": warn_at, "fail": fail_at},
            "checked_at": datetime.now().isoformat(),
            "intraday": _intraday_freshness(),
        },
        message=f"数据新鲜度: {status}" + (f" (latest={latest})" if latest else " (无数据)"),
    )


# ── Capabilities（能力可见性，P3 整改）────────────────────────────────────────

class CapabilitiesResponse(BaseModel):
    success: bool
    data: dict


@router.get("/api/tca/capabilities", response_model=CapabilitiesResponse)
async def capabilities():
    """暴露当前进程的 TCA 能力开关，供前端显式提示降级/未启用状态。

    前端应据此渲染"订单级分析未启用"等提示，而不是把空结果当成业务结论。
    """
    return CapabilitiesResponse(
        success=True,
        data={
            "order_level_tca": DataAccessConfig.TCA_ORDER_AGG_ENABLED,
            "core_benchmarks": DataAccessConfig.TCA_CORE_BENCHMARKS_ENABLED,
            "risk_impact": DataAccessConfig.TCA_RISK_IMPACT_ENABLED,
            # 027：综合评估报告（分层内比较 + 多基准 / 多方法并列 + 治理）
            "evaluation": DataAccessConfig.TCA_EVAL_ENABLED,
        },
    )


# ── Regime distribution (M1/M2 view) ──────────────────────────────────────────

class RegimeDistributionRow(BaseModel):
    """One row per (date, market_code)."""
    date: str
    market_code: str
    low: int = 0
    normal: int = 0
    high: int = 0
    extreme: int = 0
    none: int = 0
    total: int = 0


class RegimeDistributionResponse(BaseModel):
    success: bool
    rows: list[RegimeDistributionRow]
    regime_dim: str
    config_version: Optional[str] = None
    start_date: str
    end_date: str
    #: 当前 active 配置下 regime 标签的最新交易日；请求区间无数据时用于说明
    #: 「数据截至哪一天」，避免把上游停更误读成页面故障。
    latest_date: Optional[str] = None


@router.get("/api/costview/regime-distribution", response_model=RegimeDistributionResponse)
async def regime_distribution(
    start_date: str,
    end_date: str,
    regime_dim: str = "vol_regime",
):
    """Return per-day fill counts grouped by regime label.

    Reads CostView/data/regime.db (active config) and aggregates
    `fill_regime_labels` over [start_date, end_date].
    """
    if regime_dim not in {"vol_regime", "liq_regime", "trend_regime"}:
        raise HTTPException(status_code=400, detail=f"unsupported regime_dim: {regime_dim}")
    # P3-5：长度校验升级为格式校验（此前任意 10 字符串可通过）
    iso_date_pattern = r"^\d{4}-\d{2}-\d{2}$"
    if not (re.match(iso_date_pattern, start_date) and re.match(iso_date_pattern, end_date)):
        raise HTTPException(status_code=400, detail="dates must be ISO YYYY-MM-DD")

    try:
        from data_access import ConnectionManager
        manager = ConnectionManager()
        rows_data = get_regime_distribution(
            start_date=start_date,
            end_date=end_date,
            regime_dim=regime_dim,
            connection_manager=manager,
        )
        latest_date = get_latest_regime_date(connection_manager=manager)
    except FileNotFoundError:
        raise HTTPException(status_code=503, detail="regime.db not built yet")

    if not rows_data:
        return RegimeDistributionResponse(
            success=True, rows=[], regime_dim=regime_dim,
            config_version=None, start_date=start_date, end_date=end_date,
            latest_date=latest_date,
        )

    config_version = rows_data[0].get("config_version")
    out: list[RegimeDistributionRow] = []
    for row in rows_data:
        out.append(RegimeDistributionRow(
            date=row["date"],
            market_code=row["market_code"],
            low=row.get("low", 0),
            normal=row.get("normal", 0),
            high=row.get("high", 0),
            extreme=row.get("extreme", 0),
            none=row.get("none_count", 0),
            total=row.get("total", 0),
        ))
    return RegimeDistributionResponse(
        success=True, rows=out, regime_dim=regime_dim,
        config_version=config_version, start_date=start_date, end_date=end_date,
        latest_date=latest_date,
    )


# ── Pipeline runner ────────────────────────────────────────────────────────────
#
# 010-extract-pipeline: 数据更新触发已迁独立项目 EMSXDataPipeline Runner，
# /api/db/update（DatabaseView）与 /api/tca/trigger-update 触发端点均已移除。


# ── Serialization helpers ─────────────────────────────────────────────────────

def _serialize_report(report: TcaReport) -> dict:
    """Convert TcaReport dataclass tree to a JSON-safe flat per-route dict."""
    return {
        "filters": report.filters,
        "total_orders": report.total_orders,
        "offset": report.offset,
        "limit": report.limit,
        "generated_at": report.generated_at,
        "orders": [_serialize_route(r) for r in report.orders],
    }


def _serialize_route(route: TcaRouteSummary) -> dict:
    """Serialize one TcaRouteSummary to a dict with snake_case keys."""
    return {
        # 源值
        "order_id": route.OrderId,
        "route_id": route.RouteId,
        "order_as_of_date": route.order_as_of_date,
        "exchange": route.Exchange,
        "account": route.Account,
        "equ_ticker": route.equ_ticker,
        "currency": route.Currency,
        "side": route.Side,
        "amount": route.Amount,
        "route_shares": route.RouteShares,
        "type": route.Type,
        "limit_price": route.LimitPrice,
        "stop_price": route.StopPrice,
        "broker": route.Broker,
        "strategy_type": route.StrategyType,
        "algo": route.algo,
        "trader_name": route.TraderName,
        # 计算指标
        "fill": route.fill,
        "fill_continuous": route.fill_continuous,
        "fill_close": route.fill_close,
        "par_rate": route.par_rate,
        "par_rate_continuous": route.par_rate_continuous,
        "par_rate_close": route.par_rate_close,
        "p_avg": route.p_avg,
        "p_avg_continuous": route.p_avg_continuous,
        "pnl_vwap": route.pnl_vwap,
        "pnl_vwap_continuous": route.pnl_vwap_continuous,
        "rpm": route.RPM,
        "rpm_continuous": route.RPM_continuous,
        "pwp_5": route.pwp_5,
        "pwp_10": route.pwp_10,
        "pwp_15": route.pwp_15,
        "pwp_20": route.pwp_20,
        "pwp_25": route.pwp_25,
        # 003-tca-core-benchmarks: Phase 0 核心基准
        "p_arrival": route.p_arrival,
        "p_close": route.p_close,
        "arrival_cost_bps": route.arrival_cost_bps,
        "close_cost_bps": route.close_cost_bps,
        "opportunity_cost": route.opportunity_cost,
        # 003-tca-core-benchmarks: Phase 1 Wagner IS / 风险 / 冲击
        "p_decision": route.p_decision,
        "delay_cost": route.delay_cost,
        "trading_cost": route.trading_cost,
        "wagner_is": route.wagner_is,
        "wagner_is_bps": route.wagner_is_bps,
        "cost_stddev": route.cost_stddev,
        "cost_p95": route.cost_p95,
        "cost_cvar": route.cost_cvar,
        "order_duration_sec": route.order_duration_sec,
        "exec_rate_shares_per_min": route.exec_rate_shares_per_min,
        "temp_impact_5min_bps": route.temp_impact_5min_bps,
        "temp_impact_10min_bps": route.temp_impact_10min_bps,
        "temp_impact_30min_bps": route.temp_impact_30min_bps,
        "perm_impact_bps": route.perm_impact_bps,
        "recovery_truncated": route.recovery_truncated,
        # CCP-20261112-sqlite.tca_route_summary：两列可空，缺失保持 None（不填 0）
        "adv_20d": route.adv_20d,
        "daily_volatility": route.daily_volatility,
        # 时序数据
        "time_series": route.time_series,
    }


def _serialize_order_aggregate(order: TcaOrderAggregate) -> dict:
    """Serialize one TcaOrderAggregate to a dict with snake_case keys.

    003-tca-core-benchmarks: order 级 TCA 汇总序列化（route 聚合）。
    """
    return {
        "order_id": order.OrderId,
        "order_as_of_date": order.order_as_of_date,
        "equ_ticker": order.equ_ticker,
        "exchange": order.Exchange,
        "side": order.Side,
        "broker": order.Broker,
        "algo": order.algo,
        "trader_name": order.TraderName,
        "route_count": order.route_count,
        "fill_count": order.fill_count,
        "delay_cost": order.delay_cost,
        "trading_cost": order.trading_cost,
        "opportunity_cost": order.opportunity_cost,
        "wagner_is": order.wagner_is,
        "p_arrival": order.p_arrival,
        "p_decision": order.p_decision,
        "p_close": order.p_close,
        "arrival_cost_bps": order.arrival_cost_bps,
        "close_cost_bps": order.close_cost_bps,
        "wagner_is_bps": order.wagner_is_bps,
        "temp_impact_5min_bps": order.temp_impact_5min_bps,
        "temp_impact_10min_bps": order.temp_impact_10min_bps,
        "temp_impact_30min_bps": order.temp_impact_30min_bps,
        "perm_impact_bps": order.perm_impact_bps,
        "fill": order.fill,
        "route_shares": order.route_shares,
        "fill_pct": order.fill_pct,
        "par_rate": order.par_rate,
        "cost_stddev": order.cost_stddev,
        "cost_p95": order.cost_p95,
        "cost_cvar": order.cost_cvar,
        "order_duration_sec": order.order_duration_sec,
        "exec_rate_shares_per_min": order.exec_rate_shares_per_min,
        "recovery_truncated": order.recovery_truncated,
    }



def _serialize_scorecard(report: ScorecardReport) -> dict:
    """Convert ScorecardReport dataclass tree to a JSON-safe dict."""
    return {
        "filters": report.filters,
        "cohort": report.cohort,
        "min_sample_size": report.min_sample_size,
        "total_orders_considered": report.total_orders_considered,
        "total_orders_capped": report.total_orders_capped,
        "generated_at": report.generated_at,
        "data_source_warning": report.data_source_warning,
        "cohorts": [
            {
                "cohort_key": c.cohort_key,
                "cohort_label": c.cohort_label,
                "sample_size": c.sample_size,
                "order_count": c.order_count,
                "avg_tracking_error_bps": c.avg_tracking_error_bps,
                "median_tracking_error_bps": c.median_tracking_error_bps,
                "p95_tracking_error_bps": c.p95_tracking_error_bps,
                "stddev_tracking_error_bps": c.stddev_tracking_error_bps,
                "avg_fill_pct": c.avg_fill_pct,
                "avg_volume_pct_interval": c.avg_volume_pct_interval,
                "avg_volume_pct_adv20": c.avg_volume_pct_adv20,
                "avg_daily_volatility": c.avg_daily_volatility,
                "avg_intraday_volatility": c.avg_intraday_volatility,
                "avg_abs_pnl_vwap_continuous_bps": c.avg_abs_pnl_vwap_continuous_bps,
                "avg_price_movement_pct": c.avg_price_movement_pct,
                "metric_coverage": c.metric_coverage,
                "data_quality_ratio": c.data_quality_ratio,
                "sample_size_warning": c.sample_size_warning,
                "anomaly_flags": list(c.anomaly_flags),
            }
            for c in report.cohorts
        ],
    }
