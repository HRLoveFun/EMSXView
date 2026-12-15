# EMSX Logical Data Domain

> L2 | 权威：逻辑数据域划分、数据所有权边界、只读访问通道、库表常量归属、存储规模与选型 | 不权威：降级行为（见 `docs/ops/service-management.md`「降级路径」）、管道侧写入实现（独立仓库 EMSXDataPipeline）

> Boundary definition for shared platform data
> Last updated: 2026-09-11 (v3.4 — 移除 `tca_fallback.py`/不存在契约文件/`repositories.py` 等过时引用，与实际代码对齐)
>
> **重要**: 本文档与实际代码的偏差见 [ADR-0013](adr/0013-platform-data-adapter-current-state.md)。

---

## Purpose

This document defines the repository's logical data domain.

The goal is not to force every workload into one database or one package. The goal is to make ownership, access paths, and integration contracts explicit.

---

## Principles

1. One logical data domain does not imply one physical database.
2. ExecutionView owns operational state.
3. CostView owns algorithm evaluation and analytical concerns.
4. Data acquisition, processing, and storage is an independent infrastructural subdomain, separate from any single analytical workload.
5. Cross-domain access should go through adapters or documented services.
6. Storage decisions must follow workload shape, not diagram aesthetics.

---

## Data subdomains

### 1. ExecutionView operational state

Examples:

- live order projections
- live route projections
- operational audit events
- persistence for restart and warm-start

Primary code surfaces:

- `backend/api/db.py`
- `backend/api/service_provider.py`
- `backend/api/repositories/`
- `backend/api/models/`

Cross-module adapter:

