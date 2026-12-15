"""盘中市场状态端点（057 DL-15；`EMSXVIEW_INTRADAY_STATE_ENABLED` 默认开启）。

- REST `GET /api/market-state/snapshot`：一次性快照（关闭时返回 `enabled:false`）；
- WS `/ws/market-state`：连接后按 `EMSXVIEW_MARKET_STATE_PUSH_INTERVAL`（默认 5s）
  推送一次快照事件。
- 两者都接受 `tickers` 白名单，避免把全量订单标的推给 MarketView 股票池。
"""

from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from config import settings
from deps import get_bloomberg_service, verify_token
from schemas import ApiResponse
from services import market_state_service as mss
from services.auth_service import authenticate as _authenticate

router = APIRouter(tags=["MarketState"])
logger = logging.getLogger("main")

#: 单次请求/单条 WS 连接的 ticker 白名单上限（与 /subscribe 的 max_length 对齐）。
#: 全量指数池最大 600（SXXP），SPX 为 503；上限必须覆盖最大池，否则前端整池订阅
#: 会在 REST 拿到 400、WS 握手被 403，实时列永远停在 connecting。
MAX_TICKERS = 3000
#: REST 与 WS 共用的 tickers 说明
TICKERS_QUERY = (
    "逗号分隔的 ticker 白名单（如 `AAPL US Equity,MSFT US Equity`）；"
    f"缺省返回全部订阅标的，上限 {MAX_TICKERS} 个"
)
#: 池 ID 说明：整池标的由服务端展开，避免把几百个 ticker 拼进 URL
POOL_QUERY = "指数池 ID（如 `SPX`）；整池白名单由服务端从 index_constituent 展开"


def _baseline_lookup(tickers: list) -> dict:
    """日度基线查询（DL-10 适配器；失败由服务层降级为无基线比较）。"""
    from platform_data.adapters import DailyBaselineAdapter

    return {baseline.equ_ticker: baseline for baseline in DailyBaselineAdapter().get_baseline(tickers)}


def parse_tickers(raw: str | None) -> list[str] | None:
    """解析逗号分隔的 ticker 白名单；空值返回 None（不过滤）。"""
    if not raw:
        return None
    items = [part.strip() for part in raw.split(",") if part.strip()]
    if not items:
        return None
    if len(items) > MAX_TICKERS:
        raise HTTPException(
            status_code=400,
            detail=f"Too many tickers ({len(items)}); max {MAX_TICKERS} per request",
        )
    return items


def _pool_tickers(pool_id: str) -> list[str]:
    """按池 ID 从 index_constituent 展开成员（服务端白名单）。"""
    from platform_data.adapters.index_pool import IndexPoolAdapter

    pool = IndexPoolAdapter().get_pool(pool_id)
    return [member.equ_ticker for member in pool.members]


def resolve_tickers(raw: str | None, pool_id: str | None = None) -> list[str] | None:
    """白名单解析：显式 tickers 优先，否则按 pool_id 展开。

    WS 握手请求行有约 8KB 上限（uvicorn/websockets），整池几百个 ticker 拼进
    URL 会被直接 400 拒绝；池 ID 只占几十字节，由服务端展开成员。
    """
    if raw:
        return parse_tickers(raw)
    if not pool_id:
        return None
    from platform_data.adapters.index_pool import IndexPoolUnavailable, UnknownIndexPool

    try:
        items = _pool_tickers(pool_id)
    except (UnknownIndexPool, IndexPoolUnavailable) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if len(items) > MAX_TICKERS:
        raise HTTPException(
            status_code=400,
            detail=f"Pool {pool_id} has {len(items)} tickers; max {MAX_TICKERS}",
        )
    return items


@router.get("/api/market-state/snapshot", response_model=ApiResponse)
async def get_market_state_snapshot(
    tickers: str | None = Query(default=None, description=TICKERS_QUERY),
    pool_id: str | None = Query(default=None, description=POOL_QUERY),
    user: dict = Depends(verify_token),
    bloomberg=Depends(get_bloomberg_service),
) -> ApiResponse:
    """逐票盘中状态快照（开关关闭时返回 `enabled:false`，不报错）。

    `tickers`/`pool_id` 可选：MarketView 股票池工作站只取池内标的，
    避免把全量订单标的推给前端。整池较大时前端只传 `pool_id`，由服务端展开。
    """
    if not mss.intraday_state_enabled():
        return ApiResponse(
            success=True,
            data={"enabled": False, "tickers": []},
            message="intraday market state disabled (EMSXVIEW_INTRADAY_STATE_ENABLED)",
        )
    # 池展开涉及 SQLite 读取，放到线程池，避免阻塞事件循环
    wanted = await asyncio.to_thread(resolve_tickers, tickers, pool_id)
    snapshot = await asyncio.to_thread(
        mss.build_market_state_snapshot,
        bloomberg,
        baseline_lookup=_baseline_lookup,
        tickers=wanted,
    )
    return ApiResponse(success=True, data=mss.snapshot_payload(snapshot))


