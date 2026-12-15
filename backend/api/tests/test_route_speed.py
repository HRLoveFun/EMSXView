"""Route 级实时执行速度计算测试（232）。

覆盖：区间量/VWAP 差分、参与率 vs vol cap、日累计下界兜底、
速度/进度阈值、价格偏离方向、warming_up 抑制、路由起始时刻解析。
"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from services import route_speed_calc as calc  # noqa: E402


def _route(**overrides) -> dict:
    base = {
        "id": "100.1",
        "sequence": 100,
        "routeId": 1,
        "ticker": "AAPL US Equity",
        "side": "BUY",
        "broker": "EQ-JPM",
        "strategyType": "VWAP",
        "status": "PARTIAL",
        "amount": 10_000,
        "filled": 2_000,
        "dayFill": 2_000,
        "avgPrice": 100.10,
        "lastShares": 100,
        "strategyPartRate1": 5.0,
        "strategyStartTime": "10:00",
        "strategyEndTime": "12:00",
        "routeCreateTime": "100000",
        "routeCreateDate": "20261209",
        "exchange": "US",
        "currency": "USD",
    }
    base.update(overrides)
    return base


def _baseline(**overrides) -> calc.Baseline:
    base = dict(
        epoch=1_000.0,
        cum_volume=1_000_000.0,
        cum_vwap=100.0,
        filled=0.0,
        basis="since_route_start",
    )
    base.update(overrides)
    return calc.Baseline(**base)


def _interval(**overrides) -> calc.IntervalMarket:
    base = dict(volume=50_000.0, vwap=100.05, status="ok")
    base.update(overrides)
    return calc.IntervalMarket(**base)


def _row(route=None, **kwargs) -> dict:
    params = dict(
        interval=_interval(),
        baseline=_baseline(),
        route_elapsed_min=30.0,
        observed_min=30.0,
        cum_volume=1_050_000.0,
    )
    params.update(kwargs)
    return calc.build_route_speed_row(route or _route(), **params)


def _codes(row: dict) -> list[str]:
    return [flag["code"] for flag in row["flags"]]


# ---------------------------------------------------------------------------
# 区间量 / VWAP 差分
# ---------------------------------------------------------------------------

def test_interval_vwap_differencing():
    market = calc.derive_interval_market(
        calc.QuoteSample(epoch=1.0, cum_volume=1_000.0, cum_vwap=10.0),
        calc.QuoteSample(epoch=2.0, cum_volume=3_000.0, cum_vwap=11.0),
    )
    assert market.status == "ok"
    assert market.volume == pytest.approx(2_000.0)
    # (11*3000 - 10*1000) / 2000 = 11.5
    assert market.vwap == pytest.approx(11.5)


def test_interval_zero_volume_is_unavailable():
    market = calc.derive_interval_market(
        calc.QuoteSample(epoch=1.0, cum_volume=1_000.0, cum_vwap=10.0),
        calc.QuoteSample(epoch=2.0, cum_volume=1_000.0, cum_vwap=11.0),
    )
    assert market.status == "no_volume"
    assert market.volume is None
    assert market.vwap is None


def test_interval_missing_vwap_keeps_volume():
    market = calc.derive_interval_market(
        calc.QuoteSample(epoch=1.0, cum_volume=1_000.0, cum_vwap=None),
        calc.QuoteSample(epoch=2.0, cum_volume=3_000.0, cum_vwap=None),
    )
    assert market.status == "no_vwap"
    assert market.volume == pytest.approx(2_000.0)
    assert market.vwap is None


# ---------------------------------------------------------------------------
# 参与率 vs vol cap
# ---------------------------------------------------------------------------

def test_participation_below_cap_is_healthy():
    row = _row()
    assert row["interval_participation"] == pytest.approx(0.04)
    assert row["cap_ratio"] == pytest.approx(0.8)
    assert row["severity"] == "healthy"
    assert row["flags"] == []


def test_participation_over_cap_warning():
    row = _row(_route(filled=2_700))
    assert row["cap_ratio"] == pytest.approx(1.08)
    assert "PARTICIPATION_OVER_CAP" in _codes(row)
    assert row["severity"] == "warning"


def test_participation_over_cap_critical():
    row = _row(_route(filled=3_500))
    assert row["cap_ratio"] == pytest.approx(1.4)
    assert row["severity"] == "critical"


def test_missing_cap_skips_participation_flag():
    row = _row(_route(strategyPartRate1=None, strategyPartRate2=None))
    assert row["vol_cap"] is None
    assert "PARTICIPATION_OVER_CAP" not in _codes(row)
    assert row["data_status"]["cap"] == "missing"


def test_cap_falls_back_to_part_rate2():
    row = _row(_route(strategyPartRate1=None, strategyPartRate2=4.0))
    assert row["vol_cap"] == pytest.approx(0.04)
    assert row["data_status"]["cap"] == "route_part_rate2"


# ---------------------------------------------------------------------------
# 日累计下界兜底
# ---------------------------------------------------------------------------

def test_day_lower_bound_flags_when_interval_unavailable():
    row = _row(
        _route(dayFill=200_000),
        interval=_interval(volume=None, vwap=None, status="no_volume"),
        cum_volume=1_000_000.0,
    )
    assert row["day_participation_lb"] == pytest.approx(0.2)
    assert "PARTICIPATION_OVER_CAP_LB" in _codes(row)
    assert row["severity"] == "critical"


def test_day_lower_bound_below_cap_not_flagged():
    row = _row(
        _route(dayFill=20_000),
        interval=_interval(volume=None, vwap=None, status="no_volume"),
        cum_volume=1_000_000.0,
    )
    assert row["day_participation_lb"] == pytest.approx(0.02)
    assert "PARTICIPATION_OVER_CAP_LB" not in _codes(row)


def test_day_lower_bound_does_not_duplicate_interval_flag():
    row = _row(_route(filled=3_500, dayFill=350_000))
    assert "PARTICIPATION_OVER_CAP" in _codes(row)
    assert "PARTICIPATION_OVER_CAP_LB" not in _codes(row)


# ---------------------------------------------------------------------------
# 速度 / 进度
# ---------------------------------------------------------------------------

def test_speed_high_warning_and_critical():
    warning = _row(_route(filled=2_083), observed_min=10.0)
    assert warning["speed_ratio"] == pytest.approx(2.5, rel=1e-3)
    assert "FILL_SPEED_HIGH" in _codes(warning)
    assert warning["severity"] == "warning"

    critical = _row(_route(filled=2_917), observed_min=10.0)
    assert critical["speed_ratio"] == pytest.approx(3.5, rel=1e-3)
    assert critical["severity"] == "critical"


def test_missing_schedule_skips_speed_and_ahead_flags():
    row = _row(_route(strategyEndTime=""), observed_min=10.0)
    assert row["planned_speed_shares_per_min"] is None
    assert row["speed_ratio"] is None
    assert row["ahead_pp"] is None
    assert "FILL_SPEED_HIGH" not in _codes(row)
    assert "FILL_AHEAD_OF_SCHEDULE" not in _codes(row)


def test_ahead_of_schedule_warning_and_critical():
    warning = _row(_route(filled=5_000), route_elapsed_min=30.0)
    assert warning["ahead_pp"] == pytest.approx(25.0)
    assert "FILL_AHEAD_OF_SCHEDULE" in _codes(warning)

    critical = _row(_route(filled=6_000), route_elapsed_min=30.0)
    assert critical["ahead_pp"] == pytest.approx(35.0)
    assert critical["severity"] == "critical"


def test_behind_schedule_is_not_flagged():
    row = _row(_route(filled=1_000), route_elapsed_min=30.0)
    assert row["ahead_pp"] == pytest.approx(-15.0)
    assert "FILL_AHEAD_OF_SCHEDULE" not in _codes(row)


# ---------------------------------------------------------------------------
# 价格偏离方向
# ---------------------------------------------------------------------------

def test_buy_adverse_deviation_flagged():
    row = _row(_route(avgPrice=100.11), interval=_interval(vwap=100.0))
    assert row["vwap_dev"] == pytest.approx(-0.11 * 2_000, abs=1e-6)
    assert row["vwap_dev_bps"] == pytest.approx(-11.0, abs=1e-6)
    assert "VWAP_DEVIATION" in _codes(row)
    assert row["severity"] == "warning"


def test_buy_favorable_deviation_not_flagged():
    row = _row(_route(avgPrice=99.89), interval=_interval(vwap=100.0))
    assert row["vwap_dev"] == pytest.approx(0.11 * 2_000, abs=1e-6)
    assert row["vwap_dev_bps"] == pytest.approx(11.0, abs=1e-6)
    assert "VWAP_DEVIATION" not in _codes(row)


def test_sell_direction_inverts_deviation():
    adverse = _row(_route(side="SELL", avgPrice=99.89), interval=_interval(vwap=100.0))
    assert adverse["vwap_dev"] == pytest.approx(-0.11 * 2_000, abs=1e-6)
    assert adverse["vwap_dev_bps"] == pytest.approx(-11.0, abs=1e-6)
    assert "VWAP_DEVIATION" in _codes(adverse)

    favorable = _row(_route(side="SELL", avgPrice=100.11), interval=_interval(vwap=100.0))
    assert favorable["vwap_dev"] == pytest.approx(0.11 * 2_000, abs=1e-6)
    assert favorable["vwap_dev_bps"] == pytest.approx(11.0, abs=1e-6)
    assert "VWAP_DEVIATION" not in _codes(favorable)


def test_missing_interval_vwap_skips_deviation_flag():
    row = _row(interval=_interval(vwap=None, status="no_vwap"))
    assert row["vwap_dev"] is None
    assert row["vwap_dev_bps"] is None
    assert "VWAP_DEVIATION" not in _codes(row)
    assert row["data_status"]["vwap"] == "missing"


def test_vwap_deviation_critical():
    row = _row(_route(avgPrice=100.26), interval=_interval(vwap=100.0))
    assert row["vwap_dev_bps"] == pytest.approx(-26.0, abs=1e-6)
    assert row["severity"] == "critical"


# ---------------------------------------------------------------------------
# warming_up 与数据状态
# ---------------------------------------------------------------------------

def test_warming_up_suppresses_flags():
    row = _row(_route(filled=3_500), observed_min=0.5, route_elapsed_min=0.5)
    assert row["data_status"]["window"] == "warming_up"
    assert row["flags"] == []
    assert row["severity"] == "healthy"


def test_no_baseline_marks_participation_unavailable():
    row = _row(baseline=None, observed_min=None)
    assert row["interval_participation"] is None
    assert row["speed_shares_per_min"] is None
    assert row["data_status"]["baseline"] == "none"


def test_since_first_sample_basis_is_exposed():
    row = _row(baseline=_baseline(basis="since_first_sample"))
    assert row["data_status"]["baseline"] == "since_first_sample"


# ---------------------------------------------------------------------------
# 路由起始时刻 / 计划时长
# ---------------------------------------------------------------------------

UTC = timezone.utc


def test_route_create_time_is_seconds_since_midnight_hkt():
    """实盘：60617 = 16:50:17 HKT，不是 HHMMSS 06:06:17。"""
    route = _route(
        exchange="PW",
        routeCreateDate="20261211",
        routeCreateTime="60617",
        strategyStartTime="",
    )
    now = datetime(2026, 12, 11, 13, 5, tzinfo=UTC)  # 21:05 HKT
    start = calc.parse_route_start(route, now, server_tz=ZoneInfo("Asia/Hong_Kong"))
    assert start == datetime(2026, 12, 11, 16, 50, 17)
    epoch = calc.parse_route_start_epoch(route, now, server_tz=ZoneInfo("Asia/Hong_Kong"))
    assert epoch == datetime(2026, 12, 11, 16, 50, 17, tzinfo=ZoneInfo("Asia/Hong_Kong")).timestamp()


def test_parse_route_start_prefers_later_strategy_start():
    # route 创建 10:00（服务器本地 UTC）；策略 10:15 US/Eastern = 15:15 UTC。
    start = calc.parse_route_start(
        _route(strategyStartTime="10:15", routeCreateTime="100000"),
        datetime(2026, 12, 9, 16, 0, tzinfo=UTC),
        server_tz=UTC,
    )
    assert start == datetime(2026, 12, 9, 15, 15)


def test_parse_route_start_uses_create_time_when_strategy_start_is_earlier():
    # 服务器本地=纽约：route 创建 10:05 EST 晚于策略 09:00 EST。
    start = calc.parse_route_start(
        _route(strategyStartTime="09:00", routeCreateTime="100500"),
        datetime(2026, 12, 9, 16, 0, tzinfo=UTC),
        server_tz=ZoneInfo("America/New_York"),
    )
    assert start == datetime(2026, 12, 9, 10, 5)


def test_parse_route_start_cross_day_returns_none():
    start = calc.parse_route_start(
        _route(routeCreateDate="20261208"),
        datetime(2026, 12, 9, 16, 0, tzinfo=UTC),
        server_tz=UTC,
    )
    assert start is None


def test_parse_route_start_accepts_compact_hhmm():
    start = calc.parse_route_start(
        _route(routeCreateTime="0930", strategyStartTime=""),
        datetime(2026, 12, 9, 16, 0, tzinfo=UTC),
        server_tz=UTC,
    )
    assert start == datetime(2026, 12, 9, 9, 30)


def test_parse_route_start_six_digit_legacy_hhmmss():
    # 兼容旧测试/旧字段：≥86400 的 6 位按 HHMMSS。
    start = calc.parse_route_start(
        _route(routeCreateTime="100000", strategyStartTime=""),
        datetime(2026, 12, 9, 16, 0, tzinfo=UTC),
        server_tz=UTC,
    )
    assert start == datetime(2026, 12, 9, 10, 0)


def test_planned_minutes():
    assert calc.planned_minutes(_route()) == pytest.approx(120.0)
    assert calc.planned_minutes(_route(strategyEndTime="09:00")) is None
    assert calc.planned_minutes(_route(strategyEndTime="")) is None


# ---------------------------------------------------------------------------
# 服务：采样 / 基线 / 快照
# ---------------------------------------------------------------------------

from datetime import timezone  # noqa: E402

from services import route_speed_service as svc  # noqa: E402


@pytest.fixture(autouse=True)
def _disable_bar_backfill(monkeypatch):
    """既有服务测试不读本机盘中库，避免环境相关的基线升级。"""
    monkeypatch.setattr(
        svc.route_speed_bars, "build_bar_baseline", lambda **_kwargs: None,
    )


_UTC = timezone.utc


def _utc(hour: int, minute: int = 0) -> datetime:
    """2026-12-09 UTC 时刻；15:00Z = 10:00 America/New_York（EST）。"""
    return datetime(2026, 12, 9, hour, minute, tzinfo=_UTC)


def _updated(now_utc: datetime) -> str:
    """行情 updated_at 是服务器本地 naive 时间。"""
    return now_utc.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")


class FakeBloomberg:
    """只读门面替身：路由快照 + 行情缓存。"""

    def __init__(self, routes, quotes=None, vwap=None, vwap_ts=None):
        self._routes = routes
        self.intraday_quotes = quotes or {}
        self.mkt_vwap = vwap or {}
        self.mkt_vwap_ts = vwap_ts or {}

    def get_cached_routes(self):
        return list(self._routes)


def _quote(volume, updated_at, volume_updated_at=None):
    quote = {"VOLUME": volume, "updated_at": updated_at}
    if volume_updated_at is not None:
        quote["volume_updated_at"] = volume_updated_at
    return quote


def test_compute_snapshot_builds_interval_participation():
    svc.reset_state()
    at_10 = _utc(15, 0)
    fake = FakeBloomberg(
        [_route(filled=0, dayFill=0)],
        {"AAPL US Equity": _quote(1_000_000, _updated(at_10))},
        {"AAPL US Equity": 100.0},
    )
    svc.compute_snapshot(fake, now=at_10, now_epoch=at_10.timestamp(), server_tz=UTC)

    at_10_30 = _utc(15, 30)
    fake._routes = [_route(filled=2_000, dayFill=2_000)]
    fake.intraday_quotes["AAPL US Equity"] = _quote(1_050_000, _updated(at_10_30))
    # 累计 VWAP 使增量 50,000 股的区间 VWAP 恰为 100.05：
    # (cum_vwap*1,050,000 - 100*1,000,000) / 50,000 = 100.05
    fake.mkt_vwap["AAPL US Equity"] = 105_002_500 / 1_050_000
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)

    row = snapshot["routes"][0]
    assert row["interval_participation"] == pytest.approx(0.04)
    assert row["interval_vwap"] == pytest.approx(100.05)
    assert row["data_status"]["baseline"] == "since_route_start"
    assert row["data_status"]["window"] == "ok"
    assert row["baseline_at"] == at_10.isoformat()
    assert row["baseline_volume"] == 1_000_000
    assert row["baseline_filled"] == 0
    assert row["market_close_at"] == "2026-12-09T21:00:00+00:00"
    assert row["severity"] == "healthy"
    assert snapshot["summary"]["evaluated"] == 1


def test_compute_snapshot_marks_stale_quote():
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    stale_at = _utc(15, 0)
    fake = FakeBloomberg(
        [_route()],
        {"AAPL US Equity": _quote(1_050_000, _updated(stale_at))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)

    row = snapshot["routes"][0]
    assert row["data_status"]["quote"] == "stale"
    assert row["interval_participation"] is None
    assert row["day_participation_lb"] == pytest.approx(2_000 / 1_050_000)


def test_compute_snapshot_includes_non_vwap_filled_by_default():
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [_route(strategyType="TWAP")],
        {"AAPL US Equity": _quote(1_000_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)
    assert len(snapshot["routes"]) == 1
    assert snapshot["routes"][0]["algo_family"] == "twap"
    assert snapshot["family"] == "all"
    assert snapshot["summary"]["routes"] == 1


def test_compute_snapshot_excludes_zero_fill_by_default():
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [_route(filled=0, dayFill=0)],
        {"AAPL US Equity": _quote(1_000_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)
    assert snapshot["routes"] == []
    assert snapshot["summary"]["routes"] == 0


def test_compute_snapshot_include_all_keeps_other_families_and_unfilled():
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [
            _route(id="1.1", strategyType="TWAP"),
            _route(id="2.1", filled=0, dayFill=0),
        ],
        {"AAPL US Equity": _quote(1_000_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(
        fake, include_all=True, now=at_10_30, now_epoch=at_10_30.timestamp(),
        server_tz=UTC,
    )
    assert len(snapshot["routes"]) == 2
    assert {row["route_key"] for row in snapshot["routes"]} == {"1.1", "2.1"}
    assert snapshot["routes"][0]["market_close_at"] is not None


def test_compute_snapshot_first_observation_is_warming_up():
    svc.reset_state()
    at_10 = _utc(15, 0)
    fake = FakeBloomberg(
        [_route(filled=100, dayFill=100)],
        {"AAPL US Equity": _quote(1_000_000, _updated(at_10))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10, now_epoch=at_10.timestamp(), server_tz=UTC)
    row = snapshot["routes"][0]
    assert row["data_status"]["window"] == "warming_up"
    assert row["flags"] == []


def test_compute_snapshot_includes_raw_partfill_status():
    """实盘 status 是 EMSX 原始串 PARTFILL（不是归一化的 PARTIAL）。"""
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [_route(status="PARTFILL")],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)
    assert len(snapshot["routes"]) == 1
    assert snapshot["routes"][0]["status"] == "PARTFILL"


@pytest.mark.parametrize(
    "status",
    ["WORKING", "PARTFILL", "QUEUED", "SENT", "A-SENT", "OA-SENT",
     "HOLD", "CXLREQ", "CXLREJ", "CXLREP", "CXLRPRQ", "CXLRPRJ",
     "REPPEN", "OMS-PEND", "SOME-NEW-BROKER-STATUS"],
)
def test_active_statuses_are_not_missed(status):
    """活跃写法（含券商新增/缩写）不能被白名单漏掉。"""
    assert calc.is_active_status(status)


@pytest.mark.parametrize(
    "status",
    ["ALLOCATED", "CANCEL", "CANCELLED", "FILLED", "REJECTED", "DONE",
     "EXPIRED", "BUST", "CORRECTED", "COMPLETED", "ROUTE-ERR", ""],
)
def test_terminal_or_empty_statuses_are_excluded(status):
    assert not calc.is_active_status(status)


def test_compute_snapshot_includes_sent_route():
    """SENT 是常见活跃状态，之前不在白名单会被漏掉。"""
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [_route(status="SENT")],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)
    assert len(snapshot["routes"]) == 1
    assert snapshot["routes"][0]["status"] == "SENT"


def test_compute_snapshot_excludes_terminal_statuses():
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [
            _route(id="1.1", status="CANCEL", filled=0, dayFill=0),
            _route(id="2.1", status="ALLOCATED", filled=0, dayFill=0),
        ],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)
    assert snapshot["routes"] == []
    assert snapshot["summary"]["routes"] == 0


def test_compute_snapshot_keeps_fully_filled_working_route():
    """券商确认延迟：已全成但状态仍 WORKING 的路由不得从面板提前消失。"""
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [_route(status="WORKING", filled=10_000, dayFill=10_000)],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC)
    assert len(snapshot["routes"]) == 1
    assert snapshot["routes"][0]["fill_pct"] == pytest.approx(100.0)


def test_persisted_cap_and_window_fill_missing_live_fields():
    """券商未推送 PartRate/窗口时，用下单快照兜底并标注来源。"""
    route = _route(
        strategyPartRate1=None,
        strategyPartRate2=None,
        strategyStartTime="",
        strategyEndTime="",
        _persisted_part_rate1=10.0,
        _persisted_start_time="10:00",
        _persisted_end_time="12:00",
    )
    row = _row(route=route)
    assert row["vol_cap"] == pytest.approx(0.10)
    assert row["data_status"]["cap"] == "persisted_part_rate1"
    assert row["planned_minutes"] == pytest.approx(120.0)
    assert row["data_status"]["schedule"] == "ok"


def test_deviation_not_flagged_when_baseline_is_first_sample():
    """since_first_sample 时 Avg Px 与 Ivl VWAP 窗口不对齐，只展示不告警。"""
    row = _row(
        route=_route(avgPrice=100.11),
        interval=_interval(vwap=100.0),
        baseline=_baseline(basis="since_first_sample"),
    )
    assert row["vwap_dev_bps"] == pytest.approx(-11.0)  # BUY 买高 100.11 vs 100.00（负=不利）
    assert row["data_status"]["deviation"] == "partial"
    assert all(flag["code"] != "VWAP_DEVIATION" for flag in row["flags"])


def test_deviation_flagged_when_baseline_is_route_start():
    row = _row(
        route=_route(avgPrice=100.11),
        interval=_interval(vwap=100.0),
        baseline=_baseline(basis="since_route_start"),
    )
    assert row["data_status"]["deviation"] == "ok"
    assert any(flag["code"] == "VWAP_DEVIATION" for flag in row["flags"])


def test_live_cap_wins_over_persisted():
    route = _route(strategyPartRate1=5.0, _persisted_part_rate1=10.0)
    row = _row(route=route)
    assert row["vol_cap"] == pytest.approx(0.05)
    assert row["data_status"]["cap"] == "route_part_rate1"


def test_compute_snapshot_uses_persisted_strategy_params():
    svc.reset_state()
    at_10_30 = _utc(15, 30)
    fake = FakeBloomberg(
        [_route(
            strategyPartRate1=None, strategyPartRate2=None,
            strategyStartTime="", strategyEndTime="",
        )],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
    )
    snapshot = svc.compute_snapshot(
        fake,
        now=at_10_30,
        now_epoch=at_10_30.timestamp(),
        server_tz=UTC,
        persisted_params={
            "100.1": {
                "part_rate1": 10.0,
                "part_rate2": None,
                "start_time": "10:00",
                "end_time": "12:00",
            }
        },
    )
    row = snapshot["routes"][0]
    assert row["vol_cap"] == pytest.approx(0.10)
    assert row["data_status"]["cap"] == "persisted_part_rate1"
    assert row["planned_minutes"] == pytest.approx(120.0)
    assert row["data_status"]["schedule"] == "ok"


def test_restored_baseline_used_after_restart_semantics():
    """重启后恢复运营库基线：不必重新从首次采样起算。"""
    svc.reset_state()
    at_10 = _utc(15, 0)
    at_10_30 = _utc(15, 30)
    restored = svc.restore_baselines(
        [{
            "route_key": "100.1",
            "epoch": at_10.timestamp(),
            "cum_volume": 1_000_000.0,
            "cum_vwap": 100.0,
            "filled": 0.0,
            "basis": "since_first_sample",
        }],
        now_epoch=at_10.timestamp(),
    )
    assert restored == 1
    fake = FakeBloomberg(
        [_route(filled=2_000, dayFill=2_000)],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30))},
        {"AAPL US Equity": 105_002_500 / 1_050_000},
    )
    snapshot = svc.compute_snapshot(
        fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC,
    )
    row = snapshot["routes"][0]
    assert row["data_status"]["baseline"] == "since_first_sample"
    assert row["baseline_at"] == at_10.isoformat()
    assert row["baseline_volume"] == 1_000_000
    assert row["interval_volume"] == 50_000
    assert row["interval_vwap"] == pytest.approx(100.05)

    exported = svc.export_baselines(now_epoch=at_10_30.timestamp(), min_interval=0)
    assert exported is not None
    assert any(item["route_key"] == "100.1" for item in exported)


def test_stale_volume_marks_field_but_keeps_numbers():
    """VOLUME 字段 stale：保留最后一次累计量，但标 stale 且不评估参与率告警。"""
    svc.reset_state()
    at_10 = _utc(15, 0)
    at_10_30 = _utc(15, 30)
    svc.restore_baselines(
        [{"route_key": "100.1", "epoch": at_10.timestamp(), "cum_volume": 1_000_000.0,
          "cum_vwap": 100.0, "filled": 0.0, "basis": "since_first_sample"}],
        now_epoch=at_10.timestamp(),
    )
    fake = FakeBloomberg(
        [_route(strategyPartRate1=None, strategyPartRate2=None)],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30), _updated(at_10))},
        {"AAPL US Equity": 100.0},
        {"AAPL US Equity": _updated(at_10_30)},
    )
    snapshot = svc.compute_snapshot(
        fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC,
    )
    row = snapshot["routes"][0]
    assert row["data_status"]["volume"] == "stale"
    # 区间 VWAP 依赖 stale VOLUME，同样标 stale；数值仍保留可展示。
    assert row["data_status"]["vwap"] == "stale"
    assert row["data_status"]["quote"] == "ok"
    assert row["interval_volume"] == 50_000
    assert row["interval_participation"] == pytest.approx(0.04)
    assert all(flag["code"] != "CAP_MISSING" for flag in row["flags"])


def test_stale_vwap_marks_field_and_drops_vwap_value():
    svc.reset_state()
    at_10 = _utc(15, 0)
    at_10_30 = _utc(15, 30)
    svc.restore_baselines(
        [{"route_key": "100.1", "epoch": at_10.timestamp(), "cum_volume": 1_000_000.0,
          "cum_vwap": 100.0, "filled": 0.0, "basis": "since_first_sample"}],
        now_epoch=at_10.timestamp(),
    )
    fake = FakeBloomberg(
        [_route()],
        {"AAPL US Equity": _quote(1_050_000, _updated(at_10_30), _updated(at_10_30))},
        {"AAPL US Equity": 100.0},
        {"AAPL US Equity": _updated(at_10)},
    )
    snapshot = svc.compute_snapshot(
        fake, now=at_10_30, now_epoch=at_10_30.timestamp(), server_tz=UTC,
    )
    row = snapshot["routes"][0]
    assert row["data_status"]["volume"] == "ok"
    assert row["data_status"]["vwap"] == "stale"
    assert row["interval_volume"] == 50_000
    assert row["interval_vwap"] is None
    assert row["vwap_dev_bps"] is None
    assert all(flag["code"] != "VWAP_DEVIATION" for flag in row["flags"])


def test_cap_missing_info_flag_when_participation_high():
    row = _row(
        route=_route(strategyPartRate1=None, strategyPartRate2=None),
        interval=_interval(volume=10_000),
    )
    assert row["vol_cap"] is None
    flag = next(flag for flag in row["flags"] if flag["code"] == "CAP_MISSING")
    assert flag["severity"] == "info"
    assert row["severity"] == "info"


def test_cap_missing_quiet_when_participation_low():
    row = _row(
        route=_route(strategyPartRate1=None, strategyPartRate2=None),
        interval=_interval(volume=100_000),
    )
    assert all(flag["code"] != "CAP_MISSING" for flag in row["flags"])


# ---------------------------------------------------------------------------
# 路由端点
# ---------------------------------------------------------------------------

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from deps import get_bloomberg_service, verify_token  # noqa: E402
from routers import route_speed as router_module  # noqa: E402


def _client(fake) -> TestClient:
    app = FastAPI()
    app.include_router(router_module.router)
    app.dependency_overrides[verify_token] = lambda: {"sub": "test"}
    app.dependency_overrides[get_bloomberg_service] = lambda: fake
    return TestClient(app)


def test_endpoint_returns_snapshot(monkeypatch):
    payload = {"as_of": "2026-12-09T10:30:00", "family": "all", "include_all": False,
               "thresholds": {}, "summary": {"evaluated": 1, "flagged": 0}, "routes": []}
    captured = {}

    def fake_compute(*_args, **kwargs):
        captured.update(kwargs)
        return payload

    monkeypatch.setattr(router_module.svc, "compute_snapshot", fake_compute)
    response = _client(object()).get("/api/execution/route-speed")
    assert response.status_code == 200
    assert response.json()["data"]["family"] == "all"
    assert captured.get("family") is None
    assert captured.get("include_all") is False


def test_endpoint_rejects_unknown_family():
    response = _client(object()).get("/api/execution/route-speed", params={"family": "nope"})
    assert response.status_code == 400


def test_market_close_at_regular_half_day_and_unknown():
    assert calc.market_close_at(
        _route(exchange="US"), _utc(15, 30),
    ) == "2026-12-09T21:00:00+00:00"
    # 2026-11-27 为美股感恩节后半日市，13:00 EST = 18:00 UTC
    half_day = datetime(2026, 11, 27, 15, 0, tzinfo=_UTC)
    assert calc.market_close_at(
        _route(exchange="US"), half_day,
    ) == "2026-11-27T18:00:00+00:00"
    assert calc.market_close_at(
        _route(exchange="", ticker="AAPL US Equity"), _utc(15, 30),
    ) == "2026-12-09T21:00:00+00:00"
    assert calc.market_close_at(
        _route(exchange="ZZ", ticker="XYZ ZZ Equity"), _utc(15, 30),
    ) is None
