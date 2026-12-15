"""Route Speed：J3 10s bar 回填路由起点基线测试（232 / 241 兜底）。"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from services import route_speed_bars as bars  # noqa: E402
from services import route_speed_calc as calc  # noqa: E402
from services import route_speed_service as svc  # noqa: E402

_UTC = timezone.utc
_WARSAW = ZoneInfo("Europe/Warsaw")


class FakeReader:
    """只读 bar 替身：按 [start, end) 过滤 final bar。"""

    def __init__(
        self, rows, available=True, *,
        manifest_as_of="2026-12-14T15:29:00+00:00",
        manifest_status="ok",
        manifest=True,
    ):
        self.rows = rows
        self._available = available
        self._manifest_as_of = manifest_as_of
        self._manifest_status = manifest_status
        self._manifest = manifest
        self.calls = []

    def available(self):
        return self._available

    def load_manifest(self):
        if not self._manifest:
            return None
        return SimpleNamespace(datasets=[SimpleNamespace(
            dataset="bars_10s_t0",
            status=self._manifest_status,
            as_of=self._manifest_as_of,
        )])

    def read_bars_window(self, ticker, start, end):
        self.calls.append((ticker, start, end))
        return [
            row for row in self.rows
            if row["equ_ticker"] == ticker and start <= row["mkt_timestamp"] < end
        ]


def _bar(timestamp, volume, value=None, close=100.0, source="intraday-bar-request-v1",
         ticker="ZAB PW Equity"):
    return {
        "equ_ticker": ticker,
        "mkt_timestamp": timestamp,
        "volume": volume,
        "value": value,
        "close": close,
        "source": source,
        "bar_state": "final",
    }


def _warsaw_epoch(hour, minute=0, second=0, day=14):
    return datetime(2026, 12, day, hour, minute, second, tzinfo=_WARSAW).timestamp()


def _now_utc(hour, minute=0, day=14):
    return datetime(2026, 12, day, hour, minute, tzinfo=_UTC)


def test_builds_bar_baseline_from_route_start():
    """路由起点之前已有 final bar 覆盖；按 Σvolume / Σvalue 反推基线。"""
    reader = FakeReader([
        _bar("11:00:00", 100),
        _bar("12:00:10", 1_000, value=100_000),   # vwap 100
        _bar("15:00:00", 3_000, value=303_000),   # vwap 101
    ])
    now_utc = _now_utc(15, 30)  # 16:30 Warsaw
    current = calc.QuoteSample(
        epoch=now_utc.timestamp(), cum_volume=10_000.0, cum_vwap=100.5,
    )
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=now_utc,
        current=current,
        reader_factory=lambda _date: reader,
    )

    assert result is not None
    assert result.trade_date == "20261214"
    assert result.start_hms == "12:00:00"
    assert result.end_hms == "16:30:00"
    assert result.bar_volume == pytest.approx(4_000.0)
    assert result.bar_vwap == pytest.approx(403_000 / 4_000)
    assert result.cum_volume == pytest.approx(6_000.0)
    # (100.5*10000 - 100.75*4000) / 6000 = 100.3333...
    assert result.cum_vwap == pytest.approx(100.333333333, rel=1e-6)
    assert result.bar_count == 2
    baseline = bars.baseline_from_bar(result)
    assert baseline.basis == "since_route_start_bar"
    assert baseline.filled == 0.0
    assert baseline.epoch == pytest.approx(_warsaw_epoch(12))


def test_no_backfill_when_no_bar_before_route_start():
    """起点前无 final bar 时无法确认覆盖，保守返回 None。"""
    reader = FakeReader([
        _bar("12:00:10", 1_000, value=100_000),
    ])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 10_000.0, 100.0),
        reader_factory=lambda _date: reader,
    )
    assert result is None


def test_rejects_multiple_or_unknown_bar_sources():
    reader = FakeReader([
        _bar("11:00:00", 100),
        _bar("12:00:10", 500, value=50_000, source="intraday-j3"),
        _bar("12:00:20", 500, value=50_000, source="other-source"),
    ])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 10_000.0, 100.0),
        reader_factory=lambda _date: reader,
    )
    assert result is None


def test_rejects_inconsistent_cumulative_volume():
    reader = FakeReader([
        _bar("11:00:00", 100),
        _bar("12:00:10", 5_000, value=500_000),
    ])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 4_000.0, 100.0),
        reader_factory=lambda _date: reader,
    )
    assert result is None


def test_cross_exchange_date_returns_none():
    reader = FakeReader([_bar("11:00:00", 100), _bar("12:00:10", 1_000, value=100_000)])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(23, 30),  # 前后跨日
        now_utc=_now_utc(23, 30, day=14),
        current=calc.QuoteSample(1.0, 10_000.0, 100.0),
        reader_factory=lambda _date: reader,
    )
    # 2026-12-14 23:30 UTC = 2026-12-15 00:30 Warsaw，与起点 23:30 Warsaw 跨日
    assert result is None


def test_value_missing_falls_back_to_close_weighted_vwap():
    reader = FakeReader([
        _bar("11:00:00", 100),
        _bar("12:00:10", 1_000, value=None, close=10.0),
        _bar("12:00:20", 3_000, value=None, close=12.0),
    ])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 10_000.0, 11.0),
        reader_factory=lambda _date: reader,
    )
    assert result is not None
    assert result.bar_vwap == pytest.approx((10.0 * 1_000 + 12.0 * 3_000) / 4_000)


def test_unpriced_bar_drops_vwap_but_keeps_volume():
    reader = FakeReader([
        _bar("11:00:00", 100),
        _bar("12:00:10", 1_000, value=100_000, close=None),
        _bar("12:00:20", 3_000, value=None, close=None),
    ])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 10_000.0, 100.0),
        reader_factory=lambda _date: reader,
    )
    assert result is not None
    assert result.bar_volume == pytest.approx(4_000.0)
    assert result.bar_vwap is None
    assert result.cum_vwap is None


def test_rejects_stale_bar_manifest():
    """J3 管道停写后 manifest as_of 过期，不可回填（否则缺失成交被算进起点前）。"""
    reader = FakeReader(
        [
            _bar("11:00:00", 100),
            _bar("12:00:10", 1_000, value=100_000),
        ],
        manifest_as_of="2026-12-14T15:00:00+00:00",  # 距 now 30 分钟，超过默认 300s
    )
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(12),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 10_000.0, 100.0),
        reader_factory=lambda _date: reader,
    )
    assert result is None


def test_allows_route_starting_at_first_bar_of_day():
    """开盘路由起点即当日首根 bar（无更早 bar）也允许回填。"""
    reader = FakeReader([
        _bar("09:30:00", 1_000, value=100_000),
        _bar("15:00:00", 3_000, value=303_000),
    ])
    result = bars.build_bar_baseline(
        ticker="ZAB PW Equity",
        exchange="PW",
        route_start_epoch=_warsaw_epoch(9, 30),
        now_utc=_now_utc(15, 30),
        current=calc.QuoteSample(1.0, 4_000.0, 100.75),
        reader_factory=lambda _date: reader,
    )
    assert result is not None
    assert result.bar_volume == pytest.approx(4_000.0)
    assert result.cum_volume == pytest.approx(0.0)
    assert result.cum_vwap is None


class _FakeBloomberg:
    def __init__(self, routes, quotes, vwap, vwap_ts=None):
        self._routes = routes
        self.intraday_quotes = quotes
        self.mkt_vwap = vwap
        self.mkt_vwap_ts = vwap_ts or {}

    def get_cached_routes(self):
        return list(self._routes)


def _route(**overrides):
    base = {
        "id": "500.1",
        "sequence": 500,
        "routeId": 1,
        "ticker": "AAPL US Equity",
        "side": "BUY",
        "broker": "EQ-JPM",
        "strategyType": "VWAP",
        "status": "PARTFILL",
        "amount": 10_000,
        "filled": 2_000,
        "dayFill": 2_000,
        "avgPrice": 101.0,
        "lastShares": 100,
        "strategyPartRate1": None,
        "strategyPartRate2": None,
        "strategyStartTime": "",
        "strategyEndTime": "",
        "routeCreateDate": "20261214",
        "routeCreateTime": "43200",  # 12:00:00 服务器本地（本用例 server_tz=UTC）
        "exchange": "US",
        "currency": "USD",
    }
    base.update(overrides)
    return base


def test_compute_snapshot_upgrades_partial_baseline_from_bars(monkeypatch):
    svc.reset_state()
    start_epoch = datetime(2026, 12, 14, 12, 0, tzinfo=_UTC).timestamp()
    now_utc = _now_utc(15, 20)
    updated = now_utc.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    quote = {"VOLUME": 10_000.0, "updated_at": updated}
    fake = _FakeBloomberg(
        [_route()],
        {"AAPL US Equity": quote},
        {"AAPL US Equity": 101.0},
    )

    captured = {}

    def fake_builder(**kwargs):
        captured.update(kwargs)
        return bars.BarBaseline(
            epoch=kwargs["route_start_epoch"],
            cum_volume=6_000.0,
            cum_vwap=100.0,
            bar_volume=4_000.0,
            bar_vwap=102.5,
            bar_count=120,
            trade_date="20261214",
            start_hms="07:00:00",
            end_hms="10:20:00",
        )

    monkeypatch.setattr(svc.route_speed_bars, "build_bar_baseline", fake_builder)
    snapshot = svc.compute_snapshot(
        fake, now=now_utc, now_epoch=now_utc.timestamp(), server_tz=_UTC,
    )
    row = snapshot["routes"][0]

    assert captured["route_start_epoch"] == pytest.approx(start_epoch)
    assert row["data_status"]["baseline"] == "since_route_start_bar"
    assert row["interval_volume"] == pytest.approx(4_000.0)
    # (101*10000 - 100*6000) / 4000 = 102.5
    assert row["interval_vwap"] == pytest.approx(102.5)
    assert row["interval_participation"] == pytest.approx(0.5)
    assert row["baseline_filled"] == 0.0
    assert row["observed_min"] == pytest.approx(200.0)
    assert row["speed_shares_per_min"] == pytest.approx(10.0)
    assert row["data_status"]["window"] == "ok"
    assert row["data_status"]["deviation"] == "ok"
    # 持久化导出会带上新基线，重启后不必重新读 bar
    exported = svc.export_baselines(now_epoch=now_utc.timestamp() + 60)
    assert exported is not None
    assert exported[0]["basis"] == "since_route_start_bar"
    assert exported[0]["filled"] == 0.0


def test_route_start_baseline_prefers_bar_route_start(monkeypatch):
    """Ivl Vol 起点对齐路由起点：已有 since_route_start 也升级为 bar 路由起点基线。"""
    svc.reset_state()
    start_epoch = datetime(2026, 12, 14, 12, 0, tzinfo=_UTC).timestamp()
    # 订阅锚点样本比路由起点早 30s（旧 since_route_start 口径）。
    svc.restore_baselines([{
        "route_key": "500.1",
        "epoch": start_epoch - 30.0,
        "cum_volume": 4_000.0,
        "cum_vwap": 99.0,
        "filled": 0.0,
        "basis": "since_route_start",
    }], now_epoch=1.0)
    now_utc = _now_utc(15, 20)
    updated = now_utc.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    fake = _FakeBloomberg(
        [_route()],
        {"AAPL US Equity": {"VOLUME": 10_000.0, "updated_at": updated}},
        {"AAPL US Equity": 100.0},
    )

    calls = []

    def fake_builder(**kwargs):
        calls.append(kwargs)
        return bars.BarBaseline(
            epoch=kwargs["route_start_epoch"],
            cum_volume=6_000.0,
            cum_vwap=100.0,
            bar_volume=4_000.0,
            bar_vwap=102.5,
            bar_count=120,
            trade_date="20261214",
            start_hms="07:00:00",
            end_hms="10:20:00",
        )

    monkeypatch.setattr(svc.route_speed_bars, "build_bar_baseline", fake_builder)
    snapshot = svc.compute_snapshot(
        fake, now=now_utc, now_epoch=now_utc.timestamp(), server_tz=_UTC,
    )
    row = snapshot["routes"][0]
    assert len(calls) == 1
    assert row["data_status"]["baseline"] == "since_route_start_bar"
    assert row["baseline_at"] == datetime(2026, 12, 14, 12, 0, tzinfo=_UTC).isoformat()
    assert row["observed_min"] == pytest.approx(200.0)
    assert row["interval_volume"] == pytest.approx(4_000.0)
    assert row["baseline_volume"] == pytest.approx(6_000.0)


def test_route_start_baseline_kept_when_bar_unavailable(monkeypatch):
    """bar 不可回填时保留既有 since_route_start 基线，不破坏已有数值。"""
    svc.reset_state()
    start_epoch = datetime(2026, 12, 14, 12, 0, tzinfo=_UTC).timestamp()
    svc.restore_baselines([{
        "route_key": "500.1",
        "epoch": start_epoch - 30.0,
        "cum_volume": 5_000.0,
        "cum_vwap": 99.0,
        "filled": 0.0,
        "basis": "since_route_start",
    }], now_epoch=1.0)
    now_utc = _now_utc(15, 20)
    updated = now_utc.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    fake = _FakeBloomberg(
        [_route()],
        {"AAPL US Equity": {"VOLUME": 10_000.0, "updated_at": updated}},
        {"AAPL US Equity": 100.0},
    )
    monkeypatch.setattr(svc.route_speed_bars, "build_bar_baseline", lambda **_k: None)
    snapshot = svc.compute_snapshot(
        fake, now=now_utc, now_epoch=now_utc.timestamp(), server_tz=_UTC,
    )
    row = snapshot["routes"][0]
    assert row["data_status"]["baseline"] == "since_route_start"
    assert row["baseline_at"] == datetime(2026, 12, 14, 11, 59, 30, tzinfo=_UTC).isoformat()
    assert row["interval_volume"] == pytest.approx(5_000.0)


def test_stale_vwap_skips_bar_backfill(monkeypatch):
    """行情 stale_vwap 时 current.cum_vwap 已过期，不可回填并固化基线。"""
    svc.reset_state()
    start_epoch = datetime(2026, 12, 14, 12, 0, tzinfo=_UTC).timestamp()
    svc.restore_baselines([{
        "route_key": "500.1",
        "epoch": start_epoch,
        "cum_volume": 5_000.0,
        "cum_vwap": 99.0,
        "filled": 0.0,
        "basis": "since_first_sample",
    }], now_epoch=1.0)
    now_utc = _now_utc(15, 20)
    updated = now_utc.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    stale = _now_utc(15, 0).astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    fake = _FakeBloomberg(
        [_route()],
        {"AAPL US Equity": {"VOLUME": 10_000.0, "updated_at": updated}},
        {"AAPL US Equity": 100.0},
        {"AAPL US Equity": stale},
    )

    def fail_builder(**_kwargs):
        raise AssertionError("bar backfill should not run on stale_vwap")

    monkeypatch.setattr(svc.route_speed_bars, "build_bar_baseline", fail_builder)
    snapshot = svc.compute_snapshot(
        fake, now=now_utc, now_epoch=now_utc.timestamp(), server_tz=_UTC,
    )
    row = snapshot["routes"][0]
    assert row["data_status"]["vwap"] == "stale"
    assert row["data_status"]["baseline"] == "since_first_sample"
