"""Route 级实时执行速度服务（232）——行情采样、基线回查与快照装配。

进程内状态（无持久化，重启清零）：

- ``_SAMPLES``：逐票 6 小时滚动「累计成交量 / 累计 VWAP」样本（≥4.5s 一个）；
- ``_BASELINES``：逐路由首次观测快照；路由起始前有样本时按起始时刻回查，
  否则退化为 ``since_first_sample`` 并在响应中披露。

只读取 ``BloombergEMSXService`` 的公开缓存（``intraday_quotes`` / ``mkt_vwap``）
与 ``get_cached_routes()``，不触发连接、不等待 INIT_PAINT。
"""

from __future__ import annotations

import logging
import threading
from collections import deque
from datetime import datetime, timezone
from typing import Any, Mapping, Optional
from zoneinfo import ZoneInfo

from data_access.common.exchange_tz import get_exchange_timezone

from services import route_speed_calc as calc

logger = logging.getLogger(__name__)

#: 样本保留窗口与最小采样间隔
SAMPLE_RETENTION_SECONDS = 6 * 3600
SAMPLE_MIN_GAP_SECONDS = 4.5
#: 行情快照超过该秒数未更新即视为 stale（不参与计算）
QUOTE_STALE_SECONDS = 120.0
#: 路由不再活跃超过该秒数即清理基线
BASELINE_IDLE_SECONDS = 30 * 60

_LOCK = threading.Lock()
_SAMPLES: dict[str, deque[calc.QuoteSample]] = {}
_BASELINES: dict[str, dict] = {}


def reset_state() -> None:
    """清空进程内样本与基线（测试与运维重置用）。"""
    with _LOCK:
        _SAMPLES.clear()
        _BASELINES.clear()


# ---------------------------------------------------------------------------
# 行情读取与采样
# ---------------------------------------------------------------------------

def _cache(obj: Any, *names: str) -> dict:
    """按名称顺序取第一个非空缓存（公开属性优先，兼容下划线别名）。"""
    for name in names:
        value = getattr(obj, name, None)
        if value:
            return value
    return {}


def _quote_age_seconds(updated_at: Any, now_local: datetime) -> Optional[float]:
    """``updated_at``（本地 ISO）距当前秒数；缺失/不可解析 → None（不判 stale）。"""
    if not updated_at:
        return None
    try:
        parsed = datetime.fromisoformat(str(updated_at))
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone().replace(tzinfo=None)
    return (now_local - parsed).total_seconds()


def _read_sample(bloomberg: Any, ticker: str, now_epoch: float,
                 now_local: datetime) -> tuple[Optional[calc.QuoteSample], str]:
    """读单票当前累计量/VWAP；返回 (样本, 状态 ok | no_quote | stale)。"""
    quotes = _cache(bloomberg, "intraday_quotes", "_intraday_quotes")
    quote = quotes.get(ticker)
    if not quote:
        return None, "no_quote"
    age = _quote_age_seconds(quote.get("updated_at"), now_local)
    if age is not None and age > QUOTE_STALE_SECONDS:
        return None, "stale"
    vwap = _cache(bloomberg, "mkt_vwap", "_mkt_vwap").get(ticker)
    sample = calc.QuoteSample(
        epoch=now_epoch,
        cum_volume=calc.to_number(quote.get("VOLUME")),
        cum_vwap=calc.to_number(vwap),
    )
    return sample, "ok"


def record_samples(bloomberg: Any, tickers: list[str], *, now_epoch: float,
                   now_local: datetime) -> dict[str, str]:
    """为给定 ticker 追加行情样本；返回每票当前状态（供装配时标 stale/no_quote）。"""
    statuses: dict[str, str] = {}
    with _LOCK:
        for ticker in tickers:
            sample, status = _read_sample(bloomberg, ticker, now_epoch, now_local)
            statuses[ticker] = status
            if sample is None:
                continue
            series = _SAMPLES.setdefault(ticker, deque())
            if series and now_epoch - series[-1].epoch < SAMPLE_MIN_GAP_SECONDS:
                continue
            series.append(sample)
            while series and now_epoch - series[0].epoch > SAMPLE_RETENTION_SECONDS:
                series.popleft()
    return statuses


