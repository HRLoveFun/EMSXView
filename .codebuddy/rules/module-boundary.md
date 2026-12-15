# 模块边界契约

> AI agent 改 import 前必读
> 配套检测：`tests/boundaries/test_cross_module_imports.py`
> 配套规范：[ADR-0002](../../docs/spec/adr/0002-platform-data-adapter-pattern.md)、[ADR-0003](../../docs/spec/adr/0003-executionview-owns-operational-state.md)、[ADR-0005](../../docs/spec/adr/0005-data-pipeline-extraction.md)
> Last updated: 2026-09-07

---

## 规则格式

每条规则用五元组表达：

```
CAN:         允许的调用
CANNOT:      禁止的调用
DETECT:      可执行的检测命令
TEST:        配套的边界测试
RATIONALE:   决策理由（链接到对应 ADR）
```

---

## 1. 前端模块间边界

### 1.1 execution ↔ costview

**CAN**:
- 触发 "view TCA report" 导航：`navigateTo('costview')`
- 通过 `useHandoffContracts()` 接收 costview 推送的合约
- 共享 `@shared/types` 中的纯类型定义

**CANNOT**:
- 直接 `import` `@costview/*`（除公共类型 re-export）
- 共享 Zustand store 状态
- 直接读取/修改对方模块的 services/ 内部方法

**DETECT**:
```bash
rg "from ['\"]@costview" ExecutionView/module/
rg "useOrderStreamStore|useRouteStreamStore" CostView/module/
```

**TEST**: `tests/boundaries/test_cross_module_imports.py::test_execution_no_costview_imports`

**RATIONALE**: execution 与 costview 是独立 lazy chunk，跨模块 import 会导致打包体积泄漏与循环依赖。[ADR-0008](../../docs/spec/adr/0008-frontend-module-registry-pattern.md)

---

### 1.2 costview ↔ marketview

**CAN**:
- 同上，通过 `navigateTo` / `useHandoffContracts` 交互
- 共享 `@shared/types` 类型

**CANNOT**:
- 任何 `import @marketview/*`

**DETECT**:
```bash
rg "from ['\"]@marketview" CostView/module/
```

**TEST**: `tests/boundaries/test_cross_module_imports.py::test_cross_module_no_direct_imports`

---

### 1.3 execution ↔ marketview

**CAN**:
- 通过 `navigateTo('marketview')` 触发导航
- 通过 `useHandoffContracts()` 接收 marketview 推送的候选合约
- 共享 `@shared/types` 中的纯类型定义

**CANNOT**:
- 直接 `import @marketview/*`
- 共享 Zustand store 状态

**DETECT**:
```bash
rg "from ['\"]@marketview" ExecutionView/module/
```

---

### 1.4 execution ↔ database / 1.5 costview ↔ database（已迁出）

> **010-extract-pipeline**：DatabaseView（module id `database`，目录 `frontend/src/modules/databaseview/`）已迁独立项目
> EMSXDataPipeline Runner，本仓库已无该前端模块与 `@databaseview` 路径别名，相关边界条款随之移除。
> 数据库维护走 Runner（`POST /run`、`GET /status`），前端经 core :3000 代理访问（见 §3.1）。
> 若模块回迁：按 [module-onboarding.md](../../docs/spec/module-onboarding.md) 重新注册边界契约
> （`platform_data/contracts/boundary_registry.py`）；既有各前端模块的 `forbidden_imports`
> 中保留的 `"@databaseview"` 作为防回迁护栏，届时一并评估。

---

### 1.3 任何模块 → shared

**CAN**: 自由 `import @shared/*`、`import @/components/*`

**CANNOT**: 跨模块的私有 hooks/services/stores

**RATIONALE**: `@shared/` 是契约层，只能放跨模块通用代码。

---

### 1.7 execution 模块 ↔ Shell（对外接口契约）

