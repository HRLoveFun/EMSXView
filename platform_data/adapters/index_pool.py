"""Read-only adapter for the pipeline-owned ``index_constituent.db``.

MarketView consumes this adapter; the pipeline is the sole writer. Any
missing DB/table is surfaced as :class:`IndexPoolUnavailable` so the caller
can fall back to the repo JSON validation pool without confusing the two
sources.
"""
from __future__ import annotations

import sqlite3
from typing import Iterable

from data_access import AccessTier, ConnectionManager
from data_access.config import DB_INDEX_CONSTITUENT

from platform_data.contracts.index_pool_contracts import IndexPool, IndexPoolMember

DEFINITION_TABLE = "index_definition"
CONSTITUENT_TABLE = "index_constituent"
# Session keys outside the 26-market BDIB whitelist; map to the nearest
# registered session for display/window logic.
MARKET_CODE_ALIASES = {"DC": "SS", "PW": "GR", "CH": "C1", "EU": "GR", "GY": "GR"}


class IndexPoolUnavailable(RuntimeError):
    """The index_constituent DB/table is absent or has no usable snapshot."""


class UnknownIndexPool(ValueError):
    """The requested pool_id is not present in the table."""


class IndexPoolAdapter:
    def __init__(self, connection_manager: ConnectionManager | None = None):
        self._mgr = connection_manager or ConnectionManager()

    def _connect(self):
        try:
            return self._mgr.get_connection(
                DB_INDEX_CONSTITUENT, AccessTier.READ, row_factory=sqlite3.Row,
            )
        except (FileNotFoundError, KeyError, sqlite3.Error) as exc:
            raise IndexPoolUnavailable(f"index_constituent DB unavailable: {exc}") from exc

    def _definitions(self, conn) -> dict[str, sqlite3.Row]:
        try:
            rows = conn.execute(
                f"SELECT index_id, index_ticker, label, description, provider, "
                f"base_currency, session_market, expected_member_count, source "
                f"FROM {DEFINITION_TABLE} WHERE is_active = 1 ORDER BY index_id"
            ).fetchall()
        except sqlite3.Error as exc:
            raise IndexPoolUnavailable(f"index_definition unavailable: {exc}") from exc
        return {str(row["index_id"]): row for row in rows}

    def _latest_as_of(self, conn, index_id: str, on_or_before: str | None) -> str | None:
        if on_or_before:
            row = conn.execute(
                f"SELECT MAX(as_of_date) FROM {CONSTITUENT_TABLE} "
                "WHERE index_id = ? AND as_of_date <= ?",
                (index_id, on_or_before),
            ).fetchone()
        else:
            row = conn.execute(
                f"SELECT MAX(as_of_date) FROM {CONSTITUENT_TABLE} WHERE index_id = ?",
                (index_id,),
            ).fetchone()
        return str(row[0]) if row and row[0] else None

    def _members(self, conn, index_id: str, as_of: str) -> tuple[IndexPoolMember, ...]:
        rows = conn.execute(
            f"SELECT equ_ticker, member_name, exchange, session_market, currency, weight_pct "
            f"FROM {CONSTITUENT_TABLE} WHERE index_id = ? AND as_of_date = ? "
            f"ORDER BY equ_ticker",
            (index_id, as_of),
        ).fetchall()
        members = []
        for row in rows:
            exchange = str(row["exchange"] or "").upper()
            session_market = str(row["session_market"] or "").upper()
            members.append(
                IndexPoolMember(
                    equ_ticker=str(row["equ_ticker"]),
                    name=(str(row["member_name"]) if row["member_name"] else None),
                    exchange=exchange,
                    market_code=MARKET_CODE_ALIASES.get(
                        session_market or exchange, session_market or exchange,
                    ),
                    session_market=session_market,
                    currency=(str(row["currency"]) if row["currency"] else None),
                    weight_pct=(
                        float(row["weight_pct"]) if row["weight_pct"] is not None else None
                    ),
                )
            )
        return tuple(members)

    def _build_pool(
        self, definition: sqlite3.Row, as_of: str, members: Iterable[IndexPoolMember],
    ) -> IndexPool:
        return IndexPool(
            pool_id=str(definition["index_id"]),
            label=str(definition["label"] or definition["index_id"]),
            description=str(definition["description"] or ""),
            index_ticker=str(definition["index_ticker"]),
            source="table",
            as_of=as_of,
            members=tuple(members),
            base_currency=(
                str(definition["base_currency"]) if definition["base_currency"] else None
            ),
        )

    def list_pools(self, *, on_or_before: str | None = None) -> list[IndexPool]:
        conn = self._connect()
        try:
            definitions = self._definitions(conn)
            if not definitions:
                raise IndexPoolUnavailable("index_definition is empty")
            pools: list[IndexPool] = []
            for index_id, definition in definitions.items():
                as_of = self._latest_as_of(conn, index_id, on_or_before)
                if not as_of:
                    continue
                pools.append(self._build_pool(definition, as_of, self._members(conn, index_id, as_of)))
            if not pools:
                raise IndexPoolUnavailable("index_constituent has no snapshots")
            return pools
        finally:
            conn.close()

    def get_pool(self, pool_id: str, *, on_or_before: str | None = None) -> IndexPool:
        conn = self._connect()
        try:
            definitions = self._definitions(conn)
            definition = definitions.get(pool_id)
            if definition is None:
                raise UnknownIndexPool(f"Unknown index pool: {pool_id}")
            as_of = self._latest_as_of(conn, pool_id, on_or_before)
            if not as_of:
                raise IndexPoolUnavailable(f"no snapshot for index pool {pool_id}")
            members = self._members(conn, pool_id, as_of)
            if not members:
                raise IndexPoolUnavailable(f"empty snapshot for index pool {pool_id}")
            return self._build_pool(definition, as_of, members)
        finally:
            conn.close()
