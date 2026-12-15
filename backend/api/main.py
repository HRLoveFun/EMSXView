#!/usr/bin/env python3
"""
EMSXView Trading API - Bloomberg EMSX Integration Service
Production-ready backend for EMSXView Trading Tool

Author: Trading Systems Team
Version: 1.0.0
"""

import os
import sys
import glob
import time
import asyncio
import logging
import logging.handlers
from contextlib import asynccontextmanager
from pathlib import Path

try:
    import aiofiles
except ImportError:
    aiofiles = None

try:
    from dotenv import load_dotenv

    # backend/.env（后端专属）优先；仓库根 .env（跨服务共享，MarketView 也读）补缺
    load_dotenv()
    load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)
except ImportError:
    pass

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import uvicorn

from config import settings
from db import dispose_engine, initialize_database
from service_provider import RepositoryProvider

# ============================================================================
# Logging Configuration
# ============================================================================

# Get log configuration from environment variables with sensible defaults
LOG_LEVEL = os.getenv('LOG_LEVEL', 'WARNING').upper()
LOG_MAX_BYTES = int(os.getenv('LOG_MAX_BYTES', 5 * 1024 * 1024))  # 5 MB default
LOG_BACKUP_COUNT = int(os.getenv('LOG_BACKUP_COUNT', 3))  # 3 files default
LOG_MAX_AGE_DAYS = int(os.getenv('LOG_MAX_AGE_DAYS', 3))  # 3 days default
LOG_DIR = os.getenv('LOG_DIR', '../../logs')  # Default to project root logs/

# Ensure log directory exists (support both relative and absolute paths)
log_path = Path(LOG_DIR).resolve()
os.makedirs(log_path, exist_ok=True)


# 轮转失败后的重试间隔（秒）。失败后先退避，避免每条日志都重新尝试 rename
_ROLLOVER_RETRY_SECONDS = 60


class _SizeAndAgeRotatingHandler(logging.handlers.RotatingFileHandler):
    """RotatingFileHandler that also purges backup files older than max_age_days."""

    def __init__(self, filename, max_bytes=5 * 1024 * 1024, backup_count=3,
                 max_age_days=3, **kwargs):
        self._max_age_days = max_age_days
        self._rollover_retry_at = 0.0
        super().__init__(filename, maxBytes=max_bytes, backupCount=backup_count, **kwargs)
        self._purge_old_files()

    def shouldRollover(self, record):
        # 退避期内不再触发轮转：轮转失败（如文件被其他句柄占用）时，
        # 若每条日志都重试 rename 会持续刷屏
        if time.monotonic() < self._rollover_retry_at:
            return False
        return super().shouldRollover(record)

    def doRollover(self):
        try:
            super().doRollover()
        except OSError:
            # Windows 下日志文件被其他句柄占用时 rename 抛 PermissionError；
            # FileNotFoundError 等可恢复 OSError 同理。不向上抛：一旦抛出，
            # logging 会走 handleError 把完整 traceback 写进 stderr，而
            # service-manager 又把 stderr 重定向回日志文件，形成自我放大。
            # 退避 _ROLLOVER_RETRY_SECONDS 后再试，期间日志继续追加。
            self._rollover_retry_at = time.monotonic() + _ROLLOVER_RETRY_SECONDS
            return
        self._rollover_retry_at = 0.0
        self._purge_old_files()

    def _purge_old_files(self):
        cutoff = time.time() - self._max_age_days * 86400
        base = self.baseFilename
        for path in glob.glob(base + '.*') + [base]:
            try:
                if os.path.isfile(path) and os.path.getmtime(path) < cutoff:
                    os.remove(path)
                    # Suppressed log to avoid recursion during logging setup
            except OSError:
                pass