# ---------------------------------------------------------------------------
# 基线
# ---------------------------------------------------------------------------

def _epoch_for_local(moment: Optional[datetime], exchange: str) -> Optional[float]:
    """交易所本地 naive 时刻 → epoch；时区未知 → None（不猜）。"""
    if moment is None:
        return None
    tz_name = get_exchange_timezone(exchange)
    if not tz_name:
        return None
    try:
        return moment.replace(tzinfo=ZoneInfo(tz_name)).timestamp()
    except Exception:  # noqa: BLE001 - 缺 tzdata 时退化为无起始基线
        logger.debug("route-speed: timezone unavailable for %r", exchange, exc_info=True)
        return None


def _exchange_now(route: Mapping[str, Any], now_utc: datetime) -> datetime:
    """UTC 时刻 → 交易所本地 naive（跨时区交易日判定用）。"""
    tz_name = get_exchange_timezone(route.get("exchange") or "")
    if not tz_name:
        return now_utc.astimezone().replace(tzinfo=None)
    try:
        return now_utc.astimezone(ZoneInfo(tz_name)).replace(tzinfo=None)
    except Exception:  # noqa: BLE001 - 缺 tzdata 时沿用服务器本地时间
        return now_utc.astimezone().replace(tzinfo=None)


def _sample_at_or_before(samples: list[calc.QuoteSample],
                         start_epoch: float) -> Optional[calc.QuoteSample]:
    """区间起始前最近一个样本（samples 按时间升序）。"""
    found = None
    for sample in samples:
        if sample.epoch > start_epoch:
            break
        found = sample
    return found


def _baseline_for(key: str, samples: list[calc.QuoteSample], start_epoch: Optional[float],
                  current: calc.QuoteSample, filled: float,
                  now_epoch: float) -> calc.Baseline:
    """取/建路由基线：起始前有样本 → since_route_start；否则 since_first_sample。"""
    with _LOCK:
        existing = _BASELINES.get(key)
        if existing is not None:
            existing["last_seen"] = now_epoch
            return existing["baseline"]
        anchor = _sample_at_or_before(samples, start_epoch) if start_epoch is not None else None
        if anchor is not None:
            baseline = calc.Baseline(
                epoch=anchor.epoch,
                cum_volume=anchor.cum_volume,
                cum_vwap=anchor.cum_vwap,
                filled=0.0,
                basis="since_route_start",
            )
        else:
            baseline = calc.Baseline(
                epoch=current.epoch,
                cum_volume=current.cum_volume,
                cum_vwap=current.cum_vwap,
                filled=filled,
                basis="since_first_sample",
            )
        _BASELINES[key] = {"baseline": baseline, "last_seen": now_epoch}
        return baseline


def _prune_state(now_epoch: float) -> None:
    """清理过期基线与非活跃 ticker 样本，避免长跑进程内存无界增长。"""
    with _LOCK:
        stale = [
            key for key, item in _BASELINES.items()
            if now_epoch - item["last_seen"] > BASELINE_IDLE_SECONDS
        ]
        for key in stale:
            _BASELINES.pop(key, None)
        expired = [
            ticker for ticker, series in _SAMPLES.items()
            if not series or now_epoch - series[-1].epoch > SAMPLE_RETENTION_SECONDS
        ]
        for ticker in expired:
            _SAMPLES.pop(ticker, None)


# ---------------------------------------------------------------------------
# 快照装配
# ---------------------------------------------------------------------------

def _is_active(route: Mapping[str, Any]) -> bool:
    """状态非终态即视为活跃。

    不再用 ``amount > filled`` 兜底：路由已全成但状态仍为 WORKING/PARTFILL 时
    （券商确认延迟），按剩余量过滤会让它在面板上提前消失。
    状态判定用 :func:`route_speed_calc.is_active_status` 的排除法，覆盖
    SENT / HOLD / CXLREQ 等写法，避免因状态差异漏路由。
    """
    return calc.is_active_status(route.get("status"))


