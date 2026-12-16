"""盘中库只读适配器（057 DL-07 读侧 / DL-06 契约消费方）。

管道是盘中库唯一写入方（ADR-0016/0023）；本模块以 sqlite3 URI `mode=ro`
打开 `${DATA_DIR}/intraday/intraday_YYYYMMDD.db`，不建库、不写、不加锁升级。

**跨文件读取（232）**：盘中库文件名按**写入日**生成，而美/欧时段的数据会在
交易日 D 的次日文件 D+1 才落盘。因此同一个 ``trade_date`` 的数据可能分布在
``intraday_D.db`` 与 ``intraday_D+1.db`` 两个文件中（实测 20261210 的 240 只
亚洲标的在 D，822 只美/欧标的在 D+1，ticker 交集为 0）。读侧按交易日期过滤
并合并两个文件，再按业务键去重，避免「按 trade_date 单文件读取只看到半天」。

降级纪律：文件不存在、表缺失、清单损坏一律返回空/None，由调用方经
`available()` 与 `freshness()` 显式呈现，不静默当最新（父计划 §4.0）。
"""

from __future__ import annotations

import json
import logging
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable
from urllib.request import pathname2url

from data_access.config import Config, intraday_db_path
from platform_data.contracts import (
    BAR_STATE_FINAL,
    INTRADAY_MANIFEST_DAILY_FILE_TEMPLATE,
    INTRADAY_MANIFEST_FILE_NAME,
    TABLE_COLUMNS,
    DataFreshness,
    IntradayDatasetStatus,
    IntradayManifest,
)

#: J3 实时 bar 来源（单一来源；route_speed_bars 复用同一集合）。
J3_BAR_SOURCES = frozenset({"intraday-bar-request-v1", "intraday-j3"})