class SubscribeRequest(BaseModel):
    # 全量指数池最大 600（SXXP），留余量给合并/未来池。
    tickers: list[str] = Field(default_factory=list, max_length=3000)
    #: 可选：ticker → {severity, weight}；用于超上限时的优先级截断（DL-31/218）
    priorities: dict[str, dict] | None = None
    #: 可选池 ID；切换池时替换候选集（不传则按增量合并，兼容旧客户端）。
    pool_id: str | None = None


@router.post("/api/market-state/subscribe", response_model=ApiResponse)
async def subscribe_market_state(
    request: SubscribeRequest,
    user: dict = Depends(verify_token),
    bloomberg=Depends(get_bloomberg_service),
) -> ApiResponse:
    """注册额外 mktdata 订阅标的（057 DL-29：池内标的实时价）。

    订阅由 core 后端发起；MarketView/前端只提交 ticker 列表，不直连 Bloomberg。
    """
    if not mss.intraday_state_enabled():
        return ApiResponse(
            success=True,
            data={"accepted": [], "rejected": 0, "total_extra": 0},
            message="intraday market state disabled (EMSXVIEW_INTRADAY_STATE_ENABLED)",
        )
    stats_method = getattr(bloomberg, "add_mktdata_tickers_with_stats", None)
    if stats_method is None:  # 兼容旧 facade/测试替身
        accepted, rejected, total = bloomberg.add_mktdata_tickers(request.tickers)
        data = {
            "accepted": sorted(accepted), "rejected": rejected, "total_extra": total,
            "session_filtered": 0, "subscription_truncated": rejected > 0,
        }
    else:
        data = stats_method(
            request.tickers,
            priorities=request.priorities,
            pool_id=request.pool_id,
        )
    return ApiResponse(
        success=True,
        data=data,
        message=f"subscribed {len(data.get('accepted') or [])} extra ticker(s)",
    )


@router.get("/api/market-state/thresholds", response_model=ApiResponse)
async def get_monitor_thresholds(user: dict = Depends(verify_token)) -> ApiResponse:
    """MonitorBoard 服务端默认阈值（版本化；用户本地自定义优先于本默认）。"""
    return ApiResponse(success=True, data=mss.monitor_thresholds())


@router.websocket("/ws/market-state")
async def ws_market_state(
    ws: WebSocket,
    tickers: str | None = Query(default=None, description=TICKERS_QUERY),
    pool_id: str | None = Query(default=None, description=POOL_QUERY),
    token: str | None = Query(default=None, description="认证 token（BYPASS_AUTH 时可省略）"),
):
    """每 5 秒推送一次快照；开关关闭时推送 `enabled:false` 心跳。

    `tickers`/`pool_id` 与 REST 同义：连接期固定白名单（前端切换股票池时以新
    URL 重连），服务端按白名单裁剪推送内容并跳过无关标的的基线查询。白名单
    超限或池不可用时直接拒绝握手，不降级成「推送全部标的」。

    鉴权与 REST 同源：先 accept 再校验 token，失败以 4401 关闭让客户端可观测；
    该连接不注册进 order/route 广播网关，避免把订单数据推给行情客户端。
    """
    await ws.accept()
    try:
        _authenticate(token)
    except HTTPException:
        logger.warning("MarketState WS 未认证连接被拒绝")
        await ws.close(code=4401, reason="Unauthorized")
        return
    try:
        # 池展开涉及 SQLite 读取，放到线程池，避免阻塞事件循环
        wanted = await asyncio.to_thread(resolve_tickers, tickers, pool_id)
    except HTTPException:
        await ws.close(code=1008)
        return
    try:
        while True:
            if mss.intraday_state_enabled():
                bloomberg = ws.app.state.bloomberg_service
                snapshot = await asyncio.to_thread(
                    mss.build_market_state_snapshot,
                    bloomberg,
                    baseline_lookup=_baseline_lookup,
                    tickers=wanted,
                )
                await ws.send_text(json.dumps({"type": "market_state", "data": mss.snapshot_payload(snapshot)}))
            else:
                await ws.send_text(
                    json.dumps({"type": "market_state", "data": {"enabled": False, "tickers": []}})
                )
            # 等待推送间隔，同时监听客户端断开：避免连接关闭后任务滞留
            interval = max(0.05, float(settings.EMSXVIEW_MARKET_STATE_PUSH_INTERVAL))
            try:
                message = await asyncio.wait_for(ws.receive(), timeout=interval)
            except asyncio.TimeoutError:
                continue
            if message.get("type") == "websocket.disconnect":
                return
    except (WebSocketDisconnect, RuntimeError):
        return
    except Exception:
        raise
