"""盘中库（intraday store）契约（057 DL-06）——纯数据，无 IO。

Ownership: platform_data 发布；Consumers: EMSXDataPipeline（唯一写入方，DL-07/08/09
按其仓库规范实施）、EMSXView 各模块（DL-07 就绪后经 data_access 只读适配器读）。

本契约是父计划 §4.0「联合开发流程」的「契约先行」产物：盘中库的分文件方式、
表名/列名、manifest 结构、provisional 语义与读侧路由规则在此冻结；管道侧 DDL
与之对齐并经 SchemaDriftGuard 校验（未登记漂移会在管道启动前阻断日更）。

注意：勿与既有 intraday_contracts.py（日内特征契约，MarketView 盘中钻取）混淆——
本文件管「盘中库存储结构」，彼文件管「日内特征查询结果」。
"""

from __future__ import annotations

from dataclasses import dataclass, field

# 契约版本：表结构/规则变更时升版（两仓同步）
# v3（2026-12-10）：新增 intraday_raw_fills 与 10 秒 bar 状态列，支撑盘后 promote
INTRADAY_STORE_VERSION = "intraday-store-v3"

# ── 库文件与清单（父计划 §4.0 冻结条款） ──────────────────────────────────────
INTRADAY_DIR_NAME = "intraday"
INTRADAY_DB_FILE_TEMPLATE = "intraday_YYYYMMDD.db"  # 按交易日分文件
INTRADAY_MANIFEST_FILE_NAME = "intraday_manifest.json"  # 原子写（最新）
# 按交易日 sidecar（优先读取；跨日不串 manifest；随保留期清理）
INTRADAY_MANIFEST_DAILY_FILE_TEMPLATE = "intraday_manifest_{trade_date}.json"

# 保留期：期满整文件清理（WRITE 层禁止 DELETE，不在库内删行；ADR-0023 记录调整条件）
INTRADAY_RETENTION_DAYS = 30

# 读侧路由与守恒审计规则（父计划 §4.0 冻结条款）
READ_ROUTE_RULE = "formal-first"  # 正式库已有该日就用正式数据，否则用盘中库
CONSERVATION_AUDIT_RULE = "diff-to-audit"  # 临时与正式差异进守恒审计（沿用已解释缺口机制）

# 10 秒 bar 状态：当前桶仍可更新，窗口结束加宽限后转 final，仅 final 可 promote
BAR_STATE_FORMING = "forming"
BAR_STATE_FINAL = "final"
# promote 写入正式库时标注的审计来源，禁止与批量拉取来源混淆
BAR_PROMOTE_SOURCE = "intraday-bar-request-v1"
RAW_FILL_PROMOTE_SOURCE = "intraday-getfills-v1"

# 8 张表名（v1 六张 + v2 订单级快照 + v3 原始成交；管道侧 DDL 逐字一致）
INTRADAY_TABLES: tuple[str, ...] = (
    "intraday_fills",
    "blotter_snapshots",
    "order_intent",
    "route_params_snapshot",
    "bars_10s_t0",
    "snapshot_t0",
    "intraday_order_snapshots",
    "intraday_raw_fills",
)