- `platform_data.adapters.HandoffExchangeAdapter` / `get_shared_handoff_exchange()` — ExecutionView ↔ CostView ↔ MarketView 交接
- ExecutionView 持久化走 `backend/api` 自身的 `RepositoryProvider`（`ENABLE_DB_PERSISTENCE` gate），不通过 platform_data`

### 2. Data platform — acquisition, processing, and storage (independent subsystem)

> Data ingestion, cleaning, enrichment, metrics computation, and pipeline orchestration.
> This subdomain is owned by an independent Data Platform subsystem, **not** by CostView.

Examples:

- raw fills ingestion, deduplication, and enrichment
- fill cleaning and processing pipeline
- BDIB bar acquisition and storage
- daily summary metrics computation
- FX rate persistence（`fill_bdib.db` 的 `fx_rates` 表，币种 × 交易日汇率唯一真相源；S5 查表优先、成功拉取落表、失败/暂停按 ≤目标日期 有界回退；仓储 `storage/repositories/fx_rates.py`，回填脚本 `scripts/ops/backfill_fx_rates.py`）
- pipeline orchestration and migration management
- index constituent pools (`index_constituent.db`: `index_definition` + daily `index_constituent` snapshots; MarketView consumes read-only)
- data quality monitoring

Primary code surfaces (current):

> **010-extract-pipeline 后**：下列写入侧包（`acquisition/`、`ingestion/`、`orchestration/` 等）已随数据管道迁往独立仓库 EMSXDataPipeline；本仓库只保留**只读消费面** `data_access/`，禁止 `import DataPipeline.*`。以下路径仅作历史沿革说明，仓库内无对应文件；需要引用时请用本仓库路径：
>
> | 独立仓库（`EMSXDataPipeline`） | 本仓库只读对应物 |
> |---|---|
> | `DataPipeline/config.py` | [`data_access/config.py`](../../data_access/config.py) |
> | `DataPipeline/storage/connection.py` | [`data_access/storage/connection.py`](../../data_access/storage/connection.py) |
> | `DataPipeline/storage/repositories/` | [`data_access/storage/repositories/`](../../data_access/storage/repositories/) |
> | `DataPipeline/storage/schema/` | [`data_access/storage/schema/`](../../data_access/storage/schema/) |
> | `DataPipeline/common/exchange_tz.py` | [`data_access/common/exchange_tz.py`](../../data_access/common/exchange_tz.py) |

- `DataPipeline/acquisition/` — BDIB market bar acquisition（仓库外）
- `DataPipeline/ingestion/` — fill and market data ingestion（仓库外）
- `DataPipeline/processing/` — cleaning, enrichment, aggregation, metrics（仓库外；本仓库不再保留读侧裁剪副本，清洗/派生全部由该仓库负责）
- `DataPipeline/storage/` — connection management, repositories, legacy DB facades（仓库外；只读裁剪见 `data_access/storage/`）
- `DataPipeline/orchestration/` — pipeline and migration management（仓库外）
- `DataPipeline/common/` — shared configuration (ProcessingConfig, schema, exchange_tz, mapping)（仓库外；读侧裁剪见 `data_access/common/`）

Legacy surfaces (all migrated — original files deleted from `CostView/src/`):

- ✅ `fill_fetch.py` → `DataPipeline/ingestion/fill_fetch.py` (SQLAlchemy replaced with ConnectionManager)
- ✅ `fill_ingestion.py` → `DataPipeline/ingestion/fill_ingestion.py`
- ✅ `fill_cleaner.py` → `DataPipeline/processing/fill_cleaner.py`
- ✅ `fill_processor.py` → `DataPipeline/processing/fill_processor.py`
- ✅ `fill_aggregator.py` → `DataPipeline/processing/fill_aggregator.py`
- ✅ `fill_bdib_integrated.py` → `DataPipeline/processing/fill_bdib_integrated.py`
- ✅ `bdib_fetcher.py` → `DataPipeline/acquisition/bdib_fetcher.py`
- ✅ `daily_metrics_calculator.py` → `DataPipeline/processing/daily_metrics_calculator.py`
- ✅ `pipeline.py` → `DataPipeline/orchestration/pipeline.py`
- ✅ `raw_fills_db.py` → `DataPipeline/storage/raw_fills_db.py`
- ✅ `raw_bdib_db.py` → `DataPipeline/storage/raw_bdib_db.py`
- ✅ `fill_bdib_db.py` → `DataPipeline/storage/fill_bdib_db.py`
- ✅ `processed_raw_bdib_db.py` → `DataPipeline/storage/processed_raw_bdib_db.py`
- ✅ `processed_fills_db/` → `DataPipeline/storage/processed_fills_db/`
- ✅ `CostView/src/db/connection.py` → `DataPipeline/storage/connection.py`
- ✅ `CostView/src/db/repositories/` → `DataPipeline/storage/repositories/`
- ✅ `CostView/src/db/schema/` → `DataPipeline/storage/schema/`
- ✅ `CostView/src/db/protocols.py` → `DataPipeline/storage/protocols.py`
- ✅ `CostView/src/db/dto.py` → `DataPipeline/storage/dto.py`
- ✅ `processing_config.py` → `DataPipeline/common/processing_config.py`
- ✅ `exchange_tz.py` → `DataPipeline/common/exchange_tz.py`
- ✅ `mapping.py` → `DataPipeline/common/mapping.py`
- ✅ `outdated_tickers.py` → `DataPipeline/common/outdated_tickers.py`
- ✅ `schema.py` → `DataPipeline/common/schema.py`
- ✅ `emsx_client.py` → `DataPipeline/acquisition/emsx_client.py`
- ✅ `order_label.py` → `DataPipeline/processing/order_label.py`
- ✅ `validate_raw_fills.py` → `DataPipeline/processing/validate_raw_fills.py`
- 🗑️ `tca_query_service.py.bak` — deleted (leftover backup file)

Cross-module entry:

- 配置桥接经 `platform_data.config_bridge`（`register_config_impl` / `get_config`）暴露；原 `platform_data.pipeline_jobs`（`trigger_pipeline` / `get_job`）已随 010-extract-pipeline 移除，管道触发改由独立仓库 Runner（`POST /run`、`GET /status`）提供
- `DataPlatformIngestionAdapter` 与 `build_platform_data_access()` 尚未实现（规划中，见 [ADR-0013](adr/0013-platform-data-adapter-current-state.md)）

### 3. CostView — algorithm evaluation and analytics (refocused)

> CostView loads algorithm evaluation models, invokes data from the Data Platform,
> and produces evaluation results. It no longer owns data acquisition or processing.

Examples:

- algorithm evaluation model registry and lifecycle
- model-driven TCA and scorecard computation
- route-level benchmark evaluation
- price/volume dynamics series
- regime distribution and classification
- analytical warning states
- evaluation output reporting

Primary code surfaces (actual, 2026-08):

- `CostView/src/tca_query_service.py` — TCA and scorecard query（读取 `tca_route_summary` 汇总表）
- `CostView/src/tca_query_builder.py` — TCA 查询构建器（库/表缺失 → 降级空结果，009）
- `CostView/src/tca_cache.py` / `tca_utils.py` — 查询缓存（Redis，连接失败降级直查）/ 工具
  （注：原 `tca_fallback.py` 已删除，降级逻辑内置于各查询层，见 [`docs/ops/service-management.md`](../ops/service-management.md)「降级路径」）
- `CostView/src/monitoring/` — BDIB 健康度、指标覆盖率、报告聚合（`bdib_health.py`, `metric_coverage.py`, `report_aggregator.py`, `report_dims.py`, `anomaly_query.py`, `tca_report_html.py`, `time_range.py`）
- `CostView/src/query_cli.py` / `__main__.py` — QueryEngine 编程接口 / CLI 命令行入口（`python -m CostView.src`，退出码 0/2/3）
- `CostView/api/routers/costview.py` + `monitoring.py` — 独立服务 API surface（6 + 5 端点）
- `backend/api/routers/costview.py` — 数据管道 Runner 鉴权代理（`/api/tca/runner/run` / `status`）

> 注：`evaluation/`、`models/`、`attribution/`、`regime/`、`db/repositories/regime.py` 为历史规划路径，当前不存在；原规划中的 `execution_history_service.py` 从未接线，已于 2026-08-26 移除——执行历史读取由 `CostView/src/tca_query_builder.py` 直接 SQL JOIN `route_registry` 提供。

Cross-module adapters (actual):

- `platform_data.adapters.get_tca_query_service()` — TCA / scorecard 查询工厂
- `platform_data.adapters.register_tca_service_impl()` — TCA 实现注入
- `platform_data.adapters.MarketReferenceDataAdapter` — 市场快照（BDIB / 日内特征）
- `build_platform_data_access()` / `PlatformDataAccess` 未实现（规划中，见 [ADR-0013](adr/0013-platform-data-adapter-current-state.md)）

### 4. MarketView — market trend context

MarketView 是市场走势视图，**只读消费**市场参考数据（BDIB、日度汇总 `bdib_daily_summary`/`bdib_market_snapshot`、盘中库）与意图数据（EMSX 导出 / `order_intent`），用于股票池检查、意图覆盖、执行难度与预期成本提示。

- 观察轴：标的 × 交易日；不拥有任何持久化数据，不写库。
- 不碰下单路径：只做提示性候选与 handoff，订单/路由动作归 ExecutionView。
- 市场参考数据的 owner 仍是 Data Platform 子域，MarketView 经 `platform_data` 适配器读取。

---

## Contract layer

Cross-module data contracts are defined in `platform_data/contracts/`. This is the **only legal source** for data types and constants that cross module boundaries (ExecutionView ↔ CostView ↔ MarketView).

Current contracts (actual files, verified 2026-09-11):

- `platform_data/contracts/handoff_contracts.py` — handoff 元数据与载荷 schema
- `platform_data/contracts/execution_contracts.py` — ExecutionView 数据契约（`ExecutionHistoryFillRow` 等）
- `platform_data/contracts/tca_contracts.py` — TCA 契约（`SCORECARD_COHORTS` tuple）
- `platform_data/contracts/market_contracts.py` — market snapshot 契约
- `platform_data/contracts/intraday_contracts.py` — intraday feature 契约（bucket 选项/上限）
- `platform_data/contracts/db_constants.py` / `protocols.py` / `tca_service_protocol.py` / `boundary_registry.py` — 库常量、接口协议、边界注册

> 历史说明：v3.3 及之前列出的 `fill_contracts.py`（内容并入 `tca_contracts.py`）、`market_data_contracts.py`、`regime_contracts.py`、`data_platform_contracts.py`（`IngestionConfig`/`PipelineState`/`IngestionResult` 已随 010-extract-pipeline 移除）、`evaluation_contracts.py` 均已不存在。

Rule: Consumers import from `platform_data.contracts`, not from `CostView.src.*` directly.

---

## Adapter entry

> **v3.3 更新 (2026-06-03)**：实际代码与 v3.2 描述存在显著偏差。详见 [ADR-0013](adr/0013-platform-data-adapter-current-state.md)。
>
> 实际入口（按符号直接 import，无统一 PlatformDataAccess）：

The shared code entry is:

- `platform_data/__init__.py`
- `platform_data/adapters/` （子包，`__init__.py` re-export 适配器与工厂；2026-09-16 收敛后不再 re-export 契约类型/私有符号）
  - `handoff.py` — `HandoffExchangeAdapter` + `get_shared_handoff_exchange()`
  - `market.py` — `MarketReferenceDataAdapter`
  - `redis_handoff.py` — `RedisHandoffExchangeAdapter`
  - `tca_bridge.py` — `get_tca_query_service()`, `register_tca_service_impl()`
- `platform_data/contracts/`
- `platform_data/config_bridge.py` / `config.py` / `regime_query.py`

> 注：v3.3 列出的 `platform_data/repositories.py` 已不存在（2026-09-11 核实）。

#### 实际存在的适配器（2026-06-03）

| 适配器 / 函数 | 角色 | 所有者 | 消费方 |
|---|---|---|---|
| `HandoffExchangeAdapter` | 跨模块 handoff 交换（in-memory） | platform_data | 全部模块 |
| `RedisHandoffExchangeAdapter` | 跨模块 handoff 交换（Redis 微服务模式） | platform_data | 全部模块 |
| `get_shared_handoff_exchange()` | handoff 单例工厂（按 `EMSXVIEW_HANDOFF_BACKEND` 选后端） | platform_data | 全部模块 |
| `MarketReferenceDataAdapter` | 市场快照与日内特征 | Data Platform | MarketView / CostView |
| `get_tca_query_service()` | TCA 查询服务工厂 | platform_data | 业务模块 |
| `register_tca_service_impl(impl)` | TCA 实现注入 | platform_data | CostView / 启动钩子 |

#### 历史规划（不排期，YAGNI）

> 下列条目来自 v3.2 描述，当前**不排期**。如出现明确需求，按 `module-onboarding.md` §B 新增；不设统一 PlatformDataAccess / 工厂。

- `ExecutionOperationalDataAdapter` — live execution state (owner: ExecutionView)
- `CostViewAnalyticsAdapter` — TCA and scorecard reports (owner: CostView) — 当前通过 `get_tca_query_service()` 间接获得
- `CostViewDatabaseAdapter` — read-only database queries via `DatabaseFacade` (owner: CostView)
- `ExecutionHistoryAdapter` — fill/order/route history (owner: Data Platform, consumed by CostView) — 契约类型已存在 `platform_data.contracts.execution_contracts`
- `DataPlatformIngestionAdapter` — ingestion trigger and pipeline status
- `PlatformDataAccess` — 不设统一入口（YAGNI）
- `AlgorithmEvaluationAdapter` — model-driven evaluation output

新增适配器需走 [module-onboarding.md §B](module-onboarding.md) 流程。

#### 使用示例

```python
# 当前实际用法
from platform_data import (
    HandoffExchangeAdapter,
    get_shared_handoff_exchange,
    get_tca_query_service,
)
from platform_data.contracts.execution_contracts import ExecutionHistoryFillRow

