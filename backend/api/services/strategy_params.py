"""下单时提交的策略参数提取（232）。

券商策略字段名不统一（``Max % Volume`` / ``AuctPartRate`` / ``Rate1`` /
``StartTime`` 等），实时路由订阅又不保证每个券商都推送
``strategyPartRate1/2`` 与策略窗口。下单时把原始 ``strategyParams`` 持久化，
这里只做**保守**映射：识别明确的参与率/窗口字段，识别不了就留空，不猜。

券商实时字段始终优先；本模块的产物只作为缺失时的兜底，并带 ``persisted_``
来源标记，便于面板披露。
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional


def normalize_field_name(name: Any) -> str:
    """字段名归一化：小写并去掉空格、百分号、点、斜杠等非字母数字。"""
    return re.sub(r"[^a-z0-9]", "", str(name or "").lower())


@dataclass(frozen=True)
class ExtractedStrategyParams:
    """从 ``strategyParams.fields`` 提取出的可选策略值（百分比，非小数）。"""

    part_rate1: Optional[float] = None
    part_rate2: Optional[float] = None
    start_time: str = ""
    end_time: str = ""
    strategy_name: str = ""
    matched_fields: Mapping[str, str] = field(default_factory=dict)

    @property
    def has_values(self) -> bool:
        return any(
            value not in (None, "")
            for value in (
                self.part_rate1, self.part_rate2, self.start_time, self.end_time,
            )
        )


_SCHEDULE_START = frozenset({"starttime", "start", "starttm", "begintime", "begin"})
_SCHEDULE_END = frozenset({"endtime", "end", "endtm", "finishtime", "finish"})
_EXPLICIT_RATE1 = frozenset({"rate1", "partrate1", "participationrate1"})
_EXPLICIT_RATE2 = frozenset({"rate2", "partrate2", "participationrate2"})

#: 明确不作为 cap 的字段：最小值、目标值、IWould、floor、暗池等语义不同。
_EXCLUDED_TOKENS = ("min", "target", "tgt", "would", "floor", "dark")


def _number(value: Any) -> Optional[float]:
    """百分比数值化；空串/非数值/NaN/Inf/≤0 一律 None。"""
    text = str(value if value is not None else "").strip().replace("%", "").replace(",", "")
    if not text:
        return None
    try:
        number = float(text)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number) or number <= 0:
        return None
    return number


def _is_cap_field(normalized: str) -> bool:
    """是否参与率/量占比类字段（保守：排除 min/target/would/floor/dark）。"""
    if not normalized or any(token in normalized for token in _EXCLUDED_TOKENS):
        return False
    if normalized in _EXPLICIT_RATE1 or normalized in _EXPLICIT_RATE2:
        return False
    if "volumelimit" in normalized:
        return True
    if "particprate" in normalized or "participate" in normalized:
        return True
    if normalized in {"partrate", "partratepercent", "participationrate"}:
        return True
    # Max % Volume / Max%Vol / Max Part / AuctPartRate / Opn/Cls Part 等
    return ("max" in normalized or normalized.endswith("partrate")) and (
        "vol" in normalized or "part" in normalized
    )


def extract_strategy_params(
    strategy_params: Optional[Mapping[str, Any]],
) -> ExtractedStrategyParams:
    """从 ``{strategyName, fields:[{fieldName,value,disabled}]}`` 提取策略值。

    只有带 ``fieldName`` 的字段才能映射；纯位置字段（无 fieldName）不猜，
    原始载荷仍会由调用方完整持久化，供后续人工或规则复核。
    """
    if not isinstance(strategy_params, Mapping):
        return ExtractedStrategyParams()

    strategy_name = str(strategy_params.get("strategyName", "") or "").strip()
    fields = strategy_params.get("fields") or []
    if not isinstance(fields, list):
        return ExtractedStrategyParams(strategy_name=strategy_name)

    rate1: Optional[float] = None
    rate2: Optional[float] = None
    start_time = ""
    end_time = ""
    generic_rates: list[float] = []
    matched: dict[str, str] = {}

    for entry in fields:
        if not isinstance(entry, Mapping):
            continue
        name = str(entry.get("fieldName", "") or "").strip()
        if not name:
            continue
        normalized = normalize_field_name(name)
        raw_value = entry.get("value")
        disabled = bool(entry.get("disabled", False))
        value = "" if disabled else raw_value

        if normalized in _SCHEDULE_START:
            text = str(value or "").strip()
            if text:
                start_time = text
                matched[normalized] = name
            continue
        if normalized in _SCHEDULE_END:
            text = str(value or "").strip()
            if text:
                end_time = text
                matched[normalized] = name
            continue

        number = _number(value)
        if number is None:
            continue
        if normalized in _EXPLICIT_RATE1:
            rate1 = number
            matched[normalized] = name
        elif normalized in _EXPLICIT_RATE2:
            rate2 = number
            matched[normalized] = name
        elif _is_cap_field(normalized):
            generic_rates.append(number)
            matched[normalized] = name

    # 显式 Rate1/2 优先；否则按字段出现顺序填入，保持与券商 PartRate1/2 一致。
    if rate1 is None and generic_rates:
        rate1 = generic_rates[0]
    if rate2 is None and len(generic_rates) > 1:
        rate2 = generic_rates[1]

    return ExtractedStrategyParams(
        part_rate1=rate1,
        part_rate2=rate2,
        start_time=start_time,
        end_time=end_time,
        strategy_name=strategy_name,
        matched_fields=matched,
    )


__all__ = [
    "ExtractedStrategyParams",
    "extract_strategy_params",
    "normalize_field_name",
]