#: 各表用于按交易日期过滤的列；没有日期列的表只能整体读取后按键去重。
_DATE_COLUMNS: dict[str, str] = {
    "intraday_fills": "order_as_of_date",
    "bars_10s_t0": "order_as_of_date",
    "snapshot_t0": "trade_date",
    "intraday_order_snapshots": "trade_date",
    "intraday_raw_fills": "order_as_of_date",
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


logger = logging.getLogger(__name__)


def _dataset_status(entry: dict[str, Any]) -> IntradayDatasetStatus:
    """解析 manifest 单条数据集，兼容旧 manifest 缺少 v3 维度。"""
    return IntradayDatasetStatus(
        dataset=str(entry.get("dataset", "")),
        as_of=str(entry.get("as_of", "")),
        watermark=str(entry.get("watermark", "")),
        row_count=int(entry.get("row_count") or 0),
        status=str(entry.get("status", "unknown")),
        last_error=entry.get("last_error"),
        market=str(entry.get("market") or ""),
        trade_date=str(entry.get("trade_date") or ""),
    )


def _parse_iso(value: str | None) -> datetime | None:
    """解析 ISO 时间；无时区按 UTC，损坏返回 None（不猜）。"""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _number(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _text(value: Any) -> str:
    return str(value or "")


def _dedupe(
    rows: Iterable[dict[str, Any]],
    key: Callable[[dict[str, Any]], tuple],
    prefer: Callable[[dict[str, Any]], tuple],
) -> list[dict[str, Any]]:
    """按业务键去重，保留 ``prefer`` 最大的行（同键重复时取最新/最完整）。"""
    best: dict[tuple, dict[str, Any]] = {}
    for row in rows:
        row_key = key(row)
        if row_key not in best or prefer(row) > prefer(best[row_key]):
            best[row_key] = row
    return list(best.values())


class IntradayStoreReader:
    """按交易日读取盘中库与新鲜度清单（只读，任何 IO 失败降级为空）。"""

    def __init__(self, trade_date: str, data_dir: Path | None = None) -> None:
        self.trade_date = trade_date
        if data_dir is None:
            self.db_path = intraday_db_path(trade_date)
            self.manifest_path = Config.INTRADAY_MANIFEST_FILE
            self._db_dir = Config.INTRADAY_DIR
        else:
            root = Path(data_dir) / "intraday"
            self.db_path = root / f"intraday_{trade_date}.db"
            self.manifest_path = root / INTRADAY_MANIFEST_FILE_NAME
            self._db_dir = root
        self.daily_manifest_path = self.manifest_path.with_name(
            INTRADAY_MANIFEST_DAILY_FILE_TEMPLATE.format(trade_date=trade_date)
        )

    # ── 文件集合 ───────────────────────────────────────────────────────
    def db_paths(self) -> list[Path]:
        """交易日 D 可能落在的文件：D 与 D+1（写入日分片）。"""
        dates = [self.trade_date]
        try:
            next_day = datetime.strptime(self.trade_date, "%Y%m%d").date() + timedelta(days=1)
            dates.append(next_day.strftime("%Y%m%d"))
        except ValueError:
            pass
        return [self._db_dir / f"intraday_{date}.db" for date in dates]

    # ── 可用性 ─────────────────────────────────────────────────────────
    def available(self) -> bool:
        return any(path.exists() for path in self.db_paths())

    def dataset_status(self, table: str = "intraday_order_snapshots") -> str:
        """文件 → 表 → 行三级状态，供调用方区分「未就绪」与「确实 0 行」。

        跨文件统计：任一文件有该交易日的行即 ``ok``；所有存在的文件都有表但
        没有该交易日的行才是 ``empty``。
        返回 ``missing_file`` / ``unreadable`` / ``missing_table`` / ``empty`` / ``ok``。
        """
        if table not in TABLE_COLUMNS:
            raise ValueError(f"unknown intraday table: {table}")
        date_column = _DATE_COLUMNS.get(table)
        any_file = readable = table_found = False
        count = 0
        for path in self.db_paths():
            if not path.exists():
                continue
            any_file = True
            conn = self._connect(path)
            if conn is None:
                continue
            readable = True
            try:
                found = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                    (table,),
                ).fetchone()
                if found is None:
                    continue
                table_found = True
                if date_column:
                    count += conn.execute(
                        f"SELECT COUNT(*) FROM {table} WHERE {date_column} = ?",
                        (self.trade_date,),
                    ).fetchone()[0]
                else:
                    count += conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            except sqlite3.Error:
                logger.warning(
                    "intraday reader status query failed: %s", path, exc_info=True
                )
                continue
            finally:
                conn.close()
        if not any_file:
            return "missing_file"
        if not readable:
            return "unreadable"
        if not table_found:
            return "missing_table"
        return "ok" if count else "empty"

    def _connect(self, path: Path | None = None) -> sqlite3.Connection | None:
        target = path or self.db_path
        if not target.exists():
            return None
        try:
            # 与 data_access/storage/connection.py 一致：Windows 盘符/空格/中文/# 必须 URI 转义
            uri = "file:" + pathname2url(str(target)) + "?mode=ro"
            conn = sqlite3.connect(uri, uri=True, timeout=2.0)
        except sqlite3.Error:
            logger.warning("intraday reader open failed: %s", target, exc_info=True)
            return None
        conn.row_factory = sqlite3.Row
        return conn

    def _query(
        self,
        table: str,
        *,
        where: str = "",
        params: tuple[Any, ...] = (),
        order_by: str = "",
    ) -> list[dict[str, Any]]:
        """在 D/D+1 两个文件中查询同一张表并合并（不跨表）。"""
        if table not in TABLE_COLUMNS:
            raise ValueError(f"unknown intraday table: {table}")
        columns = ", ".join(TABLE_COLUMNS[table])
        sql = f"SELECT {columns} FROM {table}"
        if where:
            sql += f" WHERE {where}"
        if order_by:
            sql += f" ORDER BY {order_by}"
        rows: list[dict[str, Any]] = []
        for path in self.db_paths():
            conn = self._connect(path)
            if conn is None:
                continue
            try:
                rows.extend(dict(row) for row in conn.execute(sql, params))
            except sqlite3.Error:
                logger.warning(
                    "intraday reader query failed: %s (%s)", path, table, exc_info=True
                )
                continue
            finally:
                conn.close()
        return rows

    def _rows(self, table: str, order_by: str = "") -> list[dict[str, Any]]:
        """无日期过滤的全表读取（保留给契约核对与未知表校验）。"""
        return self._query(table, order_by=order_by)

    # ── 数据集（列序与契约 TABLE_COLUMNS 一致） ────────────────────────
    def read_order_intents(self) -> list[dict[str, Any]]:
        rows = self._rows("order_intent")
        rows = _dedupe(
            rows,
            key=lambda row: (
                _text(row.get("order_key")),
                _text(row.get("valid_from")),
                _text(row.get("export_ts")),
            ),
            prefer=lambda row: (_text(row.get("valid_from")), _text(row.get("export_ts"))),
        )
        return sorted(rows, key=lambda row: (_text(row.get("order_key")), _text(row.get("valid_from"))))

    def read_snapshot_t0(self) -> list[dict[str, Any]]:
        rows = self._query("snapshot_t0", where="trade_date = ?", params=(self.trade_date,))
        rows = _dedupe(
            rows,
            key=lambda row: (_text(row.get("equ_ticker")), _text(row.get("trade_date"))),
            prefer=lambda row: (_text(row.get("last_bar_time")), _number(row.get("volume"))),
        )
        return sorted(rows, key=lambda row: _text(row.get("equ_ticker")))

    def read_order_snapshots(self) -> list[dict[str, Any]]:
        """订单级快照（v2，CostView 当日临时简报）；跨文件取最新一版。"""
        rows = self._query(
            "intraday_order_snapshots", where="trade_date = ?", params=(self.trade_date,),
        )
        rows = _dedupe(
            rows,
            key=lambda row: (row.get("sequence"), _text(row.get("trade_date"))),
            prefer=lambda row: (_text(row.get("updated_at")), _text(row.get("collected_at"))),
        )
        return sorted(rows, key=lambda row: row.get("sequence") or 0)

    def read_intraday_fills(self) -> list[dict[str, Any]]:
        """J1 清洗后成交投影；按 Fill 业务键跨文件去重（保留最新 ingested_at）。"""
        rows = self._query(
            "intraday_fills",
            where="order_as_of_date = ?",
            params=(self.trade_date,),
        )
        rows = _dedupe(
            rows,
            key=lambda row: (
                _text(row.get("OrderId")),
                _text(row.get("RouteId")),
                _text(row.get("FillId")),
                _text(row.get("order_as_of_date")),
            ),
            prefer=lambda row: _text(row.get("ingested_at")),
        )
        return sorted(
            rows,
            key=lambda row: (
                _text(row.get("order_as_of_date")),
                _text(row.get("OrderId")),
                _text(row.get("RouteId")),
                _text(row.get("FillId")),
            ),
        )

    def read_raw_fills(self) -> list[dict[str, Any]]:
        """J1 原始成交载荷（v3）；只提供只读投影，promote 由管道负责。"""
        rows = self._query(
            "intraday_raw_fills",
            where="order_as_of_date = ?",
            params=(self.trade_date,),
        )
        rows = _dedupe(
            rows,
            key=lambda row: (
                _text(row.get("OrderId")),
                _text(row.get("RouteId")),
                _text(row.get("FillId")),
                _text(row.get("order_as_of_date")),
            ),
            prefer=lambda row: (
                _text(row.get("ingested_at")),
                _text(row.get("fetched_at")),
            ),
        )
        return sorted(
            rows,
            key=lambda row: (
                _text(row.get("source_date")),
                _text(row.get("OrderId")),
                _text(row.get("RouteId")),
                _text(row.get("FillId")),
            ),
        )

    def read_bars_window(
        self, equ_ticker: str, start: str, end: str
    ) -> list[dict[str, Any]]:
        """区间 bar 查询（057 DL-30）：按 ticker、交易日与时间窗过滤。

        时间戳为交易所本地 `HH:MM:SS`；区间左闭右开。显式过滤
        ``order_as_of_date``——D+1 文件里可能同时有 D 与 D+1 的 bar，不按交易日
        过滤会把前一日同时段数据混进来。文件/表缺失返回空。
        """
        rows = self._query(
            "bars_10s_t0",
            where=(
                "equ_ticker = ? AND order_as_of_date = ? AND mkt_timestamp >= ? "
                "AND mkt_timestamp < ? AND (bar_state IS NULL OR bar_state = ?)"
            ),
            params=(equ_ticker, self.trade_date, start, end, BAR_STATE_FINAL),
        )
        rows = _dedupe(
            rows,
            key=lambda row: (
                _text(row.get("equ_ticker")),
                _text(row.get("order_as_of_date")),
                _text(row.get("mkt_timestamp")),
            ),
            prefer=lambda row: (
                # final 优先于 legacy NULL / forming；同时间戳多来源时 J3 实时优先于 J2 全市场。
                1 if row.get("bar_state") == BAR_STATE_FINAL else 0,
                1 if _text(row.get("source")) in J3_BAR_SOURCES else 0,
                _text(row.get("as_of")),
                _text(row.get("watermark")),
            ),
        )
        return sorted(rows, key=lambda row: _text(row.get("mkt_timestamp")))

    # ── 新鲜度 ─────────────────────────────────────────────────────────
    def _read_manifest_payload(self, path: Path) -> dict | None:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        return payload if isinstance(payload, dict) else None

    def _build_manifest(self, payload: dict) -> IntradayManifest:
        datasets = [_dataset_status(entry) for entry in payload.get("datasets") or []]
        return IntradayManifest(
            manifest_version=str(payload.get("manifest_version", "")),
            generated_at=str(payload.get("generated_at", "")),
            trade_date=str(payload.get("trade_date", self.trade_date)),
            datasets=datasets,
        )

    def load_manifest(self) -> IntradayManifest | None:
        """按查询交易日加载：优先当日 sidecar；fallback latest 仅当 trade_date 匹配。"""
        sidecar = self._read_manifest_payload(self.daily_manifest_path)
        if sidecar is not None:
            payload_date = str(sidecar.get("trade_date") or self.trade_date)
            if payload_date == self.trade_date:
                return self._build_manifest(sidecar)
        latest = self._read_manifest_payload(self.manifest_path)
        if latest is None:
            return None
        if str(latest.get("trade_date") or "") != self.trade_date:
            return None
        return self._build_manifest(latest)

    def load_latest_manifest(self) -> IntradayManifest | None:
        """读取固定 latest manifest（不按查询日过滤；供全局新鲜度探测）。"""
        payload = self._read_manifest_payload(self.manifest_path)
        return self._build_manifest(payload) if payload is not None else None

    def freshness(self, now: datetime | None = None) -> list[DataFreshness]:
        """各数据集滞后分钟数；as_of 无法解析记 -1.0（显式未知，不填 0）。"""
        manifest = self.load_manifest()
        if manifest is None:
            return []
        reference = now or _utcnow()
        out: list[DataFreshness] = []
        for entry in manifest.datasets:
            as_of = _parse_iso(entry.as_of)
            lag = round((reference - as_of).total_seconds() / 60.0, 1) if as_of else -1.0
            out.append(DataFreshness(
                dataset=entry.dataset, as_of=entry.as_of, lag_minutes=lag,
                market=entry.market, trade_date=entry.trade_date,
            ))
        return out


__all__ = ["IntradayStoreReader"]