# 取得 handoff 适配器
handoff = get_shared_handoff_exchange()
recommendations = handoff.list_cost_to_execution(limit=20)

# 取得 TCA 服务
tca = get_tca_query_service()
report = tca.build_tca_report(filters)
```

---

## Current ownership boundary

ExecutionView may read or persist operational state through its provider-backed adapter.

CostView may build analytical reports and evaluation outputs through its analytics adapter.
CostView loads algorithm evaluation models and processes data sourced from the Data Platform;
it does **not** own data ingestion, cleaning, or storage infrastructure.

Data Platform owns all data acquisition, processing, and storage surfaces.
It exposes data through canonical adapters for consumption by CostView, MarketView,
and ExecutionView. No analytical workload should bypass the Data Platform to
access raw storage.

ExecutionView should not treat CostView internals as its default persistence layer.

CostView should not treat ExecutionView's operational projection store as its analytical warehouse.

Data Platform should not embed domain-specific analytical logic — its responsibility
ends at clean, well-structured data delivery.

---

## Read-only access channel（本仓库的取数纪律）

本仓库是**只读消费者**，取数只经一条通道：

- 入口：`data_access.config.Config` + `data_access.storage.ConnectionManager`（仅 READ tier；WRITE / admin 请求被拒绝）。
- 数据根解析优先级：`${EMSXVIEW_DATA_DIR}` 环境变量（空串视为未设置）> `Config.DEFAULT_DATA_DIR`（`~/emsx_data`，与上游 DataPipeline 默认值一致）；未显式设置且默认目录不存在时启动仅告警不阻断。
- 库/表常量全部在 `data_access/config.py`；与他仓共享的数据契约由契约测试锁定（`backend/api/tests/boundaries/`）。
- **永不写入**：数据更新与维护由独立仓库 EMSXDataPipeline 独占（触发链见 [`docs/schema-contract.md`](../schema-contract.md) §3.2）；本仓库禁止 `import DataPipeline.*`。
- 降级语义（缺库 → 空结果而非静默补数）见 [`docs/ops/service-management.md`](../ops/service-management.md)「降级路径」；库文件实测规模见本文「Storage scale & selection」。

### 时区口径（跨模块统一）

**唯一映射源**：上游 `EMSXDataPipeline/DataPipeline/common/exchange_tz.py`
（静态 `EXCHANGE_TIMEZONE` + 运行时覆盖文件）；本仓
`data_access/common/exchange_tz.py` 是只读镜像。两者由
`backend/api/tests/test_exchange_tz_mirror.py` 锁定一致；交易所会话注册表
`platform_data/contracts/exchange_session_contracts.py` 的 `timezone` 必须与
同一映射一致（`test_exchange_session_registry.py`）。新增模块一律用
`get_exchange_timezone()` 或会话注册表，不得硬编码偏移量。

| 时间字段 | 口径 | 处理 |
| --- | --- | --- |
| EMSX `routeCreateTime` / 订单 `createdAt` / `timeStamp` / `lastFillTime` | **终端/服务器本地**（当前 HKT）**当日秒数** | Route Speed 按服务器本地时区构造 epoch；不得当交易所本地 HHMMSS |
| `strategyStartTime` / `strategyEndTime` | **交易所本地** `HH:MM` | 用 `get_exchange_timezone(exchange)` 换成 epoch 后与 route 创建比较 |
| `bars_10s_t0.mkt_timestamp` / `snapshot_t0` / BDIB bar | **交易所本地** `HH:MM:SS` | J2 本身为交易所本地；J3 `IntradayBarRequest` 返回 GMT，写入前按 ticker 后缀映射交易所本地（上游 019） |
| EMSX `DateTimeOfFill` | **纽约时间** | 上游按 `exchange_tz` 转交易所本地后写入 raw/processed fills |
| 每日确认「当日」 | `Asia/Hong_Kong` | A09 业务决策，不是交易所时区；与市场时间无关 |
| `tca_cache` 的 NY 时区 | 特定 NY 时间源 | 不是通用市场时区；新代码不要复用 |

> 跨仓变更顺序：先改上游静态映射/覆盖机制 → 下游镜像同步 → 跑
> `test_exchange_tz_mirror.py` 与会话注册表测试；禁止只在单侧加映射。

### 盘中库（intraday store）读写归属与消费方

盘中库 `intraday_YYYYMMDD.db` 由 EMSXDataPipeline 唯一写入，本仓经
`data_access/storage/intraday_store_reader.py` 只读。文件名按**写入日**生成，
同一 `trade_date` 的数据可能分布在 D 与 D+1 两个文件（亚洲时段在 D、美/欧时段在
D+1），读适配器已按交易日期合并两个文件并按业务键去重（232）。

| 表 | 本仓消费方 | 归属/说明 |
| --- | --- | --- |
| `bars_10s_t0` | `backend/api/services/interval_series.py`（DL-30，仅 `final`） | 盘中 10 秒 bar；promote 到正式库由管道负责 |
| `intraday_order_snapshots` | `CostView/src/execution_brief.py` | 运营库订单投影的当日快照 |
| `order_intent` | `MarketView/routers/pretrade.py` | EMSX 导出意图入库 |
| `snapshot_t0` | `MarketView/routers/pretrade.py` 仅做存在性判断 | 值读取暂无消费方，保留给 DL-09 对照 |
| `intraday_fills` | 本仓无消费方 | 管道 J1 清洗投影/promote 内部使用；读适配器提供 `read_intraday_fills()` 供审计 |
| `intraday_raw_fills` | 本仓无消费方 | 管道 v3 原始成交载荷，盘后 promote 到 `raw_fills`；读适配器提供 `read_raw_fills()` 供审计 |
| `route_params_snapshot` | 本仓无消费方 | 管道采集的路由参数时点快照；Route Speed 的 cap/窗口兜底改用执行侧运营库 `route_strategy_params`（232），不依赖本表 |
| `blotter_snapshots` | 本仓无消费方 | MarketView 导出解析仍走 Excel；待其改读表后再接线 |

### 实时通道（013 网关，默认关闭）

`//blp/mktdata` 与 `//blp/refdata` 计划收编到上游网关（设计见上游 `EMSXDataPipeline/docs/spec/013-bloomberg-gateway.md`，`on` 接线见上游 `015-gateway-on-mode-wiring.md`）。**客户端、shadow 比对与 `on` 消费方均已就绪，默认仍 `off`（纯直连）**：