# Configure logging format
_log_formatter = logging.Formatter(
    '%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)

_target_log_file = str(log_path / 'emsx_api.log')


def _normalized_path(path: str) -> str:
    """归一化路径——Windows 下大小写/分隔符差异不应被误判为两个文件。"""
    try:
        return os.path.normcase(os.path.abspath(path))
    except (TypeError, ValueError):
        return path


def _find_file_handler(target_file: str, root: logging.Logger | None = None):
    """在 root logger 上查找已打开 target_file 的 handler，未找到返回 None。"""
    root = root or logging.getLogger()
    wanted = _normalized_path(target_file)
    for handler in root.handlers:
        base = getattr(handler, 'baseFilename', None)
        if base and _normalized_path(base) == wanted:
            return handler
    return None


def _apply_logging_config(target_file: str = _target_log_file):
    """配置 root logger 的文件/控制台 handler，重复执行幂等。

    返回 (console_handler, file_handler)。`python main.py` 启动时，uvicorn
    会以字符串 "main:app" 把同一文件二次 import 为模块 ``main``；第二次
    执行必须复用 root 上已打开目标文件的 handler。若再建一个，同一进程内
    会有两个句柄指向 emsx_api.log，Windows 下轮转 rename 被占用，文件停在
    maxBytes 且每条日志都刷一次失败 traceback。

    与 ``logging.basicConfig`` 语义一致：root 已有 handler 时不重复追加。
    """
    root = logging.getLogger()
    numeric_level = getattr(logging, LOG_LEVEL, logging.WARNING)

    existing = _find_file_handler(target_file, root)
    if existing is not None:
        # 二次 import：沿用既有文件 handler，不再新开文件句柄
        logging.basicConfig(level=numeric_level)
        return None, existing

    if root.handlers:
        # root 已被宿主（pytest / 上层应用）配置：遵循 basicConfig 的
        # 「首个配置生效」语义，不重复挂载；也不创建「只开句柄、未挂载」
        # 的 handler——旧实现正是这样泄漏了第二个文件句柄。
        logging.basicConfig(level=numeric_level)
        return None, None

    # File handler with rotation
    file_handler = _SizeAndAgeRotatingHandler(
        target_file,
        max_bytes=LOG_MAX_BYTES,       # 5 MB per file (configurable)
        backup_count=LOG_BACKUP_COUNT,  # 3 rotated files max
        max_age_days=LOG_MAX_AGE_DAYS,  # purge files older than 3 days
        encoding='utf-8',
    )
    file_handler.setFormatter(_log_formatter)

    # Console handler
    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setFormatter(_log_formatter)

    # Set log level from environment
    logging.basicConfig(level=numeric_level, handlers=[console_handler, file_handler])
    return console_handler, file_handler


_console_handler, _file_handler = _apply_logging_config()
logger = logging.getLogger(__name__)

logger.info(f"Logging configured: level={LOG_LEVEL}, max_bytes={LOG_MAX_BYTES}, "
            f"backup_count={LOG_BACKUP_COUNT}, max_age_days={LOG_MAX_AGE_DAYS}, "
            f"log_dir={log_path}")

# ============================================================================
# Configuration (imported from config.py)
# ============================================================================

# settings is imported from config.py at the top of this file

# Repository provider — gates DB read/write behind ENABLE_DB_PERSISTENCE
repo_provider = RepositoryProvider(enabled=settings.ENABLE_DB_PERSISTENCE)

# ============================================================================
# Data Models (imported from models.py)
# ============================================================================

from schemas import (
    ApiResponse,
)
from errors import MASKED_ERROR_MESSAGE, visible_error_detail


# ============================================================================
# Broker Algorithm Storage Service
# ============================================================================

from services.broker_storage_service import BrokerAlgorithmStorageService
broker_storage = BrokerAlgorithmStorageService()

# ============================================================================
# Bloomberg EMSX Service (imported from services/bloomberg_adapter.py)
# ============================================================================

from services.bloomberg_adapter import BloombergEMSXService, configure as _configure_bloomberg
_configure_bloomberg(settings, repo_provider)
bloomberg_service = BloombergEMSXService()


# ============================================================================
# Authentication (imported from deps.py)
# ============================================================================

from deps import init_services

# Wire singletons into the shared dependency module (legacy path).
# P2-2: Services are also stored in app.state below for FastAPI Depends().
init_services(bloomberg_service, broker_storage, repo_provider)

# Phase 4: Register DataPipeline Config so platform_data consumers can
# resolve table names etc. without importing DataPipeline directly.
try:
    from data_access.config import Config
    from platform_data.config_bridge import register_config_impl
    register_config_impl(Config)
    logger.info("Registered DataPipeline Config in platform_data bridge")
except ImportError:
    logger.debug("DataPipeline not available; skipping Config DI registration")

# ============================================================================
# FastAPI Application
# ============================================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan manager"""
    # Startup
    logger.info("=" * 60)
    logger.info("EMSXView Trading API Starting...")
    logger.info(f"Version: 1.0.0")
    logger.info(f"Bloomberg: {settings.BLOOMBERG_HOST}:{settings.BLOOMBERG_PORT}")
    try:
        from platform_data.config import HANDOFF_BACKEND
        logger.info(f"Handoff backend: {HANDOFF_BACKEND}")
        if HANDOFF_BACKEND == "memory":
            logger.warning(
                "EMSXVIEW_HANDOFF_BACKEND=memory：handoff 仅本进程可见；"
                "MarketView/CostView standalone 默认写 Redis，跨进程交接请统一设置 redis"
            )
    except Exception:  # noqa: BLE001 - 诊断日志失败不影响启动
        pass
    try:
        from data_access.config import warn_if_default_data_dir_unavailable
        warn_if_default_data_dir_unavailable(logger)
    except Exception:  # noqa: BLE001 - 诊断日志失败不影响启动
        pass
    logger.info(f"Database: {settings.DATABASE_URL}")
    logger.info("=" * 60)

    if settings.ENABLE_DB_PERSISTENCE:
        db_ready, db_message = await initialize_database()
        if db_ready:
            logger.info("Database schema bootstrap completed")
            repo_provider.mark_db_ready(True)
            # S8/038: 从 DB 重建建议缓存——重启后已 SUBMITTED 的建议
            # 仍拒绝重复确认（幂等键 = SubOrderProposal 主键）
            try:
                from routers.route_plans import init_route_plans_from_db, init_proposals_from_db
                restored_plans = await init_route_plans_from_db(repo_provider)
                logger.info("Restored %d route plans from DB", restored_plans)
                restored = await init_proposals_from_db(repo_provider)
                logger.info("Restored %d sub-order proposals from DB", restored)
            except Exception as exc:
                logger.warning("Sub-order proposal restore failed: %s", exc)
            # S9/039: 恢复 ACTIVE/PAUSED 父单与切片；驱动循环默认不提交
            # （submit 未接线时仅告警），须显式设 EXECUTION_DRIVER_ENABLED
            # 并在 facade 接线 submit 后才会真实下单
            try:
                from routers.orders_execution import restore_active_executions
                restored_parents = await restore_active_executions()
                logger.info("Restored %d active parent execution(s)", restored_parents)
            except Exception as exc:
                logger.warning("Parent execution restore failed: %s", exc)
        else:
            logger.warning("Database schema bootstrap failed: %s", db_message)
            repo_provider.mark_db_ready(False)
    else:
        logger.info("Database persistence disabled; skipping schema bootstrap")
        repo_provider.mark_db_ready(False)

    # S9/039: 执行驱动循环——默认关闭（不自动真实下单）；开启后由
    # ExecutionDriver 周期提交到期切片（submit 函数经 facade 接线）
    if settings.EXECUTION_DRIVER_ENABLED:
        from services.execution_driver import ExecutionDriver, ProviderParentChildRepo
        from routers.orders_execution import _make_repo
        driver = ExecutionDriver(
            repo=ProviderParentChildRepo(repo_provider),
            submit_slice=None,  # 实盘提交函数接线后填入——当前保守不自动下单
        )
        app.state.execution_driver = driver
        asyncio.create_task(driver.run_forever())
    else:
        logger.info("Execution driver disabled (EXECUTION_DRIVER_ENABLED=false)")

    # Start Bloomberg connection in background so the server is ready to accept
    # HTTP requests immediately (Bloomberg session.start() + openService() are
    # synchronous SDK calls that can take 30-120s during BPIPE initialisation).
    # S4/034: 注入主事件循环引用——订阅线程的 DB 写/广播经
    # run_coroutine_threadsafe 回主循环执行；此前逐次 get_event_loop()
    # 在回调线程抛 RuntimeError 被静默吞掉，持久化与推送整体丢失。
    bloomberg_service.set_main_loop(asyncio.get_running_loop())
    # 057 DL-22/214：影子运行（默认关闭；开启后订单/路由事件旁路记录）
    try:
        from services.decision_log_service import shadow_run_enabled

        if shadow_run_enabled():
            from routers.route_plans import get_engine_repo
            from services.route_engine import RouteEngine
            from services.shadow_run_service import configure_shadow_runner

            runner = configure_shadow_runner(RouteEngine(get_engine_repo()), bloomberg_service)
            bloomberg_service.register_order_callback(runner.on_order)
            bloomberg_service.register_route_callback(runner.on_route)
            logger.info("Shadow run enabled: order/route callbacks registered")
    except Exception as exc:  # 影子运行装配失败不影响主服务
        logger.warning("Shadow run setup failed: %s", exc)
    # S16/056: 交易请求序号持久化 + 启动恢复（跨重启防重放，watermark 表）
    if repo_provider.is_active:
        async def _persist_seq(seq: int) -> bool:
            return await repo_provider.upsert_watermark("emsx_request_seq", seq)

        bloomberg_service.set_seq_persister(_persist_seq)
        last_seq = await repo_provider.load_watermark("emsx_request_seq")
        if last_seq > 0:
            bloomberg_service.restore_request_seq(last_seq)
        # S16/056: 跳号重同步回调——重发 EMSX 订单快照（refresh_subscription）
        bloomberg_service.register_resync_callback(
            lambda stream: bloomberg_service.refresh_subscription()
        )
        logger.info("Seq persister wired; resync callback registered")
    asyncio.create_task(bloomberg_service.connect())
    logger.info("Bloomberg connection started in background")

    yield
    
    # Shutdown
    logger.info("Shutting down EMSXView Trading API...")
    await bloomberg_service.disconnect_async()
    await dispose_engine()


app = FastAPI(
    title="EMSXView Trading API",
    description=(
        "Bloomberg EMSX Integration Service for Trading Tool. "
        "Provides pre-trade MarketView, order/route ExecutionView, and "
        "post-trade CostView TCA analytics."
    ),
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
    contact={"name": "Trading Systems Team"},
    license_info={"name": "Proprietary"},
    swagger_ui_parameters={"defaultModelsExpandDepth": -1},
)

# P2-2: Store service singletons in app.state for FastAPI Depends() DI.
# This replaces the global mutable state in deps.py (get_bloomberg / get_broker_storage).
# New code should use: bloomberg_svc: BloombergEMSXService = Depends(get_bloomberg_service)
app.state.bloomberg_service = bloomberg_service
app.state.broker_storage = broker_storage
app.state.repo_provider = repo_provider

# CORS Middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["X-Request-ID"]
)

