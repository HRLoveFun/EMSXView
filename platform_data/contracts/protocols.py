"""Abstract protocols for DataPipeline interfaces.

Defines typing.Protocol interfaces that CostView and backend modules should
code against, rather than importing DataPipeline internals directly.

Usage:
    from platform_data.contracts.protocols import ConnectionManagerProtocol

    def my_service(cm: ConnectionManagerProtocol) -> None:
        with cm.connect() as conn:
            ...

This allows unit tests to mock the ConnectionManager without importing
DataPipeline, and keeps the dependency direction correct:
    backend → platform_data → DataPipeline
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol, runtime_checkable


@runtime_checkable
class ConnectionManagerProtocol(Protocol):
    """Protocol for database connection management.

    Implemented by ``data_access.storage.connection.ConnectionManager``.
    New code should depend on this protocol rather than the concrete class.
    """

    def get_connection(
        self, db_name: str, access_tier: Any = None, row_factory: Any = None
    ) -> Any:
        """Return a database connection for the given database and access tier."""
        ...

    def database_exists(self, db_name: str) -> bool:
        """Return True if the named database file exists."""
        ...

    def get_path(self, db_name: str) -> Path:
        """Return the filesystem path for the named database."""
        ...

    def connection(self, db_name: str) -> Any:
        """Return a context-managed read-only connection for the named database."""
        ...

    @property
    def registry(self) -> dict[str, Path]:
        """Registered database name → path mapping."""
        ...


@runtime_checkable
class ConfigProtocol(Protocol):
    """Protocol for the read-side data configuration.

    Implemented by ``data_access.config.Config``; attributes mirror that class
    (uppercase class-level constants, not instance properties).
    """

    RAW_FILLS_TABLE: str
    PROCESSED_FILLS_TABLE: str
    RAW_BDIB_TABLE: str
    BDIB_DAILY_SUMMARY_TABLE: str

    DATA_DIR: Path
    RAW_FILLS_DB: Path
    PROCESSED_FILLS_DB: Path
    RAW_BDIB_DB: Path
    FILL_BDIB_DB: Path