- 客户端：`backend/api/services/gateway_client.py`——本仓唯一网关出口，只做传输、解包与降级判定，不做业务映射；WS `snapshot`/`tick` 帧在 `parse_stream_message()` 内解码为 `TickerQuote`，缺 `recv_ts` 时用帧 `ts` 补齐；`refdata_detailed()` 保留 `source`/`degraded`；
- 契约镜像：`platform_data/contracts/gateway_schema.json`（上游 schema 逐字节镜像）+ `gateway_contracts.py`（Python 投影），由 `backend/api/tests/test_gateway_contract_mirror.py` 锁定；
- 影子比对：`EMSXVIEW_GATEWAY_MODE=shadow` 时 `MarketDataEnrichmentService` 启守护线程，每 30s 把直连采样集合镜像订阅到网关（`/quote` 只读订阅缓存，不镜像订阅会全是缺值），逐字段比对后按天写 `<EMSXVIEW_GATEWAY_SHADOW_DIR>/gateway_shadow_YYYYMMDD.jsonl`（默认 `<后端工作目录>/logs/gateway_shadow`）；网关重启后 `_meta.subscribed=false` 或 `/quote` 返回 2004 视为订阅账本已空，清空本地订阅记忆并在下一轮重订；`python -m services.gateway_shadow <jsonl...>` 出一致率报表；
- `on` 消费：`EMSXVIEW_GATEWAY_MODE=on` 时**不启动**直连 mktdata 事件泵（直连会话保留但不订阅），由 `services/gateway_mktdata.py::GatewayMktdataFeed` 在守护线程消费 WS——`snapshot`/`tick` 写五张缓存表、`status` 记 `dropped`、`heartbeat` 只刷新存活；断链指数退避 1s→30s，缓存冻结不清空，超过 60s 标记陈旧；订阅集合变化时重开 WS。FX/CRNCY/整手/permfail 四个 refdata 查询改走 `GET /refdata`，`PX_ROUND_LOT_SIZE` 缺席映射 `-1`，`degraded`/`source=stale` 透出；
- 开关：`EMSXVIEW_GATEWAY_MODE=off|shadow|on`，**当前默认 `off`（纯直连，行为不变）**；shadow / on 依赖上游 `emsx-gateway` 在 `:8101` 运行（`EMSXVIEW_GATEWAY_URL` 可改，`EMSXVIEW_GATEWAY_WS_URL` 缺省从前者派生、可显式覆盖）；
- 范围：只覆盖行情与参考数据；交易链路（`//blp/emapisvc` 下单/改单/撤单/订单订阅）**不经网关**，保持直连；
- 降级：网关不可用或熔断打开时，客户端抛 `GatewayUnavailable`，不得静默返回空数据。`on` 首轮**不自动回落**（上游 015 §7 Q1 裁决）：断链只冻结缓存并告警，由运维改 `EMSXVIEW_GATEWAY_MODE=off` 重启后端回滚（≤10s）。