**CAN**:
- 经 `@shared/lib/module-registry` 契约与 Shell 交互：
  - `module.registry.ts` 注册描述符（`id` / `label` / `order` / `loader` / `realtimeWsPath` / `showHandoffBadge`）
  - 入口组件接收 `ModuleShellProps`（`onContribute` 上报通道）
- 经 `@shared/lib/shell-context` 的 `useShellContext()` 获取宿主能力（导航 / toast / 实时连接状态 / logout）
- 经 `@shared/hooks/use-handoff-contracts` + `@shared/services/handoff-api` 收发交接合约
- 经 `@shared/services/*`、`@shared/types`、`@shared/lib/format-utils` 复用共享能力
- 模块对外接口定义收敛在 `ExecutionView/module/module.contract.ts`

**CANNOT**:
- 反向 `import` Shell 层 `@app/*`（模块依赖壳层属分层倒置，会引入循环依赖并使独立构建失效）
- 模块外代码 `import '@execution/*'` 深层路径（hooks / services / stores / views 均为模块内部实现）
- 业务模块读取/修改其他模块的 Zustand store

**DETECT**:
```bash
rg "from ['\"]@app" ExecutionView/module/
rg "from ['\"]@execution" frontend/src/
python scripts/audit_cross_imports.py --module frontend_execution
```

**TEST**: `backend/api/tests/boundaries/test_cross_module_imports.py::test_no_forbidden_imports[AP-01:execution:@app]`

**RATIONALE**: 壳层只依赖注册描述符与契约类型，模块只依赖 `@shared/*` 契约层，双向皆不越界，
ExecutionView 才能在「Shell 内嵌」与「独立构建（`ExecutionView/standalone/`）」两种宿主下行为一致。
接口契约落文件（`module.contract.ts`）而非散落在组件签名中，可直接被编译器与测试校验。
[ADR-0008](../../docs/spec/adr/0008-frontend-module-registry-pattern.md)

---

## 2. 后端模块间边界

### 2.1 backend/api (Core :3000) ↔ CostView/src (Analytics :8002)

**CAN**:
- 通过 `platform_data.adapters.get_tca_query_service()` 读取 TCA 报告
- 经 CostView 桥接端点 `/api/costview/regime-distribution` 读取 regime 分布
  （backend/api/routers/costview.py → `platform_data.regime_query`）

**CANNOT**:
- 直接 `from CostView.src.* import ...`（任何子模块）
- 跨域写 `processed_fills.db` / `regime.db`
- 把 `CostView/src/db/` 当持久化层

**DETECT**:
```bash
rg "from CostView\.src" backend/api/
rg "from CostView\.src" platform_data/
```

**TEST**: `tests/boundaries/test_cross_module_imports.py::test_no_costview_deep_imports`

**RATIONALE**: CostView 已重构为分析层，不再暴露内部数据访问。[ADR-0004](../../docs/spec/adr/0004-costview-focused-on-evaluation.md)、[ADR-0005](../../docs/spec/adr/0005-data-pipeline-extraction.md)

---

### 2.2 backend/api ↔ 数据访问层

> **010-extract-pipeline**：`DataPipeline` 包已迁出本仓库（独立仓库 EMSXDataPipeline，唯一写入方）。本节约束同步升级为：本仓库**只读**访问 `data_access/`，且**禁止** import 任何 `DataPipeline.*`。

**CAN**:
- 通过 `data_access.config.Config` 读取 DB 路径与库/表常量（唯一配置来源）
- 通过 `data_access.ConnectionManager`（READ tier）与读 repository 查询数据

**CANNOT**:
- `from DataPipeline.* import ...`（该包不在本仓库，任何子模块皆禁止）
- 直接 `from data_access.storage.* import ...` 绕过 `ConnectionManager` 的 deep import
- 绕过 `Config` 硬编码 `.db` 路径或数据根目录

**DETECT**:
```bash
rg "from DataPipeline" backend/ CostView/ platform_data/ data_access/
rg "\.db['\"]" backend/ data_access/ | rg -v "config\.py"
```

