"""Route Speed 用 J3 10 秒 bar 回填路由起点基线（232 / 241 兜底）。

当实时订阅基线只能从首次采样起算（``since_first_sample``，例如网关中断后
重启）时，用盘中库 ``bars_10s_t0`` 的 final 10 秒 bar 还原路由起点处的
累计量/VWAP 基线，使 ``Ivl Vol`` / ``Ivl Fill%`` / ``Ivl VWAP`` 覆盖完整
路由区间而不是采样后的局部窗口。

约束（与 241 设计一致）：

- 只读 ``IntradayStoreReader``（最终 bar），不写库、不触发连接；
- 只在 bar 覆盖从路由起点之前就已开始时才回填（保守，不猜）；
- 多 source 不合并，直接放弃回填；
- 任一数据不自洽（累计量 < bar 区间量等）返回 None，调用方保留原基线。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import math
from typing import Any, Callable, Optional
from zoneinfo import ZoneInfo

from data_access import IntradayStoreReader
from data_access.common.exchange_tz import get_exchange_timezone
from services import route_speed_calc as calc

#: 与 bars_10s_t0 的 source 对齐；多 source 时不合并（241 §6）
J3_BAR_SOURCES = frozenset({"intraday-bar-request-v1", "intraday-j3"})


@dataclass(frozen=True)
class BarBaseline:
    """由 bar 区间反推的路由起点基线（可直接转为 ``calc.Baseline``）。"""

    epoch: float
    cum_volume: float
    cum_vwap: Optional[float]
    bar_volume: float
    bar_vwap: Optional[float]
    bar_count: int
    trade_date: str
    start_hms: str
    end_hms: str


def _to_float(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def _aggregate_bars(bars: list[dict[str, Any]]) -> tuple[float, Optional[float]]:
    """Σvolume 与 Σvalue/Σvolume（缺 value 时按 close×volume 加权）。"""
    volume = 0.0
    value = 0.0
    all_priced_by_value = True
    priced_px = 0.0
    priced_vol = 0.0
    for bar in bars:
        vol = max(0.0, _to_float(bar.get("volume")) or 0.0)
        if vol <= 0:
            continue
        volume += vol
        val = _to_float(bar.get("value"))
        if val is not None and val > 0:
            value += val
        else:
            all_priced_by_value = False
        close = _to_float(bar.get("close"))
        if close is not None and close > 0:
            priced_px += close * vol
            priced_vol += vol
    if volume <= 0:
        return 0.0, None
    if all_priced_by_value and value > 0:
        return volume, value / volume
    if priced_vol > 0:
        return volume, priced_px / priced_vol
    return volume, None


def build_bar_baseline(
    *,
    ticker: str,
    exchange: str,
    route_start_epoch: Optional[float],
    now_utc: datetime,
    current: calc.QuoteSample,
    reader_factory: Optional[Callable[[str], Any]] = None,
) -> Optional[BarBaseline]:
    """由 ``[route_start, now]`` 的 final 10s bar 反推路由起点累计量/VWAP。

    返回 None 表示不可回填（覆盖不足、无 bar、多 source 或数据不自洽）。
    """
    if not ticker or route_start_epoch is None or current.cum_volume is None:
        return None
    tz_name = get_exchange_timezone(exchange or "")
    if not tz_name:
        return None
    try:
        exchange_tz = ZoneInfo(tz_name)
    except Exception:  # noqa: BLE001 - 缺 tzdata 时不可回填
        return None

    start_dt = datetime.fromtimestamp(route_start_epoch, tz=exchange_tz)
    now_local = now_utc.astimezone(exchange_tz)
    # 跨交易所交易日不拼接：bar 表按 order_as_of_date 单日分区。
    if start_dt.date() != now_local.date():
        return None
    trade_date = start_dt.strftime("%Y%m%d")
    start_hms = start_dt.strftime("%H:%M:%S")
    end_hms = now_local.strftime("%H:%M:%S")
    if end_hms <= start_hms:
        return None

    factory = reader_factory or IntradayStoreReader
    try:
        reader = factory(trade_date)
        if not reader.available():
            return None
        # 必须确认路由起点之前已有本交易日 final bar（覆盖从更早开始），
        # 否则无法区分「路由前无成交」与「采集未覆盖」，保守不猜。
        if not reader.read_bars_window(ticker, "00:00:00", start_hms):
            return None
        bars = reader.read_bars_window(ticker, start_hms, end_hms)
    except Exception:  # noqa: BLE001 - 盘中库不可读不阻断面板
        return None
    if not bars:
        return None
    sources = {str(bar.get("source") or "") for bar in bars}
    if len(sources) != 1 or next(iter(sources)) not in J3_BAR_SOURCES:
        return None

    bar_volume, bar_vwap = _aggregate_bars(bars)
    if bar_volume <= 0:
        return None
    if current.cum_volume < bar_volume:
        return None
    baseline_volume = current.cum_volume - bar_volume

    baseline_vwap: Optional[float] = None
    if current.cum_vwap is not None and bar_vwap is not None and baseline_volume > 0:
        derived = (
            current.cum_vwap * current.cum_volume - bar_vwap * bar_volume
        ) / baseline_volume
        if derived > 0 and math.isfinite(derived):
            baseline_vwap = derived

    return BarBaseline(
        epoch=route_start_epoch,
        cum_volume=baseline_volume,
        cum_vwap=baseline_vwap,
        bar_volume=bar_volume,
        bar_vwap=bar_vwap,
        bar_count=len(bars),
        trade_date=trade_date,
        start_hms=start_hms,
        end_hms=end_hms,
    )


def baseline_from_bar(bar: BarBaseline) -> calc.Baseline:
    """转成计算层基线；路由起点之前无成交，故 filled 基线为 0。"""
    return calc.Baseline(
        epoch=bar.epoch,
        cum_volume=bar.cum_volume,
        cum_vwap=bar.cum_vwap,
        filled=0.0,
        basis="since_route_start_bar",
    )


__all__ = ["BarBaseline", "J3_BAR_SOURCES", "baseline_from_bar", "build_bar_baseline"]