---

## Extraction status

### Completed (2026-05-07)

1. ✅ **Extract Data Platform subdomain.** Created `DataPipeline/` package and migrated all data surfaces from `CostView/src/`:
   - Acquisition: `bdib_fetcher.py` → `DataPipeline/acquisition/`
   - Ingestion: `fill_fetch.py`, `fill_ingestion.py` → `DataPipeline/ingestion/`
   - Processing: `fill_cleaner.py`, `fill_processor.py`, `fill_aggregator.py`, `fill_bdib_integrated.py`, `daily_metrics_calculator.py` → `DataPipeline/processing/`
   - Storage: `connection.py`, `repositories/`, `schema/`, `protocols.py`, `dto.py`, `raw_fills_db.py`, `raw_bdib_db.py`, `fill_bdib_db.py`, `processed_raw_bdib_db.py`, `processed_fills_db/` → `DataPipeline/storage/`
   - Orchestration: `pipeline.py` → `DataPipeline/orchestration/`
   - Common: `processing_config.py`, `exchange_tz.py`, `mapping.py`, `outdated_tickers.py`, `schema.py` → `DataPipeline/common/`
2. ✅ **Added platform_data contract files:** `data_platform_contracts.py` (IngestionConfig, PipelineState, IngestionResult, PipelineStatus). `evaluation_contracts.py` deferred (YAGNI).
3. ✅ **Introduced new adapters:** `DataPlatformIngestionAdapter` in `platform_data/adapters.py`, integrated into `PlatformDataAccess.data_platform`.
   > 注（2026-09-11）：该适配器与 `PlatformDataAccess` 集成现已移除，当前状态见 [ADR-0013](adr/0013-platform-data-adapter-current-state.md)。
