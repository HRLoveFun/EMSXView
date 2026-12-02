"""Pool subscription window/allocation tests (full index pools, 2026-12)."""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
REPO_ROOT = API_ROOT.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from services.market_session import (  # noqa: E402
    is_session_in_window,
    session_market_for_ticker,
)
from services.bloomberg.pool_subscription import (  # noqa: E402
    allocate_by_market,
    split_window,
)


def _utc(*args) -> datetime:
    return datetime(*args, tzinfo=timezone.utc)


def test_allocate_keeps_every_open_market_under_budget():
    sizes = {"KS": 201, "C1": 300, "JP": 225, "AU": 201, "HK": 95}
    candidates = {}
    for market, size in sizes.items():
        for index in range(size):
            candidates[f"{market}{index:04d} {market} Equity"] = {}
    result = allocate_by_market(
        candidates, session_market_for_ticker, budget=850, min_per_market=20,
    )
    assert len(result.selected) <= 850
    assert result.truncated is True
    assert set(result.per_market) == set(sizes)
    for market, item in result.per_market.items():
        assert item["accepted"] == item["quota"]
        assert item["accepted"] >= 20
        assert item["accepted"] + item["rejected"] == sizes[market]
    # Proportional: the largest market gets the largest quota.
    assert result.per_market["C1"]["quota"] > result.per_market["HK"]["quota"]


def test_allocate_all_when_under_budget():
    candidates = {f"{i:03d} US Equity": {} for i in range(100)}
    result = allocate_by_market(candidates, session_market_for_ticker, budget=850)
    assert len(result.selected) == 100
    assert result.truncated is False


def test_allocate_priority_within_market():
    candidates = {
        "LOW US Equity": {"severity": 1.0},
        "HIGH US Equity": {"severity": 2.0},
        "MID US Equity": {"severity": 1.5},
    }
    result = allocate_by_market(candidates, session_market_for_ticker, budget=1)
    assert result.selected == frozenset({"HIGH US Equity"})


def test_split_window_and_session_windows():
    now = _utc(2026, 12, 2, 14, 20)  # 10 min before US open (09:30 EST = 14:30 UTC)
    inside, outside = split_window(
        ["AAPL US Equity", "7203 JP Equity"],
        lambda ticker: is_session_in_window(ticker, now_utc=now, lead_minutes=15, grace_minutes=5),
    )
    assert inside == ["AAPL US Equity"]  # inside lead window
    assert outside == ["7203 JP Equity"]  # TSE closed at 15:30 JST = 06:30 UTC

    assert is_session_in_window(
        "AAPL US Equity", now_utc=_utc(2026, 12, 2, 13, 45), lead_minutes=60,
    )
    assert not is_session_in_window(
        "AAPL US Equity", now_utc=_utc(2026, 12, 2, 13, 45), lead_minutes=15,
    )
    assert is_session_in_window("AAPL US Equity", now_utc=_utc(2026, 12, 2, 21, 2), grace_minutes=5)
    assert not is_session_in_window("AAPL US Equity", now_utc=_utc(2026, 12, 2, 21, 10), grace_minutes=5)


def test_eu_alias_and_dc_pw_sessions_are_mapped():
    # EU → GR; DC/PW are not BDIB-whitelisted sessions, so they map to the
    # nearest registered session (DC→SS, PW→GR) without changing the 26-market
    # registry invariant.
    assert session_market_for_ticker("SAP EU Equity") == "GR"
    assert session_market_for_ticker("NOVOB DC Equity") == "SS"
    assert session_market_for_ticker("ACP PW Equity") == "GR"
    assert is_session_in_window("NOVOB DC Equity", now_utc=_utc(2026, 12, 2, 9, 0))
    assert is_session_in_window("ACP PW Equity", now_utc=_utc(2026, 12, 2, 9, 0))
