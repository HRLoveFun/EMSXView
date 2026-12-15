"""Connection domain router — /api/connection/*, /api/health, root."""

from __future__ import annotations

import asyncio
import time

from fastapi import APIRouter, Depends

from schemas import ApiResponse
from deps import verify_token, require_permission, get_bloomberg_service, get_repo_provider
from config import settings
from db import check_database_connection

router = APIRouter(tags=["Connection"])

# Reconnect rate limiter: at most one background reconnect attempt per 30s.
_last_reconnect_ts: float = 0.0


@router.get("/", response_model=ApiResponse, tags=["Health"])
async def root(bloomberg=Depends(get_bloomberg_service)) -> ApiResponse:
    """API root — service info."""
    return ApiResponse(
        success=True,
        data={
            "service": "EMSXView Trading API",
            "version": "1.0.0",
            "status": "running",
            "bloomberg": bloomberg.get_status().model_dump(),
        },
        message="Service is running",
    )


@router.get("/api/health", response_model=ApiResponse, tags=["Health"])
async def health_check(bloomberg=Depends(get_bloomberg_service)) -> ApiResponse:
    """Health check endpoint."""
    bb_status = bloomberg.get_status()
    if settings.ENABLE_DB_PERSISTENCE:
        # 池忙时快速降级：外部告警探针只有 5s 预算，健康端点不得跟着
        # 等到 pool_timeout（2026-11-27：写突发占满池 → 探针超时 → 误报
        # BACKEND_UNREACHABLE）。探测本身仍交给 check_database_connection。
        try:
            db_connected, db_message = await asyncio.wait_for(
                check_database_connection(),
                timeout=settings.HEALTH_DB_TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError:
            db_connected = False
            db_message = (
                f"health probe timed out after {settings.HEALTH_DB_TIMEOUT_SECONDS:g}s "
                "(database connection pool busy)"
            )
        db_status = "connected" if db_connected else "disconnected"
        # DL-02/060：熔断状态与写入失败计数可见——连接正常 ≠ 写入健康，
        # 熔断打开时数据已回退内存，必须可观测（healthy 判定不变：熔断是
        # 降级保护而非连接故障，改判定会误报服务不健康）
        provider = get_repo_provider()
        db_payload = {
            "status": db_status,
            "message": db_message,
            "write_errors": provider.write_error_count if provider else 0,
            "max_write_errors": provider.max_write_errors if provider else 0,
            "circuit_open": provider.circuit_open if provider else False,
            # 三态可见：half_open 表示冷却结束、正在探针复位
            "circuit_state": provider.circuit_state if provider else "closed",
        }
    else:
        db_connected = True
        db_message = "DB persistence disabled"
        db_status = "disabled"
        db_payload = {"status": db_status, "message": db_message}
    healthy = bb_status.status == "connected" and db_connected
    return ApiResponse(
        success=healthy,
        data={
            "bloomberg": bb_status.model_dump(),
            "database": db_payload,
        },
        message="Service is healthy" if healthy else f"bloomberg={bb_status.status}, database={db_status}",
    )


@router.get("/api/connection", response_model=ApiResponse)
async def get_connection_status(
    user: dict = Depends(verify_token),
    bloomberg=Depends(get_bloomberg_service),
) -> ApiResponse:
    """Get Bloomberg connection status."""
    bb_status = bloomberg.get_status()
    return ApiResponse(success=True, data={"status": bb_status.status}, message=f"Bloomberg is {bb_status.status}")


@router.get("/api/startup-status", response_model=ApiResponse)
async def get_startup_status(
    user: dict = Depends(verify_token),
    bloomberg=Depends(get_bloomberg_service),
) -> ApiResponse:
    """Get layered startup status for backend, Bloomberg, and EMSX subscriptions.
    Fires a background reconnect if Bloomberg is disconnected (rate-limited to
    once per 30s) so the system self-heals without waiting for a user action."""
    global _last_reconnect_ts
    if not bloomberg.connected:
        now = time.monotonic()
        if now - _last_reconnect_ts > 30:
            _last_reconnect_ts = now
            asyncio.create_task(bloomberg.connect())
    status = bloomberg.get_startup_status()
    data = status.model_dump()
    try:
        from platform_data.config import HANDOFF_BACKEND
        data["handoff_backend"] = HANDOFF_BACKEND
    except Exception:  # noqa: BLE001 - 可选诊断字段
        pass
    return ApiResponse(success=True, data=data, message=status.message)


@router.post("/api/connection/reconnect", response_model=ApiResponse)
async def reconnect_bloomberg(
    user: dict = Depends(require_permission("admin")),
    bloomberg=Depends(get_bloomberg_service),
) -> ApiResponse:
    """Force reconnection to Bloomberg."""
    from fastapi import HTTPException
    await asyncio.to_thread(bloomberg.disconnect)
    connected = await bloomberg.connect()
    if connected:
        return ApiResponse(success=True, message="Reconnected to Bloomberg")
    raise HTTPException(503, "Failed to reconnect to Bloomberg")