4. ⬜ **Build CostView evaluation layer** — deferred (out of scope for this extraction).
5. ✅ **Redirect internal imports.** All DataPipeline modules import from within DataPipeline. `CostView/src/db/` is a thin re-export layer.
6. ✅ **Deleted legacy classes.** `raw_fills_db.py`, `raw_bdib_db.py`, `fill_bdib_db.py`, `processed_raw_bdib_db.py`, `processed_fills_db/` removed from `CostView/src/`. Copied to `DataPipeline/storage/`.

### Remaining work

- Build `CostView/src/evaluation/` and `CostView/src/models/` (algorithm evaluation layer).
- Add more contracts and adapters only when a real caller needs them (YAGNI).
- Defer any storage unification until there is a workload-driven reason.

---

## Non-goals

- No immediate rewrite into a single monorepo Python package layout.
- No immediate migration of SQLite analytical stores into PostgreSQL.
- The Data Platform has been extracted from CostView (010-extract-pipeline 后进一步迁往独立仓库 EMSXDataPipeline，本仓库保留只读消费面 `data_access/`；执行历史读取由 `CostView/src/tca_query_builder.py` 直接 SQL JOIN `route_registry` 提供——原 `execution_history_service.py` 已于 2026-08-26 移除)。

---

## Decision summary