**TEST**: `tests/boundaries/test_db_path_from_config.py`

**RATIONALE**: Data Platform 是独立子域，跨域必须经适配器或配置桥接。[ADR-0006](../../docs/spec/adr/0006-dataplatform-as-independent-subdomain.md)、[ADR-0012](../../docs/spec/adr/0012-config-isolation-rule.md)

---

### 2.3 platform_data 内部适配器可见性

> **状态说明**：`platform_data.adapters` 已拆分为子包（`handoff.py` / `market.py` / `redis_handoff.py` / `tca_bridge.py`）。`ExecutionOperationalDataAdapter`、`CostViewAnalyticsAdapter`、`CostViewDatabaseAdapter`、`ExecutionHistoryAdapter`、`DataPlatformIngestionAdapter` 与 `PlatformDataAccess` / `build_platform_data_access()` **不排期（YAGNI）**，禁止跨域 import 使用（详见 `docs/spec/adr/0013-platform-data-adapter-current-state.md`）。如出现明确需求，按 [module-onboarding.md §B](../../docs/spec/module-onboarding.md) 流程新增并补登本表；不设统一入口/工厂。

每个 Adapter 类**显式区分**外部可见方法与内部私有方法。
约定：内部方法以 `_` 开头，跨域**禁止**调用 `_` 前缀方法。

#### 实际存在的适配器

| 适配器 | 文件 | 外部可见方法 | 内部私有（禁止跨域调用） |
|---|---|---|---|
| `HandoffExchangeAdapter` | `platform_data/adapters/handoff.py` | `publish_market_to_execution`, `get_market_to_execution`, `clear_market_to_execution`, `publish_execution_to_cost`, `get_execution_to_cost`, `list_execution_to_cost`, `publish_cost_to_execution`, `list_cost_to_execution`, `clear_cost_to_execution`, `describe` | `_lock`, `_market_to_execution`, `_execution_to_cost`, `_cost_to_execution` |
| `RedisHandoffExchangeAdapter` | `platform_data/adapters/redis_handoff.py` | 同 HandoffExchangeAdapter 公开方法 | `_redis_pool` 等所有内部 |
| `MarketReferenceDataAdapter` | `platform_data/adapters/market.py` | `get_market_snapshot`, `get_intraday_features` 等 | `_DEFAULT_STOCK_POOLS`, `_liquidity_severity`, `_round_or_none`, `_severity_at_least`, `_sort_market_rows`, `_to_optional_float`, `_volatility_severity` |
| `ExchangeSessionAdapter` | `platform_data/adapters/session.py` | `get_session`, `session_bounds_for`, `closing_time_for`, `session_relative_minutes`, `is_early_close_auction`, `market_code_for`, `time_bucket_for`（057 DL-03 会话注册表查询，数据见 `platform_data/contracts/exchange_session_contracts.py`） | 无内部私有方法（纯查询，时区换算经 `data_access.common.exchange_tz`） |
| `DailyBaselineAdapter` | `platform_data/adapters/baseline.py` | `get_baseline`（057 DL-10 个股 60 日稳健分布基线：log 量 z / 波动分位 / 跳空 σ / 竞价占比 / ADV 比 / 价差代理；契约见 `market_contracts.py::MarketBaseline`）、`get_adv5d`（订单 MonitorBoard 的 ADV5D 分母，批量点查最新 `bdib_daily_summary.adv_5d`） | `_baseline_for`, `_load_daily`, `_load_bars`, `_empty_baseline` 等取数与装配内部 |
| `EventRegimeAdapter` | `platform_data/adapters/events.py` | `get_market_state`, `get_market_states`, `event_flags_for_ticker`（057 DL-11 市场级日级状态 + 宏观事件窗口 + 半日市 + 导出事件尽力而为；数据见 `regime.db` 与 DL-03 静态表） | `_load_regimes`, `_load_macro_events` 等取数内部 |
| `MarketMonitorAdapter` | `platform_data/adapters/monitor.py` | `latest_trade_date`, `get_quotes`, `get_detail`（057 节点一监控台：池成员 → 监控行 / 行详情序列；契约见 `monitor_contracts.py`） | `_connect`, `_day_aggregate`, `_summary`, `_prev_close`, `_build_quote`, `_load_bars`, `_prev_dates`, `_aggregate_buckets`, `_price_bins`, `_spread_volume`, `_assemble_detail`, `_prev_series`, `_cells` 等取数与装配内部 |
| `IndexPoolAdapter` | `platform_data/adapters/index_pool.py` | `list_pools`, `get_pool`（指数成分池：只读 `index_constituent.db`；契约见 `platform_data/contracts/index_pool_contracts.py`；DB/表缺失抛 `IndexPoolUnavailable`，供调用方回退静态验证池） | `_connect`, `_definitions`, `_latest_as_of`, `_members`, `_build_pool` |