# ============================================================================
# Domain Routers
# ============================================================================

from routers.connection import router as connection_router
from routers.auth import router as auth_router
from routers.orders import router as orders_router
from routers.routes import router as routes_router
from routers.broker import router as broker_router
from routers.debug import router as debug_router
from routers.realtime import router as realtime_router
from routers.market_broker_mapping import router as market_broker_mapping_router
from routers.market_state import router as market_state_router  # 057 DL-15
from routers.route_plans import router as route_plans_router
from routers.authorizations import router as authorizations_router  # S12/042
from routers.routing_decisions import router as routing_decisions_router  # 057 DL-21
from routers.interval_series import router as interval_series_router  # 057 DL-30
from routers.route_speed import router as route_speed_router  # 232
from routers.securities import router as securities_router  # 参考数据（中文简称）

app.include_router(connection_router)
app.include_router(authorizations_router)
app.include_router(routing_decisions_router)
app.include_router(interval_series_router)
app.include_router(route_speed_router)
app.include_router(securities_router)
app.include_router(auth_router)
app.include_router(orders_router)
app.include_router(routes_router)
app.include_router(broker_router)
if settings.DEBUG:
    # A05（M3）：debug 路由仅 DEBUG=true 时注册，默认 404
    app.include_router(debug_router)