def _select_routes(routes: list[dict], family: str, include_all: bool) -> list[dict]:
    selected = []
    for route in routes:
        if not _is_active(route):
            continue
        if not include_all:
            algo = calc.classify_algo(route.get("broker") or "", route.get("strategyType"))
            if algo != family:
                continue
        selected.append(route)
    return selected


def _route_key(route: Mapping[str, Any]) -> str:
    """路由稳定键：优先 ``id``，否则 ``sequence.routeId``。"""
    key = route.get("id")
    if key:
        return str(key)
    return f"{route.get('sequence')}.{route.get('routeId')}"


def _interval_for(route: Mapping[str, Any], statuses: dict[str, str],
                  now_epoch: float, now_utc: datetime,
                  ) -> tuple[calc.IntervalMarket, Optional[calc.Baseline],
                             Optional[float]]:
    """取该路由的区间市场/基线/观测分钟；不可得时显式标状态。"""
    ticker = route.get("ticker") or ""
    status = statuses.get(ticker, "no_quote")
    with _LOCK:
        series = _SAMPLES.get(ticker)
        samples = list(series) if series else []
    if status != "ok" or not samples:
        return calc.IntervalMarket(None, None, status if status != "ok" else "no_quote"), None, None

    current = samples[-1]
    start = calc.parse_route_start(route, _exchange_now(route, now_utc))
    filled = calc.to_number(route.get("filled")) or 0.0
    start_epoch = _epoch_for_local(start, route.get("exchange") or "")
    baseline = _baseline_for(_route_key(route), samples, start_epoch, current, filled, now_epoch)
    base_sample = calc.QuoteSample(baseline.epoch, baseline.cum_volume, baseline.cum_vwap)
    interval = calc.derive_interval_market(base_sample, current)
    observed_min = max(0.0, (now_epoch - baseline.epoch) / 60.0)
    return interval, baseline, observed_min


def _route_elapsed_min(route: Mapping[str, Any], now_utc: datetime,
                       now_epoch: float) -> Optional[float]:
    start = calc.parse_route_start(route, _exchange_now(route, now_utc))
    start_epoch = _epoch_for_local(start, route.get("exchange") or "")
    if start_epoch is None:
        return None
    return max(0.0, (now_epoch - start_epoch) / 60.0)


def _severity_rank(row: Mapping[str, Any]) -> int:
    return {"critical": 3, "warning": 2, "info": 1}.get(str(row.get("severity")), 0)


def _summary(rows: list[dict], active_count: int) -> dict:
    return {
        "routes": active_count,
        "evaluated": len(rows),
        "flagged": sum(1 for row in rows if _severity_rank(row) >= 2),
        "critical": sum(1 for row in rows if row.get("severity") == "critical"),
        "warning": sum(1 for row in rows if row.get("severity") == "warning"),
        "unavailable": sum(
            1 for row in rows
            if row["data_status"]["window"] != "ok" or row["data_status"]["quote"] != "ok"
        ),
    }


def _coerce_utc(now: Optional[datetime]) -> datetime:
    """缺省取当前 UTC；naive 输入按服务器本地时间解释。"""
    if now is None:
        return datetime.now(timezone.utc)
    return now if now.tzinfo is not None else now.astimezone()


def _positive(value: Any) -> Optional[float]:
    number = calc.to_number(value)
    return number if number is not None and number > 0 else None


