# ExecutionView Module

> L2 | 权威：执行视图模块的结构、入口与职责 | 不权威：模块使命与边界（见 `docs/spec/project-structure.md`）、成熟度（见 `README.md` §0）

> **Post-Trade Order & Route Execution Workspace** · 🟢 **GA** · 仓库根级独立前端模块

> 成熟度分级定义见主 [README.md §0](../README.md#0-模块成熟度分级契约定义)。本目录与 `frontend/`、`backend/`、`CostView/`、`MarketView/` 平级，不再嵌套在 `frontend/src/modules/` 之内。

---

## Overview

**ExecutionView** 提供实时订单与路由管理工作区（Bloomberg EMSX）：

- **Monitor** —— 按条件分组展示异常订单
- **Trade** —— 订单表 / 路由表 / 批量操作 / 快捷键导航
- **Route Engine** —— 子单与路由建议审核
- **Settings** —— Monitor 条件、Broker 算法、参数频率、策略数据、路由计划模板、Market↔Broker 映射

数据经 `backend/api`（Core `<API_PORT>`，默认 3000）的 REST 与 `/ws/orders` 实时流获取。

## Architecture

```
ExecutionView/                    # 仓库根级独立模块目录（npm workspaces 成员）
├── README.md                     # 本文件：职责边界 / 接口 / 运行方式
├── package.json                  # ★ 自带依赖声明（react / react-dom / lucide-react + 测试期依赖）
├── module/                       # 模块实现（原 frontend/src/modules/execution/）
│   ├── module.registry.ts        # 自注册描述符（id/label/order/loader/realtimeWsPath/showHandoffBadge）
│   ├── module.contract.ts        # ★ 对外接口契约（输入 ExecutionModuleProps / 输出 ExecutionModuleContribution）
│   ├── ExecutionModule.tsx       # 模块根组件（编排数据 → 状态 → 渲染 → 上报）
│   ├── components/               # 交互组件（对话框 / 菜单 / 批量下单 / 过滤器）
│   ├── hooks/                    # 数据获取、域状态、实时流、变更回调
│   ├── views/                    # MonitorBoard / ExecutionBoard / ExecutionViewTabs / settings
│   ├── services/                 # REST API 客户端
│   ├── stores/                   # 订单 / 路由实时流 store
│   ├── types/ lib/ data/         # 域模型、纯逻辑工具、映射常量
│   └── **/*.test.{ts,tsx}        # 模块独立测试
└── standalone/                   # 独立构建入口（index.html + main.tsx）
```

## Views：Route Speed（232）

Speed 页签是**只读**的 Route 级实时执行速度面板，默认展示全部活跃且 `filled > 0` 的路由（不限定算法族，不默认只看告警），按交易所分组（组间固定按 exchange 字母顺序，组内按严重度排序）；每个 exchange 分组**默认折叠**，点击组头展开/收起，组头显示路由数与告警数。表格高度随行数自适应，超过视口上限时出现纵向/横向滚动条。模块级 5s 轮询（`useRouteSpeed`）保证切页签不丢基线；页面隐藏时 `useAutoRefresh` 跳过采样。

数据来自 `GET /api/execution/route-speed`，后端只读订阅缓存（`intraday_quotes` / `mkt_vwap` / `get_cached_routes()`），**不触发 Bloomberg 连接、不等待 INIT_PAINT**。活跃判定用「排除终态」：`ALLOCATED` / `CANCEL` / `CANCELLED` / `FILLED` / `REJECTED` / `DONE` / `EXPIRED` / `BUST` / `CORRECTED` / `COMPLETED` / `ROUTE-ERR` 不纳入；其余非空状态（含 `WORKING` / `PARTFILL` / `QUEUED` / `SENT` / `HOLD` / `CXLREQ` 等及券商新增写法）都显示。默认再按 `filled > 0` 过滤；`family` 可显式按算法族筛选，`include_all=true` 包含 `filled=0` 的活跃路由（人工核对用）。已全成但状态尚未终结的路由不会被剩余量过滤掉。

| 列 | 单位/精度 | 计算 | 不可得条件 |
| --- | --- | --- | --- |
| Order# / Route# | — | EMSX 订单序号 / 路由号 | — |
| Ticker / Side / Broker / Algo / Status | — | 标的 / 买卖方向 / 券商 / 策略类型 / EMSX 原始状态 | 字段缺失显示空 |
| Qty / Filled | shares / 千分位 | 路由数量 / 累计成交（缺失回落 `dayFill`） | 无 |
| Fill% | 百分比 / 1 位 | Filled ÷ Qty × 100 | Qty ≤ 0 |
| Elapsed | 分钟 / 1 位 | 当前时刻 − 路由起始。`routeCreateTime` 是 EMSX **当日秒数（服务器本地）**，`strategyStartTime` 是交易所本地；两者换算 epoch 后取较晚者 | 起始时间缺失、跨日或时区未知（策略时间） |
| Remaining | 分钟 / 1 位 | 距交易所当日收市时刻的剩余分钟（`market_close_at`，含半日市覆盖），下限 0；前端每秒刷新 | 交易所未知或收市时刻不可得 |
| Speed (%/min) | %/min / 2 位 | 相对订单量的完成速度：`Δfilled ÷ Qty ÷ observed_min × 100`（也可由 `speed_shares_per_min ÷ Qty × 100` 得到） | 无基线、Qty ≤ 0、观测窗口为 0 |
| Ivl Vol | shares / 千分位 | 当前累计市场量 − 基线累计市场量（实时订阅 `VOLUME`；基线优先由 J3 10s bar 回填到**路由起点**） | 无行情、行情过期、ΔVOL ≤ 0 |
| Ivl Fill% | 百分比 / 2 位 | 路由 Δfilled ÷ Ivl Vol | 无行情、行情过期、无基线、无区间量 |
| Vol Cap | 百分比 / 2 位 | 券商实时 `strategyPartRate1`，缺失回落 `strategyPartRate2`；再缺失用下单时持久化的 `strategyParams` 提取值（`persisted_part_rate1/2`），÷100 | 券商未推送且下单未提交可识别字段 |
| Cap× | 倍 / 2 位 | Ivl Fill% ÷ Vol Cap | Ivl Fill% 或 Vol Cap 不可得 |
| Ivl VWAP | 价格 / 4 位 | (VWAPₙ·VOLₙ − VWAPᵦ·VOLᵦ) ÷ ΔVOL | 实时 `VWAP` 缺失（部分市场不推送） |
| Avg Px | 价格 / 4 位 | 路由 `avgPrice`（缺失回落 `dayAvgPrice`） | 尚无成交 |
| Dev | 价格×股（名义） / 2 位 | `(Avg Px − Ivl VWAP) × sign × Filled`，sign：BUY=-1、SELL=+1（正=有利、负=不利） | Avg Px 或 Ivl VWAP 缺失 |
| Dev bps | bps / 1 位 | `(Avg Px − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4`，同 sign 约定（正=有利、负=不利） | Avg Px 或 Ivl VWAP 缺失 |
| Flags | — | 规则码：`PARTICIPATION_OVER_CAP`、`FILL_SPEED_HIGH`、`FILL_AHEAD_OF_SCHEDULE`、`VWAP_DEVIATION`；`CAP_MISSING` 为 info（cap 不可得且参与率 ≥ 10% review 阈值，不进入告警计数） | 观测窗口未满 1 分钟时整体不评估 |
| Data | — | 不可得原因清单：`no quote` / `stale quote` / `stale volume` / `stale vwap` / `no baseline` / `since first sample (partial window)` / `no vwap` / `no interval volume` / `no cap` / `no schedule`；全部可得显示 `ok` | — |

**基线口径**：`Ivl Vol` 的区间起点优先对齐**路由开始时间**——只要现有基线还不是 `since_route_start_bar`，就尝试用盘中库 `bars_10s_t0` 的 final 10s bar 按路由起点回填累计量/VWAP 与 `filled=0`（`since_route_start_bar`，此时区间量/VWAP/Fill% 覆盖完整路由区间，`deviation=ok`）；已有订阅样本锚点（`since_route_start`，锚点样本可能早于路由起点）也会被升级。bar 也不可用或覆盖不足时保留订阅基线：起始前有样本按最近样本回查（`since_route_start`），否则从首次采样起算（`since_first_sample`，此时 `Ivl Fill%` / `Speed` 只覆盖采样后的窗口，Data 列显式标注 `since first sample (partial window)`）。行情采样覆盖全部活跃路由的 ticker（包括 `filled=0` 暂时隐藏的路由），保证其开始成交后仍可回查路由起点。API 同时返回 `baseline_at`（ISO UTC）、`baseline_volume`、`baseline_vwap`、`baseline_filled`，可直接核对区间实际起点；`since_first_sample` 的 `baseline_at` 是**服务首次采样时刻，不是路由创建时刻**。

基线会写入运营库 `route_speed_baselines`，后端重启后首个 route-speed 请求自动恢复；因此重启不会再把已有基线重置为新的首次采样。若运营库不可用，仍回退为进程内基线并在重启后清零。样本序列本身不持久化，恢复后只保留基线绝对快照。

**Dev / Dev bps 告警口径**：`Dev` 是名义偏离 `(Avg Px − Ivl VWAP) × sign × Filled`（`vwap_dev`），`Dev bps` 是 `(Avg Px − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4`（`vwap_dev_bps`）；sign 约定 BUY=-1、SELL=+1，正=有利、负=不利。只有区间起点是 route 起点（`deviation=ok`）且**不利方向**（`-Dev bps`）超阈值时才产出 `VWAP_DEVIATION`。`since_first_sample` 时 `Avg Px`（route 全生命周期）与 `Ivl VWAP`（采样后窗口）不同源，两列仍展示数值但置灰、不告警。API 的 `data_status.deviation` 取 `ok | partial | missing`。

**Vol Cap / 策略窗口来源**：券商实时值优先；实时字段缺失时，`/api/execution/route-speed` 读取下单/改单时持久化的 `strategyParams` 快照（运营库 `route_strategy_params`），按字段名保守提取 `Max % Volume` / `Rate1` / `AuctPartRate` / `StartTime` / `EndTime` 等。`data_status.cap` 会标为 `persisted_part_rate1/2`，不会伪装成实时字段；识别不了的字段保持 `no cap` / `no schedule`。

**已知限制**：Bloomberg `VWAP` 覆盖 partial（见 [实时字段矩阵](../docs/report-marketview-live-fields.md)）；`strategyPartRate1/2` 仅部分券商推送；订阅无逐笔成交，速度是 `filled` 差分。API 仍保留 `planned_minutes` / `planned_speed_shares_per_min` / `speed_ratio` / `ahead_pp` 字段兼容既有调用，但面板已移除 `Plan` / `Speed×` / `Ahead pp` 列（策略窗口实时字段当前覆盖为 0）。完整的数据可得性与覆盖率实测见 [Route Speed 数据可得性报告](../docs/report-route-speed-data-availability.md)。

## Responsibilities（职责边界）

**Owner（本模块拥有）**：ExecutionView 工作区的前端逻辑

- 数据获取：订单 / 路由 / broker / 路由计划的 REST 客户端，`/ws/orders` 实时流与断流降级轮询
- 状态管理：服务端数据、选择态、页签、筛选、Monitor 条件
- 渲染与事件处理：四个视图、批量操作、下单/改单/改路由/撤路由、快捷键
- 影子对照（只读）：选中单个订单时并排展示引擎建议与实际路由（`/api/routing-decisions`），不改变执行路径（DL-22/215）
- 数据域：`execution_state`（订单与路由运行态），见 [`platform_data/contracts/boundary_registry.py`](../platform_data/contracts/boundary_registry.py)

**Not Owner（不拥有）**

- 交易成本分析与报告 → CostView；盘前市场数据 → MarketView；数据库维护 → 独立仓库 EMSXDataPipeline Runner
- 实时连接生命周期与重连 → Shell（本模块只声明 `realtimeWsPath`，不自行 `new WebSocket`）
- 跨模块交接合约存储 → `platform_data` 适配器

## Interface（对外接口契约）

契约唯一定义在 [`module/module.contract.ts`](./module/module.contract.ts)：

| 方向 | 类型 | 说明 |
|---|---|---|
| Shell → 模块 | `ExecutionModuleProps`（= 共享契约 `ModuleShellProps`） | 仅 `onContribute` 上报通道 |
| 模块 → Shell | `ExecutionModuleContribution` | `counts: { orders, routes }`、`isLoading`、`lastUpdatedAt`、`refresh()`、`clearCache()` |
| 模块 → Shell 宿主服务 | `useShellContext()`（`@shared/lib/shell-context`） | 导航 / toast / 实时连接状态 / logout |

约束（由 [`module-boundary.md §1.7`](../.codebuddy/rules/module-boundary.md) 与边界测试双重守护）：

- 模块外代码**不得** `import '@execution/*'` 深层路径；唯一合法耦合是 Shell 通过 `moduleRegistry` 读取注册描述符
- 本模块**不得** `import '@app/*'`（Shell 层）；宿主能力一律经 `@shared/lib/shell-context`
- 与 costview / marketview 的交互只能经 `navigateTo` / `useHandoffContracts()` / `@shared/types`

## Running & Building

本模块**自带依赖声明**（`ExecutionView/package.json`），工具链与共享契约层（`@shared/*`、`@/components/ui/*`）仍由 `frontend/` 提供；依赖树由 npm workspaces 统一提升到仓库根，全仓库只有一份 React：

```bash
# 1) 依赖在**仓库根**安装一次（npm workspaces: frontend + ExecutionView 共用依赖树与 lockfile）
cd <repo-root>
npm ci            # 或 npm install

# 2) 随 Shell 一起开发（Vite dev server，端口 <FRONTEND_PORT> 默认 5173）
cd frontend
npm run dev

# 3) 随 Shell 一起构建（同一产物、同一套部署）
npm run build

# 4) 仅构建 ExecutionView 独立产物（输出 frontend/dist-modules/execution/）
npm run build:execution
```

> 不要在 `frontend/` 内单独 `npm install`——那会在子目录建出第二份依赖树（第二份 React）。

独立产物启动后为「无 Shell 桩」模式：`navigateTo` / `logout` 为空实现，toast 打到控制台。

## Testing

```bash
# 在仓库根（workspaces 根）执行
npm test                        # 全量 vitest（含本模块）
npm run typecheck               # tsc -b（含 ../ExecutionView）
npm run lint:modules            # ESLint（frontend 之外的模块源码）

# 只跑本模块（在 frontend/ 下用 npm 脚本；不要用裸 npx —— 依赖已提升到仓库根，子目录没有 .bin）
cd frontend && npm test -- ../ExecutionView/module/ExecutionModule.test.tsx
```

> `npm run lint`（`eslint .`）只覆盖 `frontend/`；本模块源码在 `frontend/` 之外，
> ESLint 需从仓库根以显式配置运行，故另设 `lint:modules`。
> 注意：`lint:modules` 目前会报出 14 条 `react-hooks/*` 存量问题（`npm run lint` 在 `frontend/src` 同样报 6 条，
> 同源且均属既有债务，ESLint 不在 CI 门禁内）。跑测试不受影响；若要以 lint 作为门禁，需先清偿这批存量问题。

## Dependencies

- 自身声明：`ExecutionView/package.json` —— `react` / `react-dom` / `lucide-react`（运行时）+ `vitest` / `@testing-library/*`（测试期）
- `frontend/` 的工具链与共享契约层：`@shared/*`（`module-registry` / `shell-context` / `services/*` / `types`）、`@/components/ui/*`、Vite / Vitest / Tailwind / shadcn-ui
- 依赖树与唯一 lockfile 由仓库根 npm workspaces 统一管理（[ADR-0020](../docs/spec/adr/0020-frontend-npm-workspaces.md)），并显式配置 `resolve.dedupe: ['react','react-dom']`
- 后端 Core `<API_BASE_URL>`（默认 `http://<host>:3000`）与 `/ws/orders`
- 不使用 Bloomberg 直连（由后端 EMSX 服务承担）

## Data Flow

```
backend/api (Core :3000) ── REST /api/orders|routes|broker/*  ─┐
                          └─ WS  /ws/orders ──────────────────┤
                                                               v
ExecutionView/module/services + hooks/use-*-stream → stores/*-stream-store
                                                               v
                            ExecutionModule（状态编排）→ views/* 渲染
                                                               v
                          module.contract.ts（ExecutionModuleContribution）→ Shell 工具栏
```

---

*Status: 仓库根级独立模块（源码与独立构建入口均已迁出 `frontend/`）。*
*Last verified: 2026-09-16（迁出 frontend 见 [docs/archive/2026-09-21/012-executionview-root-extract/plan.md](../docs/archive/2026-09-21/012-executionview-root-extract/plan.md)；自带依赖声明与 workspaces 收敛见 [docs/archive/2026-09-21/013-frontend-workspaces/plan.md](../docs/archive/2026-09-21/013-frontend-workspaces/plan.md) / ADR-0020。工具链与共享契约层仍由 `frontend/` 提供。）*