app.include_router(realtime_router)
app.include_router(market_broker_mapping_router)
app.include_router(market_state_router)
app.include_router(route_plans_router)

# ============================================================================
# Optional Module Routers — config-driven via EMSXVIEW_OPTIONAL_MODULES env var.
# Each entry is "module:label", comma-separated. Failure of any single module
# must never prevent the core ExecutionView from starting.
# ============================================================================

# Registry of all known optional modules (single source of truth).
# Environment variable can override which subset to load.
# PR-2: execution_history 孤儿 API 已退役（前端 0 个消费者，被 baseline_violations.json
# 记录为 AP-05 违规）。保留注释以追踪删除原因。
_KNOWN_OPTIONAL_MODULES: dict[str, str] = {
    # costview 为桥接 router（backend/api/routers/costview.py），将 CostView
    # 服务的 /api/tca/* 与 /api/tca/monitoring/* 合并进 core 进程，
    # 使前端经 :3000 单入口即可访问 TCA 与监控端点。
    # 010-extract-pipeline: DatabaseView 已迁独立项目 EMSXDataPipeline Runner，
    # 其 /api/db/* 诊断与触发端点不再由本仓库提供。
    "costview": "CostView",
}


def _parse_optional_modules(raw: str) -> list[tuple[str, str]]:
    """Parse EMSXVIEW_OPTIONAL_MODULES into (module_name, label) pairs.

    Supports:
      - "*" or "all" → load all known optional modules
      - "" (empty) → load none
      - "costview:Label" → load specified modules with custom labels
    """
    if not raw or raw.strip() == "":
        return []
    if raw.strip() in ("*", "all"):
        return list(_KNOWN_OPTIONAL_MODULES.items())
    result: list[tuple[str, str]] = []
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        if ":" in part:
            name, label = part.split(":", 1)
            result.append((name.strip(), label.strip()))
        else:
            # Module name only — use known label or default
            name = part.strip()
            label = _KNOWN_OPTIONAL_MODULES.get(name, name)
            result.append((name, label))
    return result


