"""Brief 目标期间解析：市场本地日期、单日预设与区间。

与 ``monitoring.time_range`` 的分工：

- ``time_range`` 负责 report / CLI / 通用 API 的 last 预设与显式区间；
- 本模块只为执行简报解析「当天 / 上一交易日 / 最近数据日 / 指定交易日」，
  按**所选市场的本地日期**判定，避免服务器时区或跨日导致「当天」错位。

单个市场未注册、多市场当前不在同一交易日时，``market_clock`` / ``prepare_target``
显式抛 ``ValueError``，由路由层转 422——不静默猜测日期。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Iterable, Optional
from zoneinfo import ZoneInfo

from platform_data.adapters.session import ExchangeSessionAdapter

from .monitoring import time_range

#: 允许盘中临时口径的单日预设
SINGLE_DAY_PRESETS: tuple[str, ...] = ("today", "prev", "day", "trade_date")

#: 期间展示文案（与 execution_brief.PERIOD_LABELS 保持一致）
TARGET_LABELS: dict[str, str] = {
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


def _now() -> datetime:
    """当前时刻（可测试注入：monkeypatch 本函数）。"""
    return datetime.now().astimezone()


def _fmt(value: date) -> str:
    return value.strftime("%Y%m%d")


def _parse_date(raw: str) -> date:
    """接受 ``YYYYMMDD`` 或 ``YYYY-MM-DD``；非法值抛 ValueError。"""
    text = str(raw or "").strip()
    for pattern in ("%Y%m%d", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    raise ValueError(f"日期格式必须为 YYYYMMDD 或 YYYY-MM-DD：{raw!r}")


@dataclass(frozen=True)
class MarketClock:
    """所选市场各自的本地日期（用于单日目标与区间参考日）。

    ``unknown`` 为会话注册表未覆盖的交易所代码（如 PW/CN/SZ）：这些市场
    无法换算本地日期，按服务器本地日期兜底并记入 ``unknown``，**不得**因此
    让正式查询失败（正式库仍可按这些代码过滤）。
    """

    today: date
    per_market: dict[str, date]
    unknown: tuple[str, ...] = ()

    @property
    def mixed(self) -> bool:
        known = [value for code, value in self.per_market.items() if code not in self.unknown]
        return len(set(known)) > 1

    def describe(self) -> str:
        return "、".join(f"{code}={_fmt(value)}" for code, value in self.per_market.items())


@dataclass(frozen=True)
class BriefTarget:
    """解析后的目标期间；``single_day`` 决定是否允许盘中临时口径。"""

    start_date: str
    end_date: str
    preset: str
    label: str
    single_day: bool
    trade_date: Optional[str]
    market_today: str
    as_of_date: str
    non_trading_day: bool = False
    reason: str = ""


def market_clock(markets: Iterable[str], now: Optional[datetime] = None) -> MarketClock:
    """按市场时区取各自「今天」；未注册市场按服务器日期兜底，不阻断查询。"""
    codes = tuple(
        dict.fromkeys(code.strip().upper() for code in markets if code and code.strip())
    )
    reference = now or _now()
    if not codes:
        return MarketClock(reference.date(), {})
    adapter = ExchangeSessionAdapter()
    per_market: dict[str, date] = {}
    unknown: list[str] = []
    for code in codes:
        session = adapter.get_session(code)
        if session is None:
            per_market[code] = reference.date()
            unknown.append(code)
            continue
        per_market[code] = reference.astimezone(ZoneInfo(session.timezone)).date()
    known = [value for code, value in per_market.items() if code not in unknown]
    return MarketClock(max(known) if known else reference.date(), per_market, tuple(unknown))


def prepare_target(
    *,
    last: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    trade_date: Optional[str] = None,
    markets: Iterable[str] = (),
    latest_data_date: Optional[str] = None,
    now: Optional[datetime] = None,
) -> BriefTarget:
    """把请求参数解析为市场本地的目标期间。

    Raises:
        ValueError: 市场未注册、单日预设遇多市场不同交易日、日期非法/未来、
            ``last=day`` 但库内无数据。
    """
    clock = market_clock(markets, now)
    today = clock.today
    if trade_date:
        target = _parse_date(trade_date)
        _assert_not_future(target, today)
        return _single(target, "trade_date", today)
    if last == "today":
        _assert_single_market_day(clock)
        return _single(today, "today", today)
    if last == "prev":
        _assert_single_market_day(clock)
        return _single(_previous_weekday(today), "prev", today)
    if last == "day":
        if not latest_data_date:
            raise ValueError("tca_route_summary 无可用交易日（数据尚未生成）")
        return _single(_parse_date(latest_data_date), "day", today)
    if start_date or end_date:
        return _range(start_date, end_date, today)
    if last in time_range.LAST_PRESETS:
        period = time_range.resolve_time_range(last=last, today=today)
        return BriefTarget(
            start_date=period.start_date,
            end_date=period.end_date,
            preset=last,
            label=TARGET_LABELS.get(last, last),
            single_day=False,
            trade_date=None,
            market_today=_fmt(today),
            as_of_date=period.as_of_date or _fmt(today),
        )
    raise ValueError(
        "期间参数非法：需要 last=day|prev|today|week|month|quarter|year "
        "或成对的 start_date/end_date 或 trade_date"
    )


def _single(target: date, preset: str, market_today: date) -> BriefTarget:
    return BriefTarget(
        start_date=_fmt(target),
        end_date=_fmt(target),
        preset=preset,
        label=TARGET_LABELS.get(preset, preset),
        single_day=True,
        trade_date=_fmt(target),
        market_today=_fmt(market_today),
        as_of_date=_fmt(target),
        non_trading_day=target.weekday() >= 5,
    )


def _range(start_date: Optional[str], end_date: Optional[str], today: date) -> BriefTarget:
    if not start_date or not end_date:
        raise ValueError("start_date 与 end_date 必须同时提供")
    start = _parse_date(start_date)
    end = _parse_date(end_date)
    if start > end:
        raise ValueError(f"起始日期晚于截止日期：{_fmt(start)} > {_fmt(end)}")
    _assert_not_future(end, today)
    single = start == end
    return BriefTarget(
        start_date=_fmt(start),
        end_date=_fmt(end),
        preset="trade_date" if single else "custom",
        label="指定交易日" if single else "自定义区间",
        single_day=single,
        trade_date=_fmt(start) if single else None,
        market_today=_fmt(today),
        as_of_date=_fmt(end),
    )


def _assert_not_future(target: date, market_today: date) -> None:
    if target > market_today:
        raise ValueError(
            f"目标日期 {_fmt(target)} 晚于所选市场今天 {_fmt(market_today)}"
            "（按市场本地日期判定，未做日期替换）"
        )


def _assert_single_market_day(clock: MarketClock) -> None:
    if clock.mixed:
        raise ValueError(
            "所选市场当前不在同一交易日（" + clock.describe() + "）；"
            "单日口径请只选一个市场，或改用正式区间"
        )


def _previous_weekday(current: date) -> date:
    cursor = current - timedelta(days=1)
    while cursor.weekday() >= 5:
        cursor -= timedelta(days=1)
    return cursor


__all__ = [
    "BriefTarget",
    "MarketClock",
    "SINGLE_DAY_PRESETS",
    "TARGET_LABELS",
    "market_clock",
    "prepare_target",
]