The platform treats data as one logical domain with four owned subdomains:

| # | Subdomain | Owner | Role |
|---|-----------|-------|------|
| 1 | ExecutionView operational state | ExecutionView | Live order/route projections and audit |
| 2 | Data platform | Independent subsystem | Acquisition, processing, and storage of market/fill data |
| 3 | Algorithm evaluation and analytics | CostView | Model-driven evaluation and analytical reports |
| 4 | MarketView market trend context | MarketView | Read-only stock-pool / intent / difficulty / cost context (no persistence) |

Cross-subdomain access flows through `platform_data` adapters. The CostView
focus shifts from owning data infrastructure to owning algorithm evaluation
logic, with the new Data Platform subsystem providing clean, reliable data.

## Storage scale & selection（实测 2026-10-20）

### 5.1 数据存储规模（实测 2026-10-20，数据根 `${EMSXVIEW_DATA_DIR}`）



| 数据库 | 大小 | 用途 |

|--------|------|------|

| `raw_bdib.db` | 101.80 GB | 原始 BDIB 分钟 bars |

| `raw_fills.db` | 7.15 GB | 原始成交 |

| `execution_history.db` | 6.54 GB | 执行历史（orders/routes/route_events） |

| `processed_fills.db` | 5.98 GB | 清洗后成交 |

