"""Pure pool-subscription window/allocation logic (DL-31 2026-12 扩展).

MarketView sends the full pool; core decides which members get ``//blp/mktdata``
subscriptions right now. Policy:

- only members whose session is open (or opening within ``lead_minutes`` /
  closed within ``grace_minutes``);
- at most ``budget`` pool tickers, allocated proportionally to open-market
  member counts with a per-market floor, so small markets are not starved;
- within a market, severity → weight → ticker.

No Bloomberg/DB IO here; the enrichment service applies the result.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Iterable, Mapping


@dataclass(frozen=True)
class AllocationResult:
    selected: frozenset[str]
    per_market: dict[str, dict] = field(default_factory=dict)
    session_filtered: tuple[str, ...] = ()
    truncated: bool = False
    limit: int = 0


def _priority_key(symbol: str, meta: Mapping) -> tuple:
    try:
        severity = float((meta or {}).get("severity") or 0.0)
    except (TypeError, ValueError):
        severity = 0.0
    try:
        weight = float((meta or {}).get("weight") or 0.0)
    except (TypeError, ValueError):
        weight = 0.0
    return (-severity, -weight, symbol)


def allocate_by_market(
    candidates: Mapping[str, Mapping],
    market_of: Callable[[str], str],
    *,
    budget: int,
    min_per_market: int = 20,
) -> AllocationResult:
    """Select at most ``budget`` tickers, proportional to open-market sizes."""
    budget = max(0, int(budget))
    groups: dict[str, list[str]] = {}
    for symbol in candidates:
        if budget == 0:
            break
        groups.setdefault(market_of(symbol) or "unknown", []).append(symbol)

    total = sum(len(items) for items in groups.values())
    if total <= budget:
        selected = frozenset(symbol for items in groups.values() for symbol in items)
        per_market = {
            market: {
                "members": len(items),
                "quota": len(items),
                "accepted": len(items),
                "rejected": 0,
            }
            for market, items in groups.items()
        }
        return AllocationResult(
            selected=selected,
            per_market=per_market,
            truncated=False,
            limit=budget,
        )

    floor = max(0, int(min_per_market))
    floors: dict[str, int] = {}
    for market, items in groups.items():
        floors[market] = min(floor, len(items))
    if sum(floors.values()) > budget:
        # Extremely small budget: fall back to pure proportional floors.
        floors = {market: 0 for market in groups}

    remaining = budget - sum(floors.values())
    weights = {market: len(items) - floors[market] for market, items in groups.items()}
    weight_total = sum(weights.values()) or 1
    quotas = dict(floors)
    remainders: list[tuple[float, str]] = []
    for market, weight in weights.items():
        share = remaining * weight / weight_total
        base = int(share)
        quotas[market] += base
        remainders.append((share - base, market))

    # Distribute rounding leftovers to the largest fractional shares.
    left = budget - sum(quotas.values())
    for _fraction, market in sorted(remainders, reverse=True):
        if left <= 0:
            break
        if quotas[market] < len(groups[market]):
            quotas[market] += 1
            left -= 1

    selected: set[str] = set()
    per_market: dict[str, dict] = {}
    rejected_total = 0
    for market, items in groups.items():
        ordered = sorted(items, key=lambda symbol: _priority_key(symbol, candidates.get(symbol, {})))
        quota = min(quotas.get(market, 0), len(ordered))
        chosen = ordered[:quota]
        selected.update(chosen)
        rejected = len(ordered) - len(chosen)
        rejected_total += rejected
        per_market[market] = {
            "members": len(ordered),
            "quota": quota,
            "accepted": len(chosen),
            "rejected": rejected,
        }
    return AllocationResult(
        selected=frozenset(selected),
        per_market=per_market,
        truncated=rejected_total > 0,
        limit=budget,
    )


def split_window(
    candidates: Iterable[str],
    is_in_window: Callable[[str], bool],
) -> tuple[list[str], list[str]]:
    """Split candidates into ``(in_window, session_filtered)``."""
    inside: list[str] = []
    outside: list[str] = []
    for symbol in candidates:
        (inside if is_in_window(symbol) else outside).append(symbol)
    return inside, outside