def _register_optional(module_name: str, router_label: str) -> None:
    """Lazily import and register an optional router; log warning on failure."""
    import importlib
    try:
        mod = importlib.import_module(f"routers.{module_name}")
        app.include_router(mod.router)
    except Exception as exc:  # noqa: BLE001
        logging.getLogger("main").warning(
            "%s router 未加载（ExecutionView 不受影响）: %s", router_label, exc
        )


for _mod_name, _mod_label in _parse_optional_modules(settings.OPTIONAL_MODULES):
    _register_optional(_mod_name, _mod_label)

# ============================================================================
# Error Handlers
# ============================================================================

@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc):
    # 防护 (M5, 2026-09-21 精度收敛): 5xx 不得泄漏内部异常, 但端点为**业务降级**
    # 主动抛出的结构化 detail (data_not_ready / query_timeout / ...) 属面向调用方的
    # 可操作提示, 按 code 白名单放行 —— 一刀切按状态码遮蔽会把「数据未生成」
    # 抹成 "Internal server error", 调用方无从区分故障性质 (详见 errors.py)。
    error, masked = visible_error_detail(
        exc.detail, status_code=exc.status_code, debug=settings.DEBUG,
    )
    if masked:
        logger.error("5xx detail 已遮蔽: %s", exc.detail)
    return JSONResponse(
        status_code=exc.status_code,
        content=ApiResponse(success=False, error=error).model_dump()
    )

@app.exception_handler(Exception)
async def general_exception_handler(request, exc):
    logger.exception("Unhandled exception")
    return JSONResponse(
        status_code=500,
        content=ApiResponse(success=False, error=MASKED_ERROR_MESSAGE).model_dump()
    )

# ============================================================================
# Main Entry Point
# ============================================================================

if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host=settings.API_HOST,
        port=settings.API_PORT,
        workers=settings.API_WORKERS,
        log_level="info",
        reload=False
    )
