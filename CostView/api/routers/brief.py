"""执行简报 router — ``GET /api/tca/brief``（230）。

时间范围可选：``last=today|prev|day|week|month|quarter|year``、
显式 ``start_date/end_date``（YYYYMMDD）或单日 ``trade_date``（三者互斥）。

交易日解析按**所选市场的本地日期**（``CostView.src.brief_time``），
``source`` 只决定同一目标日内的数据来源，不再改变日期或时间范围：

- ``formal``：正式库；
- ``intraday``：当日盘中临时库（仅单日）；
- ``auto``：正式库已有该日 → 正式；否则 → 盘中；区间自动降级为正式并在
  ``resolution.reason`` 说明。

只读端点；合并模式（core :3000）与独立模式（CostView :8002）共用同一路由。
"""

from __future__ import annotations

import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from CostView.api.concurrency import QueryTimeoutError, run_bounded
from CostView.src import brief_time, execution_brief
from CostView.src.execution_brief import DataNotReadyError
from CostView.src.monitoring import time_range

logger = logging.getLogger(__name__)
router = APIRouter(tags=["CostView Brief"])

_DATE_PATTERN = r"^\d{8}$"


def _parse_thresholds(raw: Optional[str]) -> Optional[dict[str, Any]]:
    """解析前端 Configure 下发的阈值 JSON；None/空 → 后端默认阈值。"""
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"thresholds 非法: {exc}")
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=422, detail="thresholds 必须是 JSON 对象")
    return parsed


def _split_markets(raw: Optional[str]) -> tuple[str, ...]:
    """逗号分隔市场代码 → 大写去重元组。"""
    if not raw:
        return ()
    return tuple(
        dict.fromkeys(
            part.strip().upper() for part in str(raw).split(",") if part.strip()
        )
    )


def _resolved_period(target: brief_time.BriefTarget) -> time_range.TimeRange:
    return time_range.TimeRange(
        start_date=target.start_date,
        end_date=target.end_date,
        preset=target.preset,
        as_of_date=target.as_of_date,
    )


def _attach_resolution(
    data: dict[str, Any],
    *,
    target: brief_time.BriefTarget,
    requested: dict[str, Any],
    source: str,
    reason: str,
    markets: tuple[str, ...],
) -> None:
    """把「请求 → 实际解析 → 来源」写进 payload，供前端展示差异原因。"""
    data["period"]["preset"] = target.preset
    data["period"]["label"] = target.label
    data.setdefault("source", "formal")
    status = data.get("data_status") or "ok"
    if status == "ok" and data["coverage"]["orders"] == 0:
        status = "no_data" if data["source"] == "formal" else "no_trades"
    data["data_status"] = status
    if status == "no_data" and not data.get("available_range"):
        data["available_range"] = execution_brief.available_formal_range(markets)
    data["resolution"] = {
        "requested": requested,
        "resolved": {
            "preset": target.preset,
            "label": target.label,
            "start_date": target.start_date,
            "end_date": target.end_date,
            "trade_date": target.trade_date,
        },
        "source": data["source"],
        "reason": reason,
        "market_today": target.market_today,
        "non_trading_day": target.non_trading_day,
    }


class BriefResponse(BaseModel):
    """统一执行简报响应包装（与 costview / trader 端点同信封）。"""

    success: bool
    data: Optional[dict] = None
    message: str = ""