| `regime.db` | 4.57 GB | Regime 分类 + 归因 |

| `fill_bdib.db` | 1.78 GB | 成交+BDIB 整合（含 `tca_route_summary` 预计算表） |

| `ticker_registry.db` | 0.03 GB | Ticker 注册 |

| `fill_fetch_history.db` / `bdib_fetch_history.db` | <1 MB | 拉取审计 |

| `processed_raw_bdib.db` | 0 GB（已退役） | 仅保留空库文件，写入开关在管道侧 |

| **合计** | **约 127.8 GB** | 10 个库键定义见 `data_access/config.py` |



### 5.2 选型理由与已知瓶颈



- **选型**：SQLite（`mode=ro` URI + WAL + busy timeout 30s，`Config.SQLITE_BUSY_TIMEOUT_MS=30_000`）。理由：单一写入方（EMSXDataPipeline 串行日更）+ 本仓库纯读的分析负载，SQLite 免运维、零部署成本；TCA 路由级指标从 `tca_route_summary` **预计算表**读取（查询时禁止实时聚合），将热路径压到单表索引查询。

- **已知瓶颈（如实标注）**：① SQLite 单写者模型——若未来多写入方并发则不适用；② `raw_bdib.db` 超 100 GB，全量扫描类查询（如报告导出的 BDIB 缺口附录）耗时长，已有超时降级保护（§8）；③ `MAX_PARALLEL_DATES/TICKERS=1`，管道吞吐为串行；④ 无并发用户数上限控制，多用户同时重查询未做排队。

- **写路径归属**：数据刷新/维护由独立仓库 EMSXDataPipeline Runner（`POST /run`、`GET /status`）执行；触发链见 §3.2。本仓库任何代码不得写入上述库。



---
