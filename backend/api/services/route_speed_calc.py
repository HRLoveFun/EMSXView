"""Route 级实时执行速度计算（232）——纯函数，零 IO。

口径（全部来自实时订阅缓存，不依赖盘后 fills/bar）：

- 区间市场量 = 当前累计成交量 − 基线累计成交量；
- 区间 VWAP = (当前累计 VWAP×量 − 基线累计 VWAP×量) ÷ 区间量；
- 区间参与率 = 路由成交增量 ÷ 区间市场量；
- 日累计参与率 = dayFill ÷ 当日累计市场量（区间参与率的下界，仅下界已超 cap 才告警）；
- 价格偏离符号：`(Avg Px − Ivl VWAP) × sign`，sign：BUY=-1、SELL=+1（正=有利、负=不利）；`VWAP_DEVIATION` 按不利幅度 `-Dev bps` 告警。

任何不可得指标一律 None + ``data_status`` 标注原因，不插值、不猜数。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timezone, tzinfo
from typing import Any, Callable, Mapping, Optional
from zoneinfo import ZoneInfo

from data_access.common.exchange_tz import get_exchange_timezone
from platform_data.adapters.session import ExchangeSessionAdapter
from platform_data.contracts.algo_taxonomy import classify_algo
from services.market_session import EXCHANGE_ALIASES, exchange_for_ticker

_SESSIONS = ExchangeSessionAdapter()

#: 阈值版本（变更即升版；随响应下发）
ROUTE_SPEED_THRESHOLDS_VERSION = "route-speed-v1"

#: 判定阈值（v1 为服务端常量，不做前端编辑）
ROUTE_SPEED_THRESHOLDS: dict[str, float] = {
    "participation_warn_ratio": 1.0,
    "participation_critical_ratio": 1.25,
    "speed_warn_ratio": 2.0,
    "speed_critical_ratio": 3.0,
    "ahead_warn_pp": 20.0,
    "ahead_critical_pp": 35.0,
    "vwap_dev_warn_bps": 10.0,
    "vwap_dev_critical_bps": 25.0,
    "min_elapsed_minutes": 1.0,
    # cap 缺失时，参与率达到该值只给 info 提示（不是 cap，不进入告警计数）
    "cap_missing_review_ratio": 0.10,
}

#: 终态路由状态：已分配/已取消/已成交/被拒等，不再纳入监控。
#: 订阅缓存中的 status 是 EMSX 原始串（`_merge_route_update` 强制写原始值），
#: 券商还会出现 `ROUTE-ERR` / `DONE` / `EXPIRED` 等写法，一并视为终态。
TERMINAL_STATUSES = frozenset(
    {
        "ALLOCATED", "BUST", "CANCEL", "CANCELLED", "COMPLETED", "CORRECTED",
        "DONE", "EXPIRED", "FILLED", "REJECTED", "ROUTE-ERR",
    }
)


def is_active_status(status: Any) -> bool:
    """非终态且非空即视为活跃。

    用「排除终态」而不是「白名单活跃态」：EMSX 的活跃写法很多
    （SENT / A-SENT / OA-SENT / HOLD / CXLREQ / CXLREJ / CXLREP /
    CXLRPRQ / CXLRPRJ / REPPEN / OMS-PEND 等），白名单会因写法差异漏路由。
    未知状态按活跃处理（宁可多显示，不可漏监控）；状态为空则不显示。
    """
    text = str(status or "").strip().upper()
    return bool(text) and text not in TERMINAL_STATUSES


_SEVERITY_RANK = {"critical": 3, "warning": 2, "info": 1, "healthy": 0}


@dataclass(frozen=True)
class QuoteSample:
    """某时刻的行情累计量/累计 VWAP 采样。"""

    epoch: float
    cum_volume: Optional[float]
    cum_vwap: Optional[float]


@dataclass(frozen=True)
class Baseline:
    """路由的区间起点（累计量/VWAP 与路由成交量的快照）。"""

    epoch: float
    cum_volume: Optional[float]
    cum_vwap: Optional[float]
    filled: float
    basis: str  # since_route_start | since_route_start_bar | since_first_sample


@dataclass(frozen=True)
class IntervalMarket:
    """区间市场量/VWAP；status: ok | no_volume | no_vwap | no_quote | stale。"""

    volume: Optional[float]
    vwap: Optional[float]
    status: str


# ---------------------------------------------------------------------------
# 解析
# ---------------------------------------------------------------------------

def to_number(value: Any) -> Optional[float]:
    """数值化；None/非数值/NaN/Inf 一律 None。"""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def _compact_seconds(text: Any) -> Optional[int]:
    """紧凑时间（HHMMSS / HMMSS / HHMM）→ 当日秒数；非法返回 None。"""
    digits = re.sub(r"\D", "", str(text or ""))
    if len(digits) == 6:
        hour, minute, second = int(digits[:2]), int(digits[2:4]), int(digits[4:])
    elif len(digits) == 5:
        hour, minute, second = int(digits[:1]), int(digits[1:3]), int(digits[3:])
    elif len(digits) == 4:
        hour, minute, second = int(digits[:2]), int(digits[2:]), 0
    else:
        return None
    if not (0 <= hour < 24 and 0 <= minute < 60 and 0 <= second < 60):
        return None
    return hour * 3600 + minute * 60 + second


def _hms_seconds(text: Any) -> Optional[int]:
    """``HH:MM`` / ``HH:MM:SS`` → 当日秒数；非法返回 None。"""
    parts = str(text or "").strip().split(":")
    if len(parts) not in (2, 3):
        return None
    try:
        hour, minute = int(parts[0]), int(parts[1])
        second = int(parts[2]) if len(parts) == 3 else 0
    except ValueError:
        return None
    if not (0 <= hour < 24 and 0 <= minute < 60 and 0 <= second < 60):
        return None
    return hour * 3600 + minute * 60 + second


def _route_create_seconds(text: Any) -> Optional[int]:
    """EMSX 路由创建时间 → 当日秒数。

    实盘证据（2026-12-11，723 条路由）：``EMSX_ROUTE_CREATE_TIME`` 返回的是
    **当日秒数**而不是 HHMMSS：``60617`` = 16:50:17（订单 createdAt 16:42:58
    + 7m19s），``44113`` = 12:15:13（订单 12:07:37）。若按 HHMMSS 解析会把
    16:50:17 读成 06:06:17，导致 Elapsed/Speed/Ahead 全错。

    兼容旧调用：4 位仍按 HHMM；5/6 位且数值 ≥ 86400 时回退到 HHMMSS/HMMSS。
    """
    digits = re.sub(r"\D", "", str(text or ""))
    if not digits:
        return None
    value = int(digits)
    if len(digits) in (5, 6) and 0 <= value < 86_400:
        return value
    return _compact_seconds(digits)


def _coerce_utc(now: datetime) -> datetime:
    """naive 按服务器本地时间解释；aware 统一转 UTC。"""
    return now.astimezone(timezone.utc) if now.tzinfo else now.astimezone()


def _route_date_matches(route: Mapping[str, Any], server_now: datetime) -> bool:
    """创建日期与服务器本地日期同日；日期缺失视为通过，非法日期视为不通过。"""
    date_text = str(route.get("routeCreateDate") or "").strip()
    if not (len(date_text) == 8 and date_text.isdigit()):
        return True
    try:
        created = datetime.strptime(date_text, "%Y%m%d").date()
    except ValueError:
        return False
    return created == server_now.date()


def _strategy_text(route: Mapping[str, Any], live_key: str, persisted_key: str) -> str:
    """策略字段取值：券商实时值优先，下单快照兜底；空串视为缺失。"""
    text = str(route.get(live_key) or "").strip()
    if text:
        return text
    return str(route.get(persisted_key) or "").strip()


def _route_created_epoch(
    route: Mapping[str, Any], server_now: datetime, server_tz: tzinfo,
) -> Optional[float]:
    """``routeCreateDate`` + ``routeCreateTime``（服务器本地秒数）→ epoch。"""
    seconds = _route_create_seconds(route.get("routeCreateTime"))
    if seconds is None:
        return None
    date_text = str(route.get("routeCreateDate") or "").strip()
    if len(date_text) == 8 and date_text.isdigit():
        try:
            date = datetime.strptime(date_text, "%Y%m%d").date()
        except ValueError:
            return None
    else:
        date = server_now.date()
    moment = datetime(
        date.year, date.month, date.day,
        seconds // 3600, (seconds % 3600) // 60, seconds % 60,
        tzinfo=server_tz,
    )
    return moment.timestamp()


def _strategy_start_epoch(
    route: Mapping[str, Any], server_now: datetime, server_tz: tzinfo,
) -> Optional[float]:
    """``strategyStartTime``（交易所本地 HH:MM）→ epoch；时区未知不猜。"""
    seconds = _hms_seconds(_strategy_text(route, "strategyStartTime", "_persisted_start_time"))
    if seconds is None:
        return None
    tz_name = get_exchange_timezone(route.get("exchange") or "")
    if not tz_name:
        return None
    try:
        exchange_tz = ZoneInfo(tz_name)
    except Exception:  # noqa: BLE001 - 缺 tzdata 时退化为无策略起始
        return None
    date_text = str(route.get("routeCreateDate") or "").strip()
    if len(date_text) == 8 and date_text.isdigit():
        try:
            server_date = datetime.strptime(date_text, "%Y%m%d").date()
        except ValueError:
            server_date = server_now.date()
    else:
        server_date = server_now.date()
    # 服务器本地日期 → 交易所日期（跨午夜时美股/欧股可能仍是前一交易日）。
    exchange_date = datetime(
        server_date.year, server_date.month, server_date.day, 12, 0, tzinfo=server_tz,
    ).astimezone(exchange_tz).date()
    moment = datetime(
        exchange_date.year, exchange_date.month, exchange_date.day,
        seconds // 3600, (seconds % 3600) // 60, seconds % 60,
        tzinfo=exchange_tz,
    )
    return moment.timestamp()


def parse_route_start_epoch(
    route: Mapping[str, Any], now: datetime, *, server_tz: Optional[tzinfo] = None,
) -> Optional[float]:
    """路由起始 epoch；取 route 创建与策略开始中较晚且不晚于当前者。

    - ``routeCreateTime`` 是**服务器本地**当日秒数（EMSX 实测）；
    - ``strategyStartTime`` 是**交易所本地**时刻；
    - 两者先各自换算成 epoch 再比较，避免混用两种时区。
    """
    now_utc = _coerce_utc(now)
    server_tz = server_tz or now_utc.astimezone().tzinfo
    server_now = now_utc.astimezone(server_tz)
    if not _route_date_matches(route, server_now):
        return None
    now_epoch = now_utc.timestamp()
    candidates: list[float] = []
    for candidate in (
        _route_created_epoch(route, server_now, server_tz),
        _strategy_start_epoch(route, server_now, server_tz),
    ):
        if candidate is not None and candidate <= now_epoch:
            candidates.append(candidate)
    return max(candidates) if candidates else None


def parse_route_start(
    route: Mapping[str, Any], now: datetime, *, server_tz: Optional[tzinfo] = None,
) -> Optional[datetime]:
    """路由起始时刻（服务器本地 naive；保留给测试/调用方展示）。"""
    now_utc = _coerce_utc(now)
    epoch = parse_route_start_epoch(route, now_utc, server_tz=server_tz)
    if epoch is None:
        return None
    tz = server_tz or now_utc.astimezone().tzinfo
    return datetime.fromtimestamp(epoch, tz=tz).replace(tzinfo=None)


def planned_minutes(route: Mapping[str, Any]) -> Optional[float]:
    """策略计划时长（分钟）；窗口缺失或 end ≤ start → None。"""
    start = _hms_seconds(_strategy_text(route, "strategyStartTime", "_persisted_start_time"))
    end = _hms_seconds(_strategy_text(route, "strategyEndTime", "_persisted_end_time"))
    if start is None or end is None or end <= start:
        return None
    return (end - start) / 60.0


def _session_exchange(route: Mapping[str, Any]) -> Optional[str]:
    """路由 exchange → 交易所会话注册表键；支持 ticker 后缀与别名兜底。"""
    raw = str(route.get("exchange") or "").strip().upper()
    ticker_exchange = (
        exchange_for_ticker(str(route.get("ticker") or ""))
        if route.get("ticker") else ""
    )
    for code in (raw, ticker_exchange):
        if not code:
            continue
        normalized = EXCHANGE_ALIASES.get(code, code)
        if _SESSIONS.get_session(normalized) is not None:
            return normalized
    return None


def market_close_at(route: Mapping[str, Any], now: datetime) -> Optional[str]:
    """该路由交易所当日的收市时刻（ISO UTC）；半日市覆盖优先，未知市场返回 None。

    使用交易所本地日期与交易所时区换算 UTC；不猜、不补节假日日历。
    """
    exchange = _session_exchange(route)
    if not exchange:
        return None
    session = _SESSIONS.get_session(exchange)
    if session is None:
        return None
    try:
        exchange_tz = ZoneInfo(session.timezone)
    except Exception:  # noqa: BLE001 - 缺 tzdata 时退化为不可得
        return None
    now_utc = _coerce_utc(now)
    local_date = now_utc.astimezone(exchange_tz).date()
    close_text = _SESSIONS.closing_time_for(exchange, local_date) or session.market_close
    seconds = _hms_seconds(close_text)
    if seconds is None:
        return None
    close_local = datetime(
        local_date.year, local_date.month, local_date.day,
        seconds // 3600, (seconds % 3600) // 60, seconds % 60,
        tzinfo=exchange_tz,
    )
    return close_local.astimezone(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# 区间市场
# ---------------------------------------------------------------------------

def derive_interval_market(base: QuoteSample, now: QuoteSample) -> IntervalMarket:
    """累计量/VWAP 差分 → 区间量/VWAP（不可得时显式标原因）。"""
    if base.cum_volume is None or now.cum_volume is None:
        return IntervalMarket(None, None, "no_volume")
    volume = now.cum_volume - base.cum_volume
    if volume <= 0:
        return IntervalMarket(None, None, "no_volume")
    if base.cum_vwap is None or now.cum_vwap is None:
        return IntervalMarket(volume, None, "no_vwap")
    value = now.cum_vwap * now.cum_volume - base.cum_vwap * base.cum_volume
    vwap = value / volume
    if vwap <= 0:
        return IntervalMarket(volume, None, "no_vwap")
    return IntervalMarket(volume, round(vwap, 6), "ok")


# ---------------------------------------------------------------------------
# 行装配
# ---------------------------------------------------------------------------

def _identity(route: Mapping[str, Any]) -> dict:
    sequence, route_id = route.get("sequence"), route.get("routeId")
    broker = route.get("broker") or ""
    return {
        "route_key": str(route.get("id") or f"{sequence}.{route_id}"),
        "sequence": sequence,
        "route_id": route_id,
        "ticker": route.get("ticker") or "",
        "side": (route.get("side") or "").upper(),
        "broker": broker,
        "algo_family": classify_algo(broker, route.get("strategyType")),
        "strategy_type": route.get("strategyType") or "",
        "status": route.get("status") or "",
        "currency": route.get("currency") or "",
        "exchange": route.get("exchange") or "",
    }


def _vol_cap(route: Mapping[str, Any]) -> tuple[Optional[float], str]:
    """vol cap（小数）与来源。

    券商实时 ``strategyPartRate1/2`` 优先；缺失时回落到下单时持久化的
    ``_persisted_part_rate1/2``（来源显式标 ``persisted_``，不冒充实时）。
    """
    for field, source in (
        ("strategyPartRate1", "route_part_rate1"),
        ("strategyPartRate2", "route_part_rate2"),
        ("_persisted_part_rate1", "persisted_part_rate1"),
        ("_persisted_part_rate2", "persisted_part_rate2"),
    ):
        rate = to_number(route.get(field))
        if rate is not None and rate > 0:
            return rate / 100.0, source
    return None, "missing"


def _quantities(route: Mapping[str, Any]) -> dict:
    amount = max(0.0, to_number(route.get("amount")) or 0.0)
    filled = max(0.0, to_number(route.get("filled")) or 0.0)
    day_fill = to_number(route.get("dayFill"))
    if day_fill is None or day_fill < 0:
        day_fill = filled
    avg_price = to_number(route.get("avgPrice"))
    if avg_price is None:
        avg_price = to_number(route.get("dayAvgPrice"))
    last_shares = max(0.0, to_number(route.get("lastShares")) or 0.0)
    return {
        "amount": amount,
        "filled": filled,
        "day_fill": day_fill,
        "avg_price": avg_price,
        "last_shares": last_shares,
        "fill_pct": (filled / amount * 100.0) if amount > 0 else None,
        "last_fill_ratio": (last_shares / amount) if amount > 0 else None,
    }


def _observed_delta(qty: dict, baseline: Optional[Baseline]) -> Optional[float]:
    """观测窗口内的路由成交增量；无基线 → None。"""
    return (qty["filled"] - baseline.filled) if baseline is not None else None


def _participation(qty: dict, interval: IntervalMarket, baseline: Optional[Baseline],
                   cum_volume: Optional[float]) -> dict:
    delta = _observed_delta(qty, baseline)
    participation = (delta / interval.volume) if (delta is not None and interval.volume) else None
    day_lb = (qty["day_fill"] / cum_volume) if (cum_volume and cum_volume > 0) else None
    return {"interval_participation": participation, "day_participation_lb": day_lb}


def _speed_value(delta: Optional[float], observed_min: Optional[float]) -> Optional[float]:
    if delta is None or not observed_min or observed_min <= 0:
        return None
    return delta / observed_min


def _planned_speed_value(amount: float, plan_min: Optional[float]) -> Optional[float]:
    if not plan_min or amount <= 0:
        return None
    return amount / plan_min


def _ahead_value(filled: float, amount: float, route_elapsed_min: Optional[float],
                 plan_min: Optional[float]) -> Optional[float]:
    if not plan_min or route_elapsed_min is None or amount <= 0:
        return None
    return (filled / amount - route_elapsed_min / plan_min) * 100.0


def _speeds(qty: dict, baseline: Optional[Baseline], observed_min: Optional[float],
            route_elapsed_min: Optional[float], plan_min: Optional[float]) -> dict:
    speed = _speed_value(_observed_delta(qty, baseline), observed_min)
    planned = _planned_speed_value(qty["amount"], plan_min)
    return {
        "speed_shares_per_min": speed,
        "planned_speed_shares_per_min": planned,
        "speed_ratio": (speed / planned) if (speed is not None and planned and planned > 0) else None,
        "ahead_pp": _ahead_value(qty["filled"], qty["amount"], route_elapsed_min, plan_min),
    }


def _deviation_sign(side: str) -> float:
    """偏离符号：BUY -1、SELL +1（正=有利，负=不利）。"""
    return -1.0 if side == "BUY" else (1.0 if side == "SELL" else 0.0)


def _price_deviation_price(qty: dict, side: str, interval: IntervalMarket) -> Optional[float]:
    """价格偏离：(Avg Px − Ivl VWAP) × sign；BUY 买低为正、SELL 卖高为正。"""
    if qty["avg_price"] is None or not interval.vwap:
        return None
    sign = _deviation_sign(side)
    if not sign:
        return None
    return (qty["avg_price"] - interval.vwap) * sign


def _notional_deviation(qty: dict, side: str, interval: IntervalMarket) -> Optional[float]:
    """名义偏离：(Avg Px − Ivl VWAP) × sign × Filled。"""
    price = _price_deviation_price(qty, side, interval)
    if price is None:
        return None
    return price * qty["filled"]


def _price_deviation(qty: dict, side: str, interval: IntervalMarket) -> Optional[float]:
    """偏离（bps）：(Avg Px − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4（正=有利，负=不利）。"""
    price = _price_deviation_price(qty, side, interval)
    if price is None or not interval.vwap:
        return None
    return price / interval.vwap * 10_000.0


def _data_status(interval: IntervalMarket, baseline: Optional[Baseline],
                 observed_min: Optional[float], cap_source: str,
                 plan_min: Optional[float], limits: Mapping[str, float]) -> dict:
    status = interval.status
    quote = status if status in ("no_quote", "stale") else "ok"
    volume = (
        "stale" if status in ("stale_volume", "stale")
        else ("ok" if interval.volume is not None else "missing")
    )
    vwap = (
        "stale" if status in ("stale_vwap", "stale_volume", "stale")
        else ("ok" if interval.vwap is not None else "missing")
    )
    if baseline is None or observed_min is None:
        window = "no_baseline"
    elif observed_min < limits["min_elapsed_minutes"]:
        window = "warming_up"
    else:
        window = "ok"
    # Dev bps 只有「区间起点=route 起点」且 VWAP 未过期时才与 Avg Px 同窗口；
    # since_first_sample / stale VWAP 时只展示数值，不触发告警。
    deviation = (
        "missing" if baseline is None
        else ("partial" if baseline.basis == "since_first_sample" or vwap == "stale" else "ok")
    )
    return {
        "baseline": baseline.basis if baseline is not None else "none",
        "quote": quote,
        "vwap": vwap,
        "volume": volume,
        "cap": cap_source,
        "schedule": "ok" if plan_min is not None else "missing",
        "window": window,
        "deviation": deviation,
    }


def build_route_speed_row(
    route: Mapping[str, Any],
    *,
    interval: IntervalMarket,
    baseline: Optional[Baseline],
    route_elapsed_min: Optional[float],
    observed_min: Optional[float],
    cum_volume: Optional[float] = None,
    thresholds: Optional[Mapping[str, float]] = None,
    market_close_at: Optional[str] = None,
) -> dict:
    """装配单条路由的实时速度行；不可得字段为 None 并在 data_status 标原因。"""
    limits = dict(ROUTE_SPEED_THRESHOLDS)
    if thresholds:
        limits.update(thresholds)

    row = _identity(route)
    qty = _quantities(route)
    cap, cap_source = _vol_cap(route)
    plan_min = planned_minutes(route)
    participation = _participation(qty, interval, baseline, cum_volume)

    row.update(qty)
    row.update(participation)
    row.update(_speeds(qty, baseline, observed_min, route_elapsed_min, plan_min))
    row.update({
        "route_elapsed_min": route_elapsed_min,
        "observed_min": observed_min,
        # 基线透明化：让调用方看到区间实际从哪一刻、哪一累计量起算。
        "baseline_at": (
            datetime.fromtimestamp(baseline.epoch, tz=timezone.utc).isoformat()
            if baseline is not None else None
        ),
        "baseline_volume": baseline.cum_volume if baseline is not None else None,
        "baseline_vwap": baseline.cum_vwap if baseline is not None else None,
        "baseline_filled": baseline.filled if baseline is not None else None,
        "interval_volume": interval.volume,
        "interval_vwap": interval.vwap,
        "vwap_dev": _notional_deviation(qty, row["side"], interval),
        "vwap_dev_bps": _price_deviation(qty, row["side"], interval),
        "vol_cap": cap,
        "cap_ratio": (
            participation["interval_participation"] / cap
            if participation["interval_participation"] is not None and cap else None
        ),
        # 交易所当日收市时刻（ISO UTC）；Remaining 按它倒计时，与策略窗口无关。
        "market_close_at": market_close_at,
        "planned_minutes": plan_min,
        "data_status": _data_status(interval, baseline, observed_min, cap_source, plan_min, limits),
    })
    row["flags"] = evaluate_route_flags(row, limits)
    row["severity"] = worst_severity(row["flags"])
    return row


# ---------------------------------------------------------------------------
# 规则判定
# ---------------------------------------------------------------------------

def _flag(code: str, severity: str, evidence: str) -> dict:
    return {"code": code, "severity": severity, "evidence": evidence}


def _ratio_flag(code: str, ratio: Optional[float], warn: float, critical: float,
                evidence: Callable[[], str]) -> Optional[dict]:
    """比率型规则：>= critical → critical；>= warn → warning；否则 None。

    ``evidence`` 为无参回调：只有命中阈值时才拼文案，避免对 None 字段做格式化。
    """
    if ratio is None:
        return None
    if ratio >= critical:
        return _flag(code, "critical", evidence())
    if ratio >= warn:
        return _flag(code, "warning", evidence())
    return None


def _lower_bound_flag(row: Mapping[str, Any], cap: Optional[float]) -> Optional[dict]:
    """日累计参与率下界已超 cap（区间参与率不可得时的确定性兜底）。"""
    lower = row.get("day_participation_lb")
    if cap is None or lower is None or lower <= cap:
        return None
    return _flag(
        "PARTICIPATION_OVER_CAP_LB", "critical",
        f"day participation lower bound {lower * 100:.2f}% > cap {cap * 100:.2f}%",
    )


def _participation_flags(row: Mapping[str, Any], thresholds: Mapping[str, float]) -> list[dict]:
    cap, ratio = row.get("vol_cap"), row.get("cap_ratio")
    participation = row.get("interval_participation")
    flags: list[dict] = []
    if cap is not None and ratio is not None:
        flag = _ratio_flag(
            "PARTICIPATION_OVER_CAP", ratio,
            thresholds["participation_warn_ratio"],
            thresholds["participation_critical_ratio"],
            lambda: (
                f"participation {row['interval_participation'] * 100:.2f}% vs cap "
                f"{cap * 100:.2f}% ({ratio:.2f}x)"
            ),
        )
        if flag:
            flags.append(flag)
    elif (
        cap is None
        and participation is not None
        and participation >= thresholds["cap_missing_review_ratio"]
    ):
        # 不猜 cap；只在参与率已进入 review 区间时提示「该比例未被评估」。
        review = thresholds["cap_missing_review_ratio"] * 100.0
        flags.append(_flag(
            "CAP_MISSING", "info",
            f"cap unavailable; interval participation {participation * 100:.2f}% "
            f"≥ review {review:.2f}% (not evaluated)",
        ))
    if not flags:
        lower_flag = _lower_bound_flag(row, cap)
        if lower_flag:
            flags.append(lower_flag)
    return flags


def _speed_flags(row: Mapping[str, Any], thresholds: Mapping[str, float]) -> list[dict]:
    flag = _ratio_flag(
        "FILL_SPEED_HIGH", row.get("speed_ratio"),
        thresholds["speed_warn_ratio"], thresholds["speed_critical_ratio"],
        lambda: (
            f"speed {row['speed_shares_per_min']:.0f} sh/min vs planned "
            f"{row['planned_speed_shares_per_min']:.0f} ({row['speed_ratio']:.2f}x)"
        ),
    )
    return [flag] if flag else []


def _schedule_flags(row: Mapping[str, Any], thresholds: Mapping[str, float]) -> list[dict]:
    ahead = row.get("ahead_pp")
    flag = _ratio_flag(
        "FILL_AHEAD_OF_SCHEDULE", ahead,
        thresholds["ahead_warn_pp"], thresholds["ahead_critical_pp"],
        lambda: f"ahead {ahead:.1f} pp of schedule",
    )
    return [flag] if flag else []


def _deviation_flags(row: Mapping[str, Any], thresholds: Mapping[str, float]) -> list[dict]:
    deviation = row.get("vwap_dev_bps")
    # 正=有利、负=不利；告警只看不利幅度（-Dev bps）。
    adverse = (-deviation) if deviation is not None else None
    flag = _ratio_flag(
        "VWAP_DEVIATION", adverse,
        thresholds["vwap_dev_warn_bps"], thresholds["vwap_dev_critical_bps"],
        lambda: f"adverse {adverse:.1f} bps vs interval VWAP {row['interval_vwap']:.4f}",
    )
    return [flag] if flag else []


def evaluate_route_flags(row: Mapping[str, Any], thresholds: Mapping[str, float]) -> list[dict]:
    """按阈值产出规则标记；warming_up / 无基线时整体不评估。"""
    if row["data_status"]["window"] != "ok":
        return []
    flags = [
        *_speed_flags(row, thresholds),
        *_schedule_flags(row, thresholds),
    ]
    # 参与率依赖区间量；VOLUME 字段 stale 时不评估，避免用旧分母告警。
    # volume=missing 时仍保留日累计下界兜底（不依赖区间量）。
    if row["data_status"].get("volume") != "stale":
        flags.extend(_participation_flags(row, thresholds))
    # since_first_sample / stale VWAP 时 Avg Px 与 Ivl VWAP 不同源，
    # 保留 Dev bps 数值但不产出 VWAP_DEVIATION 告警，避免误导交易动作。
    if row["data_status"].get("deviation") == "ok" and row["data_status"].get("vwap") == "ok":
        flags.extend(_deviation_flags(row, thresholds))
    return flags


def worst_severity(flags: list[dict]) -> str:
    """最严重等级；无标记 → healthy。"""
    return max(
        (flag["severity"] for flag in flags),
        key=lambda severity: _SEVERITY_RANK.get(severity, 0),
        default="healthy",
    )