#### 平台级函数（适配器工厂）

| 函数 | 文件 | 用途 |
|---|---|---|
| `get_shared_handoff_exchange()` | `platform_data/adapters/handoff.py` | 进程级 handoff 适配器单例（依据 `EMSXVIEW_HANDOFF_BACKEND` 选 memory / redis） |
| `get_tca_query_service()` | `platform_data/adapters/tca_bridge.py` | TCA 查询服务工厂 |
| `register_tca_service_impl(impl)` | `platform_data/adapters/tca_bridge.py` | TCA 实现注入（避免直接 import CostView 内部） |

**DETECT**:
```bash
rg "platform_data\..*\._" backend/ frontend/src/
```

**TEST**: `tests/boundaries/test_cross_module_imports.py::test_no_underscore_adapter_access`

**RATIONALE**: 公开/私有分界防止内部实现细节泄漏到跨域调用方。

---

## 3. 前端 ↔ 后端边界

### 3.1 跨域调用方式

**CAN**:
- 前端通过 `/api/*` REST + `/ws/*` WebSocket
- 通过 Vite 代理（同源开发，`/api` → `http://localhost:3000`）
- 通过 `import.meta.env.VITE_API_URL` 配置后端地址
- 数据更新触发/状态查询走 core :3000 鉴权代理 `/api/tca/runner/*`（Runner 由后端转发，P2-4 整改）

**CANNOT**:
- 前端代码 `import` `backend/api/*` Python 模块
- 后端代码 `import` `frontend/src/*` TypeScript 模块
- 前端直接连接 `:8001` / `:8002` / Runner `:8100`（必须走 Nginx、Vite 代理或 :3000 代理端点）
- 前端 `fetch('http://localhost:8001/...')`（绕过 Vite 代理）

**DETECT**:
```bash
rg "fetch\(['\"]http://(localhost|127\.0\.0\.1):(8001|8002|8100)" frontend/src/
rg "from ['\"].*backend/api" frontend/src/
```

**RATIONALE**: 跨语言 import 在物理上不可能，但端口绕过会导致 CORS 与生产部署不一致。[ADR-0009](../../docs/spec/adr/0009-blend-of-microservice-and-monolith.md)

---

## 4. 数据访问边界

### 4.1 后端业务数据访问

**CAN**:
- 业务数据 CRUD → `repositories/` 层方法
- 跨 repository 组合 → service 层编排
- 跨域数据 → `platform_data` 适配器
- 数据库连接 → `db.py` + `service_provider.RepositoryProvider`

**CANNOT**:
- 在 `routers/` 直接执行 SQL
- 硬编码 `*.db` 路径
- 绕过 `ENABLE_DB_PERSISTENCE` 门控
- 在 service 层新建 SQLAlchemy session（应走 repository）

