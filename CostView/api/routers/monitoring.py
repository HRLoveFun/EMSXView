"""CostView 监控 router — /api/tca/monitoring/* 端点。

提供：
  GET /api/tca/monitoring/bdib-health      — BDIB 数据健康（双源扫描 + 四级分级）
  GET /api/tca/monitoring/metric-coverage  — 38 项计算指标覆盖率（日期 × 指标）
  GET /api/tca/monitoring/report-summary   — TCA 可视化报告聚合数据
  GET /api/tca/monitoring/export-html      — 一键导出自包含 HTML 报告（附件下载）

时间范围二选一互斥：start_date/end_date 显式区间 或 last 预设
（day/week/month/quarter/year，默认 day）。冲突输入返回 422。
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import tempfile
import threading
import zipfile
from datetime import date, datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel

from data_access.config import Config

from CostView.api.config import parse_thresholds_query
from CostView.src.monitoring import (
    DEFAULT_GRANULARITY,
    GRANULARITIES,
    LAST_PRESETS,
    BdibHealthService,
    MetricCoverageService,
    ReportScope,
    TcaReportAggregator,
    ThresholdRules,
    TimeRange,
    ANOMALY_CSV_COLUMNS,
    ANOMALY_RULE_META,
    REPORT_SPEC,
    export_anomaly_rows_csv,
    fetch_latest_tca_date,
    get_default_thresholds,
    get_filter_options,
    get_health_safe,
    render_report_html,
    resolve_scope,
    resolve_time_range,
)
from CostView.src.monitoring import report_measure as rm
from CostView.src.monitoring.report_document import build_report_document
from CostView.src.monitoring.time_range import parse_as_of_date
from CostView.src.tca_cache import (
    SingleFlight,
    TcaCacheManager,
    db_set_signature,
    file_fingerprint,
)
# 027：报告内嵌评估章节的编排入口（与 /api/tca/evaluation/report 同一实现）
from CostView.src.tca_query_service import TcaFilters, TcaQueryService

logger = logging.getLogger(__name__)
router = APIRouter(tags=["CostView Monitoring"])

_cache = TcaCacheManager()
# 同 key 并发请求合并：避免缓存未命中时多个浏览器请求各自全量重算
_single_flight = SingleFlight()
_analytics = TcaQueryService()

# 报告聚合 / 健康扫描缓存 TTL（秒）：缓存 key 已纳入数据版本签名，源库更新后自动换 key
# 触发重算；长 TTL 只控制历史版本在 LRU/Redis 中的驻留时间，避免短 TTL 到期后
# 即使数据未变也每次从零重算（实测周报告聚合 5-6s、健康扫描 ~10s、月报告 ~18s）。
_REPORT_DATA_CACHE_TTL_SECONDS = 3600
# 健康扫描失败/超时结果的短 TTL（秒）：避免每次请求都重新阻塞等待超时
_HEALTH_SKIPPED_CACHE_TTL_SECONDS = 300
# 健康扫描后台任务的内部超时（秒）：调用方等待预算到期先返回 skipped，
# 后台任务继续跑完并把结果写回缓存，后续请求直接命中完整附录。
_HEALTH_BACKGROUND_TIMEOUT_SECONDS = 120.0
# 前台等待健康扫描结果的预算（秒）；超时不是取消任务，只是先返回 skipped。
_HEALTH_WAIT_TIMEOUT_SECONDS = 12.0
# 健康扫描在途任务：cache_key → (task, 起始 monotonic 秒)，避免超时后重复起扫描
_health_scan_tasks: dict[
    str, tuple[asyncio.Task, float, asyncio.AbstractEventLoop]
] = {}

_DATE_PATTERN = r"^\d{8}$"


class MonitoringResponse(BaseModel):
    """统一监控响应包装。"""

    success: bool
    data: Optional[dict] = None
    message: str = ""


# ── 公共参数解析 ──────────────────────────────────────────────────────────


def _resolve_range(
    start_date: Optional[str],
    end_date: Optional[str],
    last: Optional[str],
) -> TimeRange:
    """解析互斥时间范围；last=day 时注入最近数据日期。非法输入 → 422。"""
    try:
        latest = fetch_latest_tca_date() if _needs_latest(start_date, end_date, last) else None
        return resolve_time_range(start_date, end_date, last, latest_data_date=latest)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


def _needs_latest(
    start_date: Optional[str], end_date: Optional[str], last: Optional[str],
) -> bool:
    """是否需要查询最近数据日期（仅 last=day 或全默认时）。"""
    if start_date or end_date:
        return False
    return last in (None, "", "day")


def _parse_metrics(metrics: Optional[str]) -> Optional[list[str]]:
    """逗号分隔的 metrics 查询参数 → 列表。"""
    if not metrics:
        return None
    return [m.strip() for m in metrics.split(",") if m.strip()]


def _report_cache_params(
    tr: TimeRange,
    broker: Optional[str],
    algo: Optional[str],
    symbol: Optional[str],
    exchange: Optional[str],
    selected: Optional[list[str]],
    rules: ThresholdRules,
    min_fill_count: int,
    min_notional_usd: float,
    granularity: str = DEFAULT_GRANULARITY,
) -> dict:
    """report-summary 与 export-html 共用的缓存参数（P3-5：同 key 同口径）。"""
    return {
        "start": tr.start_date, "end": tr.end_date, "broker": broker,
        "algo": algo, "symbol": symbol, "exchange": exchange, "metrics": selected,
        "granularity": granularity,
        # 缓存 key 纳入解析后的阈值（sort_keys 归一化；默认阈值与未传等价同 key）
        "thresholds": rules.rules,
        "min_fill_count": min_fill_count, "min_notional_usd": min_notional_usd,
        # 缓存保留全量异常明细（不设 anomaly_limit）：
        # report-summary 响应按 REPORT_SPEC 截断，导出 CSV/HTML 使用全量
        # 报告期语义：数据截至日与预设，供报告头自证（014）
        "as_of_date": tr.as_of_date,
        "preset": tr.preset,
    }


def _build_report_sync(params: dict) -> dict:
    """同步构建报告聚合 + 评估章节（供工作线程调用，禁止在事件循环直跑）。"""
    data = TcaReportAggregator().build_report(
        params["start"], params["end"],
        broker=params["broker"], algo=params["algo"], symbol=params["symbol"],
        exchange=params["exchange"], metrics=params["metrics"],
        thresholds=params["thresholds"],
        min_fill_count=params["min_fill_count"],
        min_notional_usd=params["min_notional_usd"],
        anomaly_limit=params.get("anomaly_limit"),
        as_of_date=params.get("as_of_date"),
        preset=params.get("preset"),
        granularity=params.get("granularity", DEFAULT_GRANULARITY),
    )
    # 027：报告内嵌评估章节（与 /api/tca/evaluation/report **同一编排函数**）。
    # 附加在此处而非聚合器内部的理由：评估需要**路由级样本**，而聚合器只做 SQL 聚合；
    # 且 export-html 与 report-summary 共用本函数 → 两处口径与缓存天然一致。
    _analytics.attach_evaluation_summary(
        data,
        TcaFilters(
            start_date=params["start"], end_date=params["end"],
            broker=params["broker"], algo=params["algo"], symbol=params["symbol"],
            exchange=params.get("exchange"),
        ),
    )
    return data


def _report_data_signature() -> str:
    """TCA 报告数据版本签名（fill_bdib + processed_fills + raw_bdib 主库/WAL）。

    报告主体 / 异常 / 覆盖率读 fill_bdib，内嵌评估的环境分层还读
    processed_fills 与 raw_bdib；任一源库更新后签名变化，缓存 key 自动切换。
    """
    return db_set_signature((
        Path(Config.FILL_BDIB_DB),
        Path(Config.PROCESSED_FILLS_DB),
        Path(Config.RAW_BDIB_DB),
    ))


def _health_data_signature() -> str:
    """BDIB 健康扫描数据版本签名（三源 SQLite + parquet 分区文件指纹）。"""
    parts = [
        db_set_signature((
            Path(Config.PROCESSED_FILLS_DB),
            Path(Config.RAW_BDIB_DB),
            Path(Config.FILL_BDIB_DB),
        )),
    ]
    parquet_dir = Path(Config.BDIB_PARQUET_DIR)
    try:
        parquet_files = sorted(parquet_dir.rglob("*.parquet"))
    except OSError:
        parquet_files = []
    parts.extend(f"{path}:{file_fingerprint(path)}" for path in parquet_files)
    return "|".join(parts)


async def _build_report_cached(params: dict) -> tuple[dict, bool]:
    """带缓存 + 并发合并的报告聚合构建（P3-5）。

    export-html 与 report-summary 复用同一缓存 key：导出内容与页面视图
    口径一致，重复导出不再重复全量计算。返回 (data, from_cache)。

    缓存 key 纳入数据版本签名 + 显式长 TTL：数据不变时跨页签/刷新/重复导出
    在进程存活期间都可命中，源库更新后自动换 key 重算。

    聚合是同步 SQLite 全量扫描：放工作线程执行，事件循环不被占用——
    否则重查询期间 /api/health 等存活探针整体停摆（2026-11-27 事故）。
    同 key 并发未命中由 _single_flight 合并为一次计算。
    """
    cache_params = {**params, "data_signature": _report_data_signature()}
    cache_key = TcaCacheManager.make_key("monitoring:report-summary", cache_params)
    cached = await _cache.get(cache_key)
    if cached is not None:
        return cached, True

    async def _compute() -> dict:
        data = await asyncio.to_thread(_build_report_sync, params)
        await _cache.set(cache_key, data, ttl=_REPORT_DATA_CACHE_TTL_SECONDS)
        return data

    data, executed = await _single_flight.run(cache_key, _compute)
    return data, not executed


async def _health_scan_and_store(
    cache_key: str,
    start_date: str,
    end_date: str,
    today: Optional[date],
    scope: ReportScope,
) -> dict:
    """执行健康扫描并写入缓存（后台任务；成功长 TTL，skipped 短 TTL）。

    扫描用 daemon 线程 + Future 回传：调用方等待超时后任务继续跑完并回填缓存，
    且服务退出 / 测试事件循环关闭时不会被非 daemon 线程池拖住。
    """
    loop = asyncio.get_running_loop()
    result_future: asyncio.Future = loop.create_future()

    def _worker() -> None:
        try:
            data = _load_health_appendix(
                start_date, end_date,
                today=today, scope=scope,
                timeout=_HEALTH_BACKGROUND_TIMEOUT_SECONDS,
            )
        except Exception as exc:  # noqa: BLE001 - 健康附录失败不阻断报告
            logger.warning("BDIB 健康查询失败（跳过附录）: %s", exc)
            data = {"status": "skipped", "reason": "error"}

        def _deliver() -> None:
            if not result_future.done():
                result_future.set_result(data)

        try:
            loop.call_soon_threadsafe(_deliver)
        except RuntimeError:
            # 事件循环已关闭（进程退出 / 测试结束）：结果丢弃即可
            pass

    threading.Thread(
        target=_worker, daemon=True, name="bdib-health-scan",
    ).start()
    data = await result_future
    ttl = (
        _REPORT_DATA_CACHE_TTL_SECONDS
        if data.get("status") != "skipped"
        else _HEALTH_SKIPPED_CACHE_TTL_SECONDS
    )
    await _cache.set(cache_key, data, ttl=ttl)
    return data


async def _load_health_cached(
    start_date: str,
    end_date: str,
    today: Optional[date],
    scope: ReportScope,
) -> dict:
    """报告健康扫描统一取数（report-summary 与 export-html 共用同 key/同作用域）。

    缓存 key 含三源数据版本签名，数据未变时复用健康扫描结果（避免重复 ~10s 扫描）。
    扫描在后台任务运行：调用方最多等待 ``_HEALTH_WAIT_TIMEOUT_SECONDS`` 秒，超时先
    返回 ``{status: skipped, reason: timeout}`` 让报告主体先出，任务继续跑完后写回
    缓存供后续请求命中；同 key 并发 / 重试复用同一在途任务，不重复启动扫描。
    """
    data_signature = await asyncio.to_thread(_health_data_signature)
    params = {
        "start": start_date, "end": end_date,
        "today": today.isoformat() if today else None,
        "scope": scope.to_payload(),
        "data_signature": data_signature,
    }
    cache_key = TcaCacheManager.make_key("monitoring:report-health", params)
    cached = await _cache.get(cache_key)
    if cached is not None:
        return cached

    loop = asyncio.get_running_loop()
    now = loop.time()
    entry = _health_scan_tasks.get(cache_key)
    stale = (
        entry is None
        or entry[0].done()
        or entry[2] is not loop
    )
    if stale:
        # 任务完成回调与本次查询之间可能已回填缓存；再查一次避免重复扫描
        cached = await _cache.get(cache_key)
        if cached is not None:
            return cached
        task = asyncio.create_task(
            _health_scan_and_store(cache_key, start_date, end_date, today, scope)
        )
        _health_scan_tasks[cache_key] = (task, now, loop)
        wait_for = _HEALTH_WAIT_TIMEOUT_SECONDS

        def _cleanup(done_task: asyncio.Task) -> None:
            current = _health_scan_tasks.get(cache_key)
            if current is not None and current[0] is done_task and current[2] is loop:
                _health_scan_tasks.pop(cache_key, None)

        task.add_done_callback(_cleanup)
    else:
        task, started_at, _ = entry
        remaining = _HEALTH_WAIT_TIMEOUT_SECONDS - (now - started_at)
        if remaining <= 0:
            # 该扫描已超过前台等待预算：不再重复阻塞，后台完成后写入缓存
            return {"status": "skipped", "reason": "timeout"}
        wait_for = remaining

    try:
        return await asyncio.wait_for(asyncio.shield(task), timeout=wait_for)
    except asyncio.TimeoutError:
        return {"status": "skipped", "reason": "timeout"}
    except Exception as exc:  # noqa: BLE001 - 任务异常已由后台捕获，此处防御
        logger.warning("BDIB 健康扫描等待失败（跳过附录）: %s", exc)
        return {"status": "skipped", "reason": "error"}


# ── 端点 ──────────────────────────────────────────────────────────────────


@router.get("/api/tca/monitoring/bdib-health", response_model=MonitoringResponse)
async def get_bdib_health(
    start_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    end_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    last: Optional[str] = Query(None, description=f"预设: {', '.join(LAST_PRESETS)}"),
):
    """BDIB 健康扫描：按交易日输出覆盖率与 ok/partial/missing/unrecoverable 分级。"""
    tr = _resolve_range(start_date, end_date, last)
    params = {"start": tr.start_date, "end": tr.end_date}
    cache_key = TcaCacheManager.make_key("monitoring:bdib-health", params)

    cached = await _cache.get(cache_key)
    if cached is not None:
        return MonitoringResponse(success=True, data=cached, message="BDIB 健康（缓存）")

    async def _scan() -> dict:
        # get_health_safe 内部 join 最长 25s，必须放工作线程；同 key 并发合并
        data = await asyncio.to_thread(
            get_health_safe, tr.start_date, tr.end_date,
            health_service=BdibHealthService,
        )
        if data.get("status") != "skipped":
            await _cache.set(cache_key, data)
        return data

    try:
        data, _ = await _single_flight.run(cache_key, _scan)
    except Exception as exc:
        logger.error("BDIB 健康扫描失败: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"BDIB 健康扫描错误: {exc}")
    # get_health_safe 为**三态**返回（bdib_health.py）：正常 dict，或
    # {"status": "skipped", "reason": "timeout"|"error"} 的降级态（25s 超时护栏）。
    # 降级态没有 summary 键，此前直接取 data["summary"] 触发 KeyError → 500，
    # 经全局 5xx 遮蔽后调用方只看到 "Internal server error"。
    # 现显式映射为 503 + 稳定错误码；降级结果不入缓存（否则后续请求会命中缓存
    # 并把它当作成功结果返回）。
    if data.get("status") == "skipped":
        timed_out = data.get("reason") == "timeout"
        raise HTTPException(
            status_code=503,
            detail={
                "code": "bdib_scan_timeout" if timed_out else "bdib_scan_failed",
                "message": (
                    "BDIB 健康扫描超时（25s），请缩小时间范围或稍后重试"
                    if timed_out
                    else "BDIB 健康扫描失败，请稍后重试或查看服务日志"
                ),
            },
        )

    summary = data["summary"]
    return MonitoringResponse(
        success=True,
        data=data,
        message=(
            f"{summary['total_dates']} 个交易日，缺口 {summary['partial_dates'] + summary['missing_dates'] + summary['unrecoverable_dates']} 天"
        ),
    )


@router.get("/api/tca/monitoring/metric-coverage", response_model=MonitoringResponse)
async def get_metric_coverage(
    start_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    end_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    last: Optional[str] = Query(None, description=f"预设: {', '.join(LAST_PRESETS)}"),
    metrics: Optional[str] = Query(None, description="逗号分隔指标子集，默认全部 38 个"),
    group_by_exchange: bool = Query(False, description="按 Exchange 分层"),
    granularity: str = Query(
        DEFAULT_GRANULARITY, description=f"聚合粒度: {', '.join(GRANULARITIES)}",
    ),
):
    """指标覆盖率：按期间（可选 ×Exchange）统计各指标非 NULL 率。"""
    tr = _resolve_range(start_date, end_date, last)
    selected = _parse_metrics(metrics)
    params = {
        "start": tr.start_date, "end": tr.end_date,
        "metrics": selected, "gbe": group_by_exchange, "granularity": granularity,
    }
    cache_key = TcaCacheManager.make_key("monitoring:metric-coverage", params)

    cached = await _cache.get(cache_key)
    if cached is not None:
        return MonitoringResponse(success=True, data=cached, message="指标覆盖率（缓存）")

    async def _compute() -> dict:
        data = await asyncio.to_thread(
            MetricCoverageService().get_coverage,
            tr.start_date, tr.end_date, selected, group_by_exchange,
            granularity=granularity,
        )
        await _cache.set(cache_key, data)
        return data

    try:
        data, _ = await _single_flight.run(cache_key, _compute)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        logger.error("指标覆盖率统计失败: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"指标覆盖率统计错误: {exc}")

    return MonitoringResponse(
        success=True, data=data,
        message=f"{len(data['rows'])} 个分组 × {len(data['metrics'])} 个指标",
    )


@router.get("/api/tca/monitoring/report-summary", response_model=MonitoringResponse)
async def get_report_summary(
    start_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    end_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    last: Optional[str] = Query(None, description=f"预设: {', '.join(LAST_PRESETS)}"),
    broker: Optional[str] = Query(None, max_length=100),
    algo: Optional[str] = Query(None, max_length=50),
    symbol: Optional[str] = Query(None, max_length=100),
    exchange: Optional[str] = Query(None, max_length=20),
    metrics: Optional[str] = Query(None, description="逗号分隔指标子集，默认全部 38 个"),
    thresholds: Optional[str] = Query(None, description="JSON 阈值规则覆盖（异常路由明细判定，与 export-html 同契约）"),
    min_fill_count: int = Query(10, ge=0, description="异常路由填充笔数下限（仅对 algo<>close 生效）"),
    min_notional_usd: float = Query(10000.0, ge=0, description="异常路由成交金额(USD)下限（对全部路由生效）"),
    granularity: str = Query(
        DEFAULT_GRANULARITY, description=f"聚合粒度: {', '.join(GRANULARITIES)}",
    ),
):
    """TCA 报告聚合：KPI、分布直方图、期间走势、broker/algo 排行、PWP 曲线。

    granularity 控制「走势」与「分市场金额趋势」的聚合粒度（day / week / month）。
    """
    tr = _resolve_range(start_date, end_date, last)
    selected = _parse_metrics(metrics)

    # 008: 阈值规则随查询解析（None/空 → 默认阈值），页面异常明细与用户配置对齐
    try:
        rules = ThresholdRules.from_payload(parse_thresholds_query(thresholds))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"thresholds 非法: {exc}")

    params = _report_cache_params(
        tr, broker, algo, symbol, exchange, selected, rules,
        min_fill_count, min_notional_usd, granularity,
    )
    try:
        scope = resolve_scope(exchange)
        (data, from_cache), health = await asyncio.gather(
            _build_report_cached(params),
            _load_health_cached(
                tr.start_date, tr.end_date, parse_as_of_date(tr.as_of_date), scope,
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        logger.error("报告聚合失败: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"报告聚合错误: {exc}")

    kpi = data.get("kpi") or {}
    message = (
        "报告聚合（缓存）" if from_cache
        else f"报告聚合完成：{kpi.get('route_count', 0)} 条路由"
    )
    # 展示文档与原始 payload 分离：缓存对象不被污染（export-html 复用同一缓存）；
    # 响应按 REPORT_SPEC 截断异常明细，缓存保留全量供 CSV 导出。
    summary_data = _limit_anomaly_rows(data)
    document = build_report_document(
        summary_data, health, datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    )
    payload = {**summary_data, "health": health, "document": document}
    return MonitoringResponse(success=True, data=payload, message=message)


@router.get("/api/tca/monitoring/report-filter-options", response_model=MonitoringResponse)
async def get_report_filter_options():
    """报告筛选下拉（时间无关的全量目录）。

    Report 页首屏需要「不受 exchange 过滤」的完整选项；此前通过再发一次
    report-summary（删除 exchange）获取，导致 KPI / 覆盖率 / 异常全量重算。
    本端点只读维度表（不可用时返回空清单，由前端保持上次选项）。
    """
    try:
        options = get_filter_options()
    except Exception as exc:  # noqa: BLE001 - 下拉不可得不应阻断报告主体
        logger.warning("报告筛选选项读取失败: %s", exc)
        options = None
    if options is None:
        return MonitoringResponse(
            success=True,
            data={"brokers": [], "algos": [], "symbols": [], "exchanges": []},
            message="筛选维度表不可用",
        )
    # 与报告统计范围一致：市场下拉裁剪到 BDIB 白名单
    whitelist = set(rm.bdib_whitelist())
    options = dict(options)
    options["exchanges"] = [
        str(ex) for ex in options.get("exchanges") or []
        if str(ex).strip().upper() in whitelist
    ]
    return MonitoringResponse(success=True, data=options, message="报告筛选选项")


@router.get("/api/tca/monitoring/anomaly-thresholds", response_model=MonitoringResponse)
async def get_anomaly_thresholds():
    """异常路由判定阈值与规则元数据（后端为唯一真相源）。

    前端 Configure / 首装 seed 从此拉取默认阈值与规则标签、指标字段、缩放系数，
    避免前后端双份维护漂移。返回结构：
      data.rules      — 默认阈值（mode/warning/critical/enabled）
      data.rule_meta  — 规则键 → 中文标签 / 指标字段 / 缩放系数
    """
    return MonitoringResponse(
        success=True,
        data={
            "rules": get_default_thresholds(),
            "rule_meta": ANOMALY_RULE_META,
        },
        message="异常路由判定默认阈值",
    )


@router.get("/api/tca/monitoring/export-html")
async def export_tca_html(
    start_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    end_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    last: Optional[str] = Query(None, description=f"预设: {', '.join(LAST_PRESETS)}"),
    broker: Optional[str] = Query(None, max_length=100),
    algo: Optional[str] = Query(None, max_length=50),
    symbol: Optional[str] = Query(None, max_length=100),
    exchange: Optional[str] = Query(None, max_length=20),
    metrics: Optional[str] = Query(None, description="逗号分隔指标子集，默认全部 38 个"),
    thresholds: Optional[str] = Query(None, description="JSON 阈值规则覆盖（S6 明细判定）"),
    min_fill_count: int = Query(10, ge=0, description="异常路由填充笔数下限（仅对 algo<>close 生效）"),
    min_notional_usd: float = Query(10000.0, ge=0, description="异常路由成交金额(USD)下限（对全部路由生效）"),
    granularity: str = Query(
        DEFAULT_GRANULARITY, description=f"聚合粒度: {', '.join(GRANULARITIES)}",
    ),
):
    """导出自包含 HTML 报告（附件下载，文件名 tca_report_<start>_<end>.html）。

    内容与 CLI ``generate_tca_report.py`` 同源（同一渲染器）：KPI（10 卡）、
    分布/走势/排行/PWP、市场冲击分解、异常路由明细、指标覆盖率、BDIB 缺口附录。
    含口径脚注（价格偏离，不含费用/L2/事前预测）。
    granularity 控制走势与分市场金额趋势的聚合粒度（day / week / month）；粒度
    已纳入缓存 key，不同粒度各自缓存互不串味。
    """
    tr = _resolve_range(start_date, end_date, last)
    selected = _parse_metrics(metrics)

    try:
        rules = ThresholdRules.from_payload(parse_thresholds_query(thresholds))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"thresholds 非法: {exc}")

    try:
        # P3-5：与 report-summary 共用缓存构建（同 key 同口径），重复导出免重算
        scope = resolve_scope(exchange)
        (report, _), health = await asyncio.gather(
            _build_report_cached(
                _report_cache_params(
                    tr, broker, algo, symbol, exchange, selected, rules,
                    min_fill_count, min_notional_usd, granularity,
                )
            ),
            _load_health_cached(
                tr.start_date, tr.end_date, parse_as_of_date(tr.as_of_date), scope,
            ),
        )
        # D16 交付闭环：全量异常明细落盘为 CSV，与 HTML 打包（脚注承诺兑现）
        csv_path = await asyncio.to_thread(_export_anomaly_csv_for_html, report)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        logger.error("HTML 报告生成失败: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"HTML 报告错误: {exc}")

    generated_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    filename = f"tca_report_{tr.start_date}_{tr.end_date}.html"
    if csv_path is not None:
        # 有异常明细：浅拷贝报告并回填 export_ref（不污染共享缓存对象），
        # 渲染后与 CSV 打包为 zip，保证离线 HTML 内的「全量明细导出」链接可达
        render_report = {
            **report,
            "anomaly": {**report["anomaly"], "export_ref": csv_path.name},
        }
        html = await asyncio.to_thread(
            render_report_html, render_report, health, generated_at,
        )
        bundle = io.BytesIO()
        with zipfile.ZipFile(bundle, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(filename, html)
            zf.write(str(csv_path), csv_path.name)
        zip_name = filename[:-len(".html")] + ".zip"
        return Response(
            content=bundle.getvalue(),
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="{zip_name}"',
            },
        )
    html = await asyncio.to_thread(render_report_html, report, health, generated_at)
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


def _resolve_report_request(
    start_date: Optional[str],
    end_date: Optional[str],
    last: Optional[str],
    broker: Optional[str],
    algo: Optional[str],
    symbol: Optional[str],
    exchange: Optional[str],
    metrics: Optional[str],
    thresholds: Optional[str],
    min_fill_count: int,
    min_notional_usd: float,
    granularity: str,
) -> tuple[dict, TimeRange]:
    """解析报告类端点的公共参数（时间范围 / 阈值 / 缓存参数）。"""
    tr = _resolve_range(start_date, end_date, last)
    selected = _parse_metrics(metrics)
    try:
        rules = ThresholdRules.from_payload(parse_thresholds_query(thresholds))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"thresholds 非法: {exc}")
    params = _report_cache_params(
        tr, broker, algo, symbol, exchange, selected, rules,
        min_fill_count, min_notional_usd, granularity,
    )
    return params, tr


@router.get("/api/tca/monitoring/export-anomaly-csv")
async def export_anomaly_csv(
    start_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    end_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    last: Optional[str] = Query(None, description=f"预设: {', '.join(LAST_PRESETS)}"),
    broker: Optional[str] = Query(None, max_length=100),
    algo: Optional[str] = Query(None, max_length=50),
    symbol: Optional[str] = Query(None, max_length=100),
    exchange: Optional[str] = Query(None, max_length=20),
    metrics: Optional[str] = Query(None, description="逗号分隔指标子集，默认全部 38 个"),
    thresholds: Optional[str] = Query(None, description="JSON 阈值规则覆盖（S6 明细判定）"),
    min_fill_count: int = Query(10, ge=0, description="异常路由填充笔数下限（仅对 algo<>close 生效）"),
    min_notional_usd: float = Query(10000.0, ge=0, description="异常路由成交金额(USD)下限（对全部路由生效）"),
    granularity: str = Query(
        DEFAULT_GRANULARITY, description=f"聚合粒度: {', '.join(GRANULARITIES)}",
    ),
):
    """下载当前筛选下的异常路由全量 CSV（页面端与 HTML 导出同源同参数）。"""
    params, tr = _resolve_report_request(
        start_date, end_date, last, broker, algo, symbol, exchange,
        metrics, thresholds, min_fill_count, min_notional_usd, granularity,
    )
    try:
        report, _ = await _build_report_cached(params)
        csv_path = await asyncio.to_thread(_export_anomaly_csv_for_html, report)
        content = await asyncio.to_thread(csv_path.read_bytes) if csv_path else b""
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        logger.error("异常明细 CSV 导出失败: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"异常明细 CSV 导出失败: {exc}")
    filename = f"anomaly_{tr.start_date}_{tr.end_date}.csv"
    if not content:
        header = ",".join(ANOMALY_CSV_COLUMNS) + "\n"
        content = ("\ufeff" + header).encode("utf-8")
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _limit_anomaly_rows(report: dict) -> dict:
    """report-summary 响应按 REPORT_SPEC 截断异常明细（缓存保留全量供 CSV 导出）。"""
    anomaly = report.get("anomaly")
    if not isinstance(anomaly, dict):
        return report
    rows = anomaly.get("rows") or []
    limit = int(REPORT_SPEC["anomaly_row_limit"])
    if len(rows) <= limit:
        return report
    shown = rows[:limit]
    count = int(anomaly.get("count", len(rows)) or len(rows))
    return {
        **report,
        "anomaly": {
            **anomaly,
            "rows": shown,
            "rows_truncated": max(0, count - len(shown)),
        },
    }


def _export_anomaly_csv_for_html(report: dict) -> Optional[Path]:
    """把全量异常明细落盘为 CSV，返回文件路径（无明细时返回 None）。

    交付闭环（缺陷 D16）：口径脚注承诺「全量见随附导出 CSV」，但 export-html
    此前从不落盘，export_ref 恒为 None。现导出到系统临时目录（运行产物不入库），
    并与 HTML 打包成 zip 返回。文件名以「路由主键序列」哈希命名（与 CLI
    generate_tca_report.py 同规则），避免同名覆盖并便于归档比对。
    注意：调用方对报告浅拷贝后回填 export_ref，不得回填缓存对象本身 ——
    report-summary 与 export-html 共享同一缓存，直接回填会让网页端渲染出
    指向服务器本地文件的死链（前端 AnomalyTable 会消费该字段）。
    """
    anomaly = report.get("anomaly") or {}
    rows = anomaly.get("rows") or []
    if not rows:
        return None
    raw = "|".join(
        f"{r.get('order_id')}:{r.get('route_id')}:{r.get('date')}" for r in rows
    )
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]
    exports_dir = Path(tempfile.gettempdir()) / "emsxview_exports"
    csv_path = exports_dir / f"anomaly_{digest}.csv"
    export_anomaly_rows_csv(rows, csv_path)
    return csv_path


def _load_health_appendix(
    start_date: str, end_date: str, today: Optional[date] = None,
    scope: Optional[ReportScope] = None,
    timeout: float = 12.0,
) -> dict:
    """加载 BDIB 健康数据作附录；带超时护栏（导出态超时较短，避免拖垮报告）。

    today 与报告期（as_of_date）对齐，使保留窗口剩余天数判定基于数据截至日；
    scope 与报告主体（KPI / 覆盖率 / 异常明细）同源，避免用户按市场过滤时缺口附录
    仍报出其他市场的缺口。超时/失败时返回 {"status": "skipped", "reason": ...} 而非
    None，使报告能显式区分「未扫描」与「无缺口」。
    """
    kwargs: dict = {"today": today} if today else {}
    if scope is not None:
        kwargs["scope"] = scope
    return get_health_safe(
        start_date, end_date, timeout=timeout,
        health_service=BdibHealthService, **kwargs,
    )
