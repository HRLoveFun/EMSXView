"""Index pool contracts — MarketView ← DataPipeline (``index_constituent``).

The pipeline owns ``index_constituent.db``; MarketView reads it. ``source``
is ``table`` for DB-backed pools and ``config`` for the repo JSON fallback,
so callers can never mistake the dev validation list for live constituents.
"""
from __future__ import annotations

from dataclasses import dataclass, field

INDEX_POOL_SCHEMA_VERSION = "index-pool-v1"


@dataclass(frozen=True)
class IndexPoolMember:
    """One pool member (ticker keys are EMSXView's yellow-key format)."""

    equ_ticker: str
    name: str | None = None
    exchange: str = ""
    market_code: str = ""
    session_market: str = ""
    currency: str | None = None
    weight_pct: float | None = None


@dataclass(frozen=True)
class IndexPool:
    """One index pool snapshot."""

    pool_id: str
    label: str
    description: str
    source: str = "config"
    as_of: str = ""
    members: tuple[IndexPoolMember, ...] = field(default_factory=tuple)
    index_ticker: str = ""
    base_currency: str | None = None
