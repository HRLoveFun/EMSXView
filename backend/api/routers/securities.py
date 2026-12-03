"""证券参考数据端点：英文短名（`SHORT_NAME`）。

MarketView 微服务没有 Bloomberg 会话（只读数据层），池板/盘前单/监控台的「Name」列
经这里取数；服务层有进程内缓存，重复请求不会重复打终端。只读、无写路径。
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query

from deps import verify_token
from schemas import ApiResponse
from services.bloomberg.security_names import FIELD, SecurityNamesService

router = APIRouter(tags=["Securities"])

#: 单次请求的 ticker 上限（与 /api/market-state 对齐）。指数池最大 600（SXXP），
#: 上限必须覆盖整池；前端按 150 分批请求，避免 GET 请求行超过 8KB。
MAX_TICKERS = 3000

_name_service = SecurityNamesService()


def parse_tickers(raw: str | None) -> list[str]:
    """逗号分隔 → 列表；空值或超限直接 400（不静默截断）。"""
    items = [part.strip() for part in (raw or "").split(",") if part.strip()]
    if not items:
        raise HTTPException(status_code=400, detail="tickers 不能为空")
    if len(items) > MAX_TICKERS:
        raise HTTPException(
            status_code=400,
            detail=f"Too many tickers ({len(items)}); max {MAX_TICKERS} per request",
        )
    return items


@router.get("/api/securities/names", response_model=ApiResponse)
async def get_security_names(
    tickers: str = Query(..., description="逗号分隔的 Bloomberg ticker（如 `AAPL US Equity`）"),
    user: dict = Depends(verify_token),
) -> ApiResponse:
    """返回 `{names: {ticker: 英文短名}, missing: [...], field}`；解析不到的进 missing。"""
    wanted = parse_tickers(tickers)
    names, missing = await asyncio.to_thread(_name_service.get_names, wanted)
    return ApiResponse(
        success=True,
        data={"names": names, "missing": missing, "field": FIELD},
        message=f"resolved {len(names)}/{len(wanted)} name(s) via {FIELD}",
    )