@router.get("/api/tca/brief", response_model=BriefResponse)
async def get_execution_brief(
    last: Optional[str] = Query(
        None, pattern="^(day|prev|today|week|month|quarter|year)$",
        description="时间范围预设：today=当天（市场本地）/prev=上一交易日/day=最近数据日/…",
    ),
    start_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    end_date: Optional[str] = Query(None, pattern=_DATE_PATTERN),
    trade_date: Optional[str] = Query(
        None, pattern=_DATE_PATTERN,
        description="单日目标交易日（与 last、start_date/end_date 互斥）",
    ),
    trader: Optional[str] = Query(None, max_length=200, description="TraderName，逗号分隔"),
    ticker: Optional[str] = Query(None, max_length=200, description="equ_ticker，逗号分隔"),
    exchange: Optional[str] = Query(None, max_length=200, description="市场，逗号分隔"),
    side: Optional[str] = Query(None, max_length=20, description="BUY/SELL，逗号分隔"),
    strategy_type: Optional[str] = Query(None, max_length=200, description="StrategyType，逗号分隔"),
    algo: Optional[str] = Query(None, max_length=200, description="algo，逗号分隔"),
    broker: Optional[str] = Query(None, max_length=200, description="Broker，逗号分隔"),
    top_n: int = Query(10, ge=1, le=50, description="Top 订单条数"),
    thresholds: Optional[str] = Query(
        None, description="JSON 阈值规则覆盖（与 Report 同契约；缺省用后端默认）",
    ),
    source: str = Query(
        "formal", pattern="^(formal|auto|intraday)$",
        description="formal=正式库；intraday=当日盘中临时（仅单日）；auto=正式优先、缺该日再盘中",
    ),
):
    """执行简报：订单级概览 / 买卖拆分 / 完成分桶 / 成本桥 / 异常 / 数据缺口。"""
    # 在通用异常兜底之前完成解析，确保非法 JSON 仍返回 422（而非被转成 500）
    rules = _parse_thresholds(thresholds)
    markets = _split_markets(exchange)
    if trade_date and (last or start_date or end_date):
        raise HTTPException(
            status_code=422,
            detail="trade_date 与 last / start_date / end_date 互斥，只能选择一种时间范围参数",
        )
    if last and (start_date or end_date):
        raise HTTPException(
            status_code=422,
            detail="last 与 start_date / end_date 互斥，只能选择一种时间范围参数",
        )
    effective_last = last
    if not last and not start_date and not end_date and not trade_date:
        effective_last = "day"

    try:
        latest = None
        if effective_last == "day":
            latest = execution_brief.latest_formal_date(markets)
            if not latest:
                raise DataNotReadyError(
                    "tca_route_summary 无可用交易日（数据尚未生成）；"
                    "数据更新维护的唯一写入方是独立仓库 EMSXDataPipeline。"
                )
        target = brief_time.prepare_target(
            last=effective_last,
            start_date=start_date,
            end_date=end_date,
            trade_date=trade_date,
            markets=markets,
            latest_data_date=latest,
        )

        requested_source = source
        if requested_source == "intraday" and not target.single_day:
            raise ValueError("当日临时口径仅支持单日时间范围；区间请改用正式口径。")
        if requested_source == "intraday" and target.non_trading_day:
            raise ValueError(
                f"目标日期 {target.trade_date} 为非交易日，没有盘中数据；请改用正式口径。"
            )
        if requested_source == "intraday" and algo:
            raise ValueError("当日临时口径不支持 Algo 筛选；请改用正式口径。")

        if requested_source == "intraday":
            actual_source, reason = "intraday", "intraday_requested"
        elif requested_source == "formal":
            actual_source, reason = "formal", "formal_requested"
        elif not target.single_day:
            actual_source, reason = "formal", "range_requires_formal"
        elif target.non_trading_day:
            actual_source, reason = "formal", "non_trading_day"
        elif target.trade_date and execution_brief.formal_date_available(target.trade_date, markets):
            actual_source, reason = "formal", "formal_has_target_date"
        else:
            actual_source, reason = "intraday", "formal_missing_intraday"

        formal_args = {
            "start_date": target.start_date,
            "end_date": target.end_date,
            "last": None,
            "trader": trader, "ticker": ticker, "exchange": exchange, "side": side,
            "strategy_type": strategy_type, "algo": algo, "broker": broker,
            "top_n": top_n, "thresholds": rules,
            "markets": markets,
            "resolved_period": _resolved_period(target),
        }
        intraday_args = {
            "trade_date": target.trade_date,
            "trader": trader, "ticker": ticker, "exchange": exchange, "side": side,
            "strategy_type": strategy_type, "broker": broker,
            "top_n": top_n, "thresholds": rules,
        }

        async def _build_formal() -> dict:
            # 大区间（季度/年度）订单级聚合为同步重查询：卸载到线程池并受并发/超时护栏，
            # 避免阻塞事件循环（与 analyze / 交易员导出同一约定）。
            return await run_bounded(execution_brief.build_brief, **formal_args)

        if actual_source == "intraday":
            try:
                data = await run_bounded(
                    execution_brief.build_intraday_brief, **intraday_args
                )
            except DataNotReadyError:
                # 显式盘中，或目标就是市场今天：数据未就绪必须显式 503，
                # 不能退回另一个日期冒充「今天」。
                if requested_source == "intraday" or target.trade_date == target.market_today:
                    raise
                data = await _build_formal()
                actual_source, reason = "formal", "intraday_missing_past_date"
        else:
            data = await _build_formal()

        _attach_resolution(
            data,
            target=target,
            requested={
                "last": effective_last,
                "start_date": start_date,
                "end_date": end_date,
                "trade_date": trade_date,
                "source": requested_source,
                "markets": list(markets),
            },
            source=actual_source,
            reason=reason,
            markets=markets,
        )
    except QueryTimeoutError as exc:
        raise HTTPException(
            status_code=503, detail={"code": "query_timeout", "message": str(exc)},
        )
    except DataNotReadyError as exc:
        raise HTTPException(
            status_code=503, detail={"code": "data_not_ready", "message": str(exc)},
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "data_source_unavailable",
                "message": f"CostView database not found: {exc}",
            },
        )
    except Exception as exc:  # noqa: BLE001 - 路由层统一转 500
        logger.error("执行简报查询失败: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"执行简报查询错误: {exc}")

    return BriefResponse(
        success=True, data=data,
        message=f"执行简报 {data['period']['start_date']}~{data['period']['end_date']}",
    )