**DETECT**:
```bash
rg "SELECT|INSERT|UPDATE|DELETE" backend/api/routers/
rg "create_engine|sessionmaker" backend/api/routers/ backend/api/services/
rg "\.db['\"]" backend/api/ | rg -v "config\.py"
```

**TEST**: `tests/boundaries/test_db_path_from_config.py`

**RATIONALE**: 三层架构（router → service → repository）是分层原则的直接体现。

---

### 4.2 CostView 分析数据访问

**CAN**:
- 通过 `platform_data.adapters.get_tca_query_service()` 调用 TCA / scorecard 查询（读取 `tca_route_summary` 汇总表）
- 通过 `platform_data.execution_history_service` 读取执行历史
- （`CostViewDatabaseAdapter` / `CostViewAnalyticsAdapter` / `platform_data.database.*` / `platform_data.analytics.*` 不排期（YAGNI））

**CANNOT**:
- 直接 `from CostView.src.db.repositories.* import ...`（应走适配器）

**RATIONALE**: 见 [ADR-0002](../../docs/spec/adr/0002-platform-data-adapter-pattern.md)。

---

## 5. 配置与环境变量

**CAN**:
- 通过 `data_access.config.Config` 读取所有 DB 路径与库/表常量（数据根由 `${EMSXVIEW_DATA_DIR}` 覆盖）
- 通过 `backend/api/config.py` 读取应用级配置
- 通过 `os.getenv('EMSXVIEW_*')` 读取环境变量门控

**CANNOT**:
- 业务代码硬编码 `*.db` 路径字符串
- 业务代码硬编码表名字面量
- 业务代码绕过 `Config` 直接 `os.path.join(BASE_DIR, 'data', 'raw_fills.db')`
- 业务代码硬编码数据根目录字面量（应取 `Config.DATA_DIR`）

**DETECT**:
```bash
rg "['\"][^'\"]*\.db['\"]" backend/ data_access/ | rg -v "config\.py"
```

**TEST**: `tests/boundaries/test_db_path_from_config.py`

**RATIONALE**: [ADR-0012](../../docs/spec/adr/0012-config-isolation-rule.md)。

---

## 6. 实时通信

### 6.1 WebSocket 端点声明

**CAN**:
- 模块在 `module.registry.ts` 中声明 `realtimeWsPath`
- Shell 通过 `moduleRegistry.getAll()` 发现 WS 端点
- 单一 `RealtimeClient` 由 Shell 管理

**CANNOT**:
- 业务模块在内部 `new WebSocket(...)` 自行连接
- 业务模块注册多个 WS 端点

**DETECT**:
```bash
rg "new WebSocket\(" {ExecutionView,CostView,MarketView}/module/
```

**RATIONALE**: Shell 统一管理 WS 连接生命周期与重连。[ADR-0008](../../docs/spec/adr/0008-frontend-module-registry-pattern.md)

---

## 7. 跨模块状态共享

**CAN**:
- 跨模块的只读配置 → `@shared/types` + `@shared/lib`
- 跨模块的临时事件 → `useHandoffContracts()`（[ADR-0007](../../docs/spec/adr/0007-handoff-exchange-pattern.md)）
- Shell 全局状态 → `ShellContext` (`useShellContext()`)

**CANNOT**:
- 业务模块读取/修改其他模块的 Zustand store
- 通过 props drilling 跨 3 层以上传递模块级数据

**DETECT**:
```bash
rg "useOrderStreamStore|useRouteStreamStore" CostView/module/ MarketView/module/
```

**RATIONALE**: 跨模块 store 访问会破坏模块独立性。

---

## 附录 A：检测脚本一键运行

```bash
# 跨域 deep import 检测
python scripts/audit_cross_imports.py

# DB 路径硬编码检测
python scripts/audit_db_paths.py

# 适配器下划线访问检测
python scripts/audit_underscore_access.py

# 文档漂移检测
python scripts/audit_doc_drift.py
```

详细脚本见 `scripts/` 目录。
