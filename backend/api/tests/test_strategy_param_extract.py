"""下单策略参数提取测试（232）。

覆盖：VWAP 常见字段名、显式 Rate1/2、百分比字符串、禁用/空值、
min/target/would/floor/dark 排除、无 fieldName 不猜。
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from services.route_strategy_persist import persist_route_strategy  # noqa: E402
from services.strategy_params import extract_strategy_params, normalize_field_name  # noqa: E402


def _params(*fields: tuple[str, object], strategy: str = "VWAP") -> dict:
    return {
        "strategyName": strategy,
        "fields": [
            {"fieldName": name, "value": value, "disabled": False}
            for name, value in fields
        ],
    }


def test_vwap_max_volume_and_window():
    result = extract_strategy_params(_params(
        ("Max % Volume", "10"),
        ("StartTime", "09:30"),
        ("EndTime", "16:00"),
    ))
    assert result.strategy_name == "VWAP"
    assert result.part_rate1 == 10.0
    assert result.part_rate2 is None
    assert result.start_time == "09:30"
    assert result.end_time == "16:00"
    assert result.has_values


def test_explicit_rate1_rate2_win_over_generic():
    result = extract_strategy_params(_params(
        ("Max % Volume", "5"),
        ("Rate1", "7"),
        ("Rate2", "9"),
    ))
    assert result.part_rate1 == 7.0
    assert result.part_rate2 == 9.0


def test_percent_string_and_generic_pair():
    result = extract_strategy_params(_params(
        ("Max%Vol", "12.5%"),
        ("AuctPartRate", "8"),
    ))
    assert result.part_rate1 == 12.5
    assert result.part_rate2 == 8.0


def test_disabled_and_empty_values_are_skipped():
    result = extract_strategy_params({
        "strategyName": "VWAP",
        "fields": [
            {"fieldName": "Max % Volume", "value": "10", "disabled": True},
            {"fieldName": "StartTime", "value": "  ", "disabled": False},
            {"fieldName": "EndTime", "value": "16:00", "disabled": False},
        ],
    })
    assert result.part_rate1 is None
    assert result.start_time == ""
    assert result.end_time == "16:00"


def test_min_target_would_floor_dark_are_not_caps():
    result = extract_strategy_params(_params(
        ("Min%Volume", "2"),
        ("TargetRate%", "3"),
        ("IWould Max%", "4"),
        ("Max Floor", "5"),
        ("MaxDarkEx", "6"),
    ))
    assert result.part_rate1 is None
    assert result.part_rate2 is None


def test_fields_without_names_are_not_guessed():
    result = extract_strategy_params({
        "strategyName": "VWAP",
        "fields": [{"value": "10"}, {"value": "09:30"}],
    })
    assert result.part_rate1 is None
    assert result.start_time == ""
    assert result.strategy_name == "VWAP"


def test_normalize_field_name_removes_punctuation():
    assert normalize_field_name("Max % Volume.") == "maxvolume"
    assert normalize_field_name("Opn/Cls Part") == "opnclspart"


def test_empty_payload():
    assert extract_strategy_params(None).has_values is False
    assert extract_strategy_params({}).has_values is False


class _FakeProvider:
    is_active = True

    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def persist_route_strategy_params(self, **kwargs) -> bool:
        self.calls.append(kwargs)
        return True


@pytest.mark.asyncio
async def test_persist_helper_extracts_and_passes_snapshot():
    provider = _FakeProvider()
    ok = await persist_route_strategy(
        provider,
        order_id=100,
        route_id="2",
        broker="EQ-JPM",
        strategy_params=_params(
            ("Max % Volume", "10"), ("StartTime", "09:30"), ("EndTime", "16:00"),
        ),
        source="route_order",
    )
    assert ok is True
    call = provider.calls[0]
    assert call["order_id"] == "100"
    assert call["route_id"] == 2
    assert call["part_rate1"] == 10.0
    assert call["start_time"] == "09:30"
    assert call["end_time"] == "16:00"
    assert call["source"] == "route_order"


@pytest.mark.asyncio
async def test_persist_helper_skips_without_params_or_route_id():
    provider = _FakeProvider()
    assert await persist_route_strategy(
        provider, order_id=100, route_id=2, strategy_params=None,
    ) is False
    assert await persist_route_strategy(
        provider, order_id=100, route_id=None, strategy_params=_params(("Rate1", "5")),
    ) is False
    assert provider.calls == []