# 每张表的列名清单（管道侧 DDL 与之对齐；SchemaDriftGuard 校验基准）
TABLE_COLUMNS: dict[str, tuple[str, ...]] = {
    # J1：GetFills 增量经 S2 清洗 + S3 10 秒聚合产物（processed_fills 列子集）
    "intraday_fills": (
        "OrderId", "RouteId", "FillId", "order_as_of_date",
        "exchange_exec_time", "route_as_of_time",
        "Broker", "StrategyType", "algo", "Exchange", "equ_ticker", "Side",
        "FillShares", "FillPrice", "Amount", "Currency",
        "source_run_id", "ingested_at",
    ),
    # J1：EMSX 导出入库（每份导出 = 一条 snapshot 行；raw_row 留原文 JSON）
    "blotter_snapshots": (
        "export_ts", "file_name", "order_key",
        "code", "exch_code", "name", "side", "qty", "ccy", "status",
        "fill_qty", "pct_filled", "brkr_code", "create_time", "pm_note",
        "raw_row", "file_mtime",
    ),
    # J1：意图入库（DL-01 OrderIntent 契约的入库形态）
    "order_intent": (
        "order_key", "benchmark", "close_pct", "raw_note",
        "intent_source", "valid_from", "export_ts", "unmatched_reason",
        "mapping_version",
    ),
    # J1：运营库采集的路由参数时点快照
    "route_params_snapshot": (
        "order_id", "route_id", "sequence",
        "broker", "strategy_type", "algo", "param_json", "as_of",
    ),
    # J2/J3：同源 10 秒 bar（forming 可更新，final 才可 promote 到 raw_bdib）
    "bars_10s_t0": (
        "equ_ticker", "order_as_of_date", "mkt_timestamp",
        "open", "high", "low", "close", "volume", "num_trds", "value",
        "source", "bar_state", "as_of", "watermark",
    ),
    # J2：当日快照（与 DL-09 bdib_market_snapshot 同函数产出，临时）
    "snapshot_t0": (
        "equ_ticker", "trade_date",
        "first_bar_time", "last_bar_time",
        "open", "high", "low", "close", "vwap", "volume", "value",
        "gap", "adv_ratio",
    ),
    # J1（v2）：运营库订单投影的订单级快照——CostView 当日临时简报的数据源。
    # 只存原始字段（订单量/成交量/到达价/成交均价/汇率/ADV），bps 与完成率由读侧按
    # 既有口径计算，避免两仓各写一套派生逻辑。
    "intraday_order_snapshots": (
        "sequence", "trade_date", "trader", "symbol", "exchange", "side", "currency",
        "status", "quantity", "filled_shares", "remaining_shares",
        "avg_price", "arrival_price", "notional_usd", "fx_rate",
        "broker", "strategy_type", "adv_5d",
        "route_count", "updated_at", "collected_at",
    ),
    # J1（v3）：GetFills 原始载荷 + 审计字段；盘后按 FillFetch 既有顺序 promote 到 raw_fills。
    # 33 列与正式 raw_fills 对齐，另加批次哈希、运行 id 与隔离原因，避免把清洗投影当原始层。
    "intraday_raw_fills": (
        "OrderId", "Account", "SecurityName", "Ticker", "Exchange", "Currency", "Side",
        "Amount", "NyOrderCreateAsOfDateTime", "Type", "LimitPrice", "Broker", "StopPrice",
        "StrategyType", "TraderName", "TraderUuid", "RouteId", "NyTranCreateAsOfDateTime",
        "RouteShares", "FillId", "ExecType", "DateTimeOfFill", "FillPrice", "FillShares",
        "LastCapacity", "LastMarket", "Liquidity", "LocalExchangeSymbol",
        "source_date", "fetched_at", "ingested_at", "order_as_of_date", "exchange_exec_time",
        "data_hash", "source_run_id", "quarantine_reason",
    ),
}


@dataclass(frozen=True)
class IntradayDatasetStatus:
    """manifest 每数据集条目（与管道 freshness SLA 同口径）。"""

    dataset: str
    as_of: str
    watermark: str
    row_count: int
    status: str
    last_error: str | None = None
    market: str = ""
    trade_date: str = ""


@dataclass(frozen=True)
class IntradayManifest:
    """新鲜度清单（原子写；读侧据此判定盘中库可用性与滞后）。"""

    manifest_version: str
    generated_at: str
    trade_date: str
    datasets: list[IntradayDatasetStatus] = field(default_factory=list)


@dataclass(frozen=True)
class DataFreshness:
    """读侧新鲜度可见性契约（父计划 §4.1 输出契约预留项）。"""

    dataset: str
    as_of: str
    lag_minutes: float
    market: str = ""
    trade_date: str = ""