def _with_persisted_strategy(
    route: Mapping[str, Any], stored: Optional[Mapping[str, Any]],
) -> Mapping[str, Any]:
    """券商实时字段缺失时，用下单时持久化的策略参数兜底。

    - 实时 PartRate1/2 任一有效 → 不覆盖（实时优先）；
    - 实时策略窗口为空 → 用持久化窗口；
    兜底值放在 ``_persisted_*`` 键上，计算层据此标注来源，不伪装成实时字段。
    """
    if not stored:
        return route
    enriched = dict(route)
    if _positive(enriched.get("strategyPartRate1")) is None and _positive(
        enriched.get("strategyPartRate2")
    ) is None:
        if _positive(stored.get("part_rate1")) is not None:
            enriched["_persisted_part_rate1"] = stored.get("part_rate1")
        if _positive(stored.get("part_rate2")) is not None:
            enriched["_persisted_part_rate2"] = stored.get("part_rate2")
    if not str(enriched.get("strategyStartTime") or "").strip() and stored.get("start_time"):
        enriched["_persisted_start_time"] = stored.get("start_time")
    if not str(enriched.get("strategyEndTime") or "").strip() and stored.get("end_time"):
        enriched["_persisted_end_time"] = stored.get("end_time")
    return enriched


def _persisted_for_route(
    route: Mapping[str, Any],
    persisted_params: Optional[Mapping[str, Mapping[str, Any]]],
) -> Optional[Mapping[str, Any]]:
    if not persisted_params:
        return None
    sequence, route_id = route.get("sequence"), route.get("routeId")
    if sequence is None or route_id is None:
        return None
    return persisted_params.get(f"{sequence}.{route_id}")


def _row_for_route(route: Mapping[str, Any], statuses: dict[str, str],
                   now_epoch: float, now_utc: datetime,
                   quotes: dict,
                   persisted_params: Optional[Mapping[str, Mapping[str, Any]]] = None) -> dict:
    """单条路由的完整指标行。"""
    route = _with_persisted_strategy(route, _persisted_for_route(route, persisted_params))
    interval, baseline, observed_min = _interval_for(route, statuses, now_epoch, now_utc)
    ticker = route.get("ticker") or ""
    quote = quotes.get(ticker) or {}
    return calc.build_route_speed_row(
        route,
        interval=interval,
        baseline=baseline,
        route_elapsed_min=_route_elapsed_min(route, now_utc, now_epoch),
        observed_min=observed_min,
        cum_volume=calc.to_number(quote.get("VOLUME")),
    )


def _snapshot_payload(rows: list[dict], active_count: int, family: str,
                      include_all: bool, now_utc: datetime) -> dict:
    return {
        "as_of": now_utc.isoformat(timespec="seconds"),
        "family": family,
        "include_all": include_all,
        "thresholds": {
            "version": calc.ROUTE_SPEED_THRESHOLDS_VERSION,
            **dict(calc.ROUTE_SPEED_THRESHOLDS),
        },
        "summary": _summary(rows, active_count),
        "routes": rows,
    }


def compute_snapshot(bloomberg: Any, *, family: str = "vwap", include_all: bool = False,
                     now: Optional[datetime] = None,
                     now_epoch: Optional[float] = None,
                     persisted_params: Optional[Mapping[str, Mapping[str, Any]]] = None) -> dict:
    """装配当前所有活跃路由的实时速度快照（只读，无副作用）。

    ``now`` 为带时区的 UTC 时刻（缺省取当前）；行情 ``updated_at`` 是服务器本地
    naive 时间，路由起始时刻是交易所本地 naive 时间，两者分别换算，不混用。
    """
    now_utc = _coerce_utc(now)
    current_epoch = now_epoch if now_epoch is not None else now_utc.timestamp()
    server_now = now_utc.astimezone().replace(tzinfo=None)

    routes = list(bloomberg.get_cached_routes() or [])
    active = _select_routes(routes, family, include_all)
    tickers = sorted({str(route.get("ticker")) for route in active if route.get("ticker")})
    statuses = record_samples(
        bloomberg, tickers, now_epoch=current_epoch, now_local=server_now,
    )

    quotes = _cache(bloomberg, "intraday_quotes", "_intraday_quotes")
    rows = [
        _row_for_route(route, statuses, current_epoch, now_utc, quotes, persisted_params)
        for route in active
    ]
    rows.sort(key=lambda row: (-_severity_rank(row), -(row.get("cap_ratio") or 0.0)))
    _prune_state(current_epoch)
    return _snapshot_payload(rows, len(active), family, include_all, now_utc)
