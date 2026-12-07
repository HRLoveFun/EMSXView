# 反模式清单

> L2 | 权威：禁止模式清单（AP-01~）与判定 | 不权威：OE 检测器实现与基线（见 `quality-gate.md`）

> AI agent 写代码 / Code Review 必查
> 每个反模式含 ID / 描述 / 检测命令 / 修复方案 / 优先级
> 配套测试：`tests/boundaries/`
> Last updated: 2026-08-21
>
> **过度工程监测（OE-xx）**：本文件管 AP-xx 契约违规；过度工程（冗余模块/
> 过度抽象/不必要设计模式/重复代码块/复杂度超标）由 `scripts/quality_gate/`
> 框架检测，规则与量化模型详见 [`docs/spec/quality-gate.md`](quality-gate.md)。
> AP-xx 与 OE-xx 共用同一套 CLI / 基线 / 报告 / pre-commit 集成。
>
> **清理与性能热点（CL-xx / PF-xx）**：冗余文件、过时符号、无用逻辑，以及
> 高耗时/高内存热点，由 `scripts/cleanup/` 检测（`.codebuddy/skills/code-cleanup/`
> 提供工作流、规则集与删除安全协议），规则见
> [`skill 规则集`](../../.codebuddy/skills/code-cleanup/references/ruleset-cl.md)，
> 决策记录见 [ADR-0017](adr/0017-cleanup-and-perf-hotspot-mechanism.md)。
>
> **推理层归因陷阱（AT-xx）**：本文件管**代码契约**违规（有检测命令、可机器验证）；
> 分析 / 归因过程中的**推理跳跃**（把观测顺序当契约、跨层配对未落到同一时点语义、
> 反常信号未追到底）由 [`attribution-pitfalls.md`](attribution-pitfalls.md) 管理，
> 该文件提供 `AT-01~03` 自检清单与「归因五步」。做数据归因 / 故障定位 / 跨层对照时
> **两个文件都要过**。

---

## 严重度分级

| 等级 | 含义 | 修复 SLA |
|---|---|---|
| `critical` | 跨域耦合、违反分层架构 | 1 周内 |
| `high` | 安全/数据正确性风险 | 2 周内 |
| `medium` | 风格、可维护性 | 1 月内 |
| `low` | 命名、注释细节 | 2 月内 |

---

## AP-01 跨域 deep import

**严重度**: critical
**描述**: 前端 import `@costview/*` 或后端 import `CostView.src.*` / `DataPipeline.*`（后者已随 010 迁独立仓库，任何 import 皆属越界）
**为什么坏**: 跨域 import 把业务模块的内部细节泄漏到调用方，导致打包膨胀、循环依赖、单元测试无法独立运行
**检测**:
```bash
rg "from ['\"]@costview" ExecutionView/module/
rg "from ['\"]@marketview" CostView/module/
rg "from CostView\.src" backend/api/ platform_data/
rg "from DataPipeline" backend/ CostView/ platform_data/ data_access/
```
**修复**:
- 前端跨模块 → 改走 `navigateTo` + `useHandoffContracts`
- 后端跨域 → 改走 `platform_data.<domain>.*` 适配器
- 共享类型 → 抽到 `@shared/types` 或 `platform_data/contracts/`
**测试**: `tests/boundaries/test_cross_module_imports.py`
**参考**: [ADR-0002](adr/0002-platform-data-adapter-pattern.md)、[ADR-0005](adr/0005-data-pipeline-extraction.md)

---

## AP-02 Router 直接写 SQL

**严重度**: critical
**描述**: FastAPI 路由处理函数中出现 `SELECT` / `INSERT` / `UPDATE` / `DELETE` 字面量
**为什么坏**: 破坏 router → service → repository 三层架构；事务控制困难；测试难以 mock
**检测**:
```bash
rg "(SELECT|INSERT|UPDATE|DELETE)\s+(FROM|INTO)" backend/api/routers/
```
**修复**: 移到 `repositories/<domain>_repo.py`，router 调用 repository 方法
**测试**: `tests/boundaries/test_router_no_sql.py`
**参考**: `.codebuddy/rules/coding-style.md` §状态管理

---

## AP-03 组件直接 fetch/axios

**严重度**: high
**描述**: React 组件中直接调用 `fetch()` / `axios.*`
**为什么坏**: 错误处理不一致；无统一 loading/error 状态；难以添加拦截器（日志/重试/认证）
**检测**:
```bash
rg "(fetch\(|axios\.)" {ExecutionView,CostView,MarketView}/module/components/
```
**修复**: 走模块 `services/` 目录的服务封装
**例外**: 单元测试 (`*.test.tsx`)、`shared/services/realtime.ts` 内部封装
**测试**: `tests/boundaries/test_no_fetch_in_components.py`

---

## AP-04 数据库路径硬编码

**严重度**: critical
**描述**: 代码中出现 `*.db` 路径字符串字面量
**为什么坏**: 改路径需全局 grep；测试/生产环境切换困难；与 `Config` 单一来源原则冲突
**检测**:
```bash
rg "['\"][^'\"]*\.db['\"]" backend/ data_access/ | rg -v "config\.py"
```
**修复**: 通过 `data_access.config.Config` 的库路径常量（如 `Config.RAW_FILLS_DB`）读取
**测试**: `tests/boundaries/test_db_path_from_config.py`
**参考**: [ADR-0012](adr/0012-config-isolation-rule.md)

---

## AP-05 ApiResponse 包装缺失

**严重度**: high
**描述**: FastAPI 端点返回值未用 `ApiResponse` 包装
**为什么坏**: 前后端响应结构不一致；前端无法统一处理错误码
**检测**:
```bash
rg "@router\.(get|post|put|delete|patch)" backend/api/routers/ -A 5 | rg "return" | rg -v "ApiResponse"
```
**修复**: 改为 `return ApiResponse(data=..., success=True)`
**测试**: `tests/boundaries/test_router_api_response.py`
**参考**: `.codebuddy/rules/coding-style.md` §API 约定

---

## AP-06 注释使用英文

**严重度**: low
**描述**: Python 文件中 `# English comment` 与项目中文约定不符
**为什么坏**: 团队中文环境下阅读障碍
**检测**:
```bash
rg "^#\s+[A-Z][a-z]+" backend/ data_access/ platform_data/ --type py
```
**修复**: 翻译为中文
**例外**: docstring 中的英文术语、第三方 API 引用注释

---

## AP-07 修改其他模块的 Zustand store

**严重度**: critical
**描述**: 业务模块 A 读取/修改业务模块 B 的 Zustand store
**为什么坏**: 跨模块状态耦合；破坏模块独立性；独立部署时丢失状态
**检测**:
```bash
rg "useOrderStreamStore|useRouteStreamStore" CostView/module/ MarketView/module/
```
**修复**: 改走 handoff 契约（`useHandoffContracts`）或 ShellContext
**参考**: [ADR-0007](adr/0007-handoff-exchange-pattern.md)

---

## AP-08 跨域调用下划线方法

**严重度**: critical
**描述**: 调用 `platform_data.xxx._internal_yyy` 或其他模块的下划线方法
**为什么坏**: 下划线方法是内部实现，跨域调用等于把内部细节钉死到调用方
**检测**:
```bash
rg "platform_data\..*\._" backend/ frontend/src/
rg "\._[a-z_]+\(" frontend/src/ | rg -v "node_modules"
```
**修复**: 仅使用适配器公开 API（无下划线前缀）
**参考**: `.codebuddy/rules/module-boundary.md` §2.3

---

## AP-09 新增 Router 未走 `_register_optional`

**严重度**: high
**描述**: 在 `main.py` 直接 `app.include_router(...)` 而非 `_register_optional`
**为什么坏**: 微服务模式下该 router 仍会被加载，可能引入不必要的依赖（如 Bloomberg session）影响其他模块
**检测**:
```bash
rg "include_router|app\.include" backend/api/main.py | rg -v "_register_optional"
```
**修复**: 改用 `_register_optional(router, ...)` 模式，由 `EMSXVIEW_OPTIONAL_MODULES` 控制（原 `EMSXVIEW_MERGE_MODULES` 已失效，backend 无消费点，2026-09-11 核实）
**参考**: [ADR-0009](adr/0009-blend-of-microservice-and-monolith.md)

---

## AP-10 函数参数/返回值缺类型注解

**严重度**: medium
**描述**: TypeScript 函数缺 `:` 返回类型；Python 函数缺 `->` 返回类型
**为什么坏**: 重构安全网缺失；IDE 提示失效
**检测**:
```bash
# 前端（在仓库根执行；npm workspaces 下子目录无 .bin）
npm run typecheck
# 后端
pyright backend/ CostView/src/ data_access/ platform_data/
```
**修复**: 添加完整类型注解
**参考**: `.codebuddy/rules/coding-style.md` §类型定义

---

## AP-11 业务代码绕过 ShellContext

**严重度**: medium
**描述**: 业务模块直接调用 `window.location` / 顶层 `fetch` 而非通过 ShellContext
**为什么坏**: 失去 Shell 对认证/WS/Toast 的统一管理
**检测**:
```bash
rg "window\.location\." {ExecutionView,CostView,MarketView}/module/{components,views}/
```
**修复**: 改用 `useShellContext().navigateTo(...)`

---

## AP-12 WS 连接自行管理

**严重度**: high
**描述**: 业务模块 `new WebSocket(...)` 自行连接
**为什么坏**: Shell 不知道 WS 状态；无法统一重连/可见性恢复
**检测**:
```bash
rg "new WebSocket\(" {ExecutionView,CostView,MarketView}/module/
```
**修复**: 在 `module.registry.ts` 声明 `realtimeWsPath`，Shell 统一管理
**参考**: [ADR-0008](adr/0008-frontend-module-registry-pattern.md)

---

## AP-13 Router 缺错误处理

**严重度**: high
**描述**: FastAPI 端点无 try-except 包裹外部调用
**为什么坏**: 异常透传导致 5xx 不友好；日志缺失 context
**检测**:
```bash
rg "@router\.(get|post|put|delete|patch)" backend/api/routers/ -A 10 | rg -v "try:|except"
```
**修复**: 包裹 try-except，返回带 `error_code` 的 `ApiResponse(success=False, ...)`

---

## AP-14 硬编码端口/URL

**严重度**: medium
**描述**: 业务代码与文档中出现 `:3000` / `:8001` / `:8002` 等端口字面量（文档统一用占位符 `<API_PORT>` / `<MARKETVIEW_PORT>` / `<COSTVIEW_PORT>`，默认值见 [`docs/index.md` §5](../index.md#5-占位符与可配置参数约定)）
**为什么坏**: 部署模式切换时需改多处
**检测**:
```bash
rg "localhost:(3000|8001|8002)" backend/ frontend/src/ | rg -v "vite.config|config.py|test"
```
**修复**: 通过 `Config` / `import.meta.env.VITE_API_URL` 读取

---

## AP-15 缺测试覆盖的核心改动

**严重度**: medium
**描述**: 修改 `routers/` / `services/` / `repositories/` 核心逻辑但无对应测试
**为什么坏**: 回归风险累积
**检测**: PR Review 时人工检查 `tests/` 是否同步更新
**修复**: 添加单元测试/集成测试

---

## AP-16 启动器路径硬编码 + 跨宿主语义错位

**严重度**: high
**描述**: 启动脚本（`scripts/deploy/*.vbs` / `*.ps1` / `*.bat`）硬编码"向上 N 层"推算项目根，且 VBS 使用 `WScript.ScriptFullName`（**含文件名**）与 PowerShell 的 `$PSScriptRoot`（**已是目录**）语义不同却复制同一套"向上 N 层"心智模型
**为什么坏**:
- 任何启动脚本被挪到更深/更浅的目录都会**静默坏掉**，无任何保护
- VBS 路径算错时不会立即报错，而是让子进程跑一个不存在的 `.ps1`、然后等 120s 超时——症状像"环境问题"实为代码 bug，极易误导
- 诊断日志目录 `logs\` 与错误页 `startup-error.html` 都派生自算错的项目根，于是扫到**完全无关的运维日志**（如 `cleanup_b4_*.log`、`observation_*.log`）冒充启动日志，进一步误导排查方向
- "重启电脑后启动失败但 `restart-all.bat` 又能救回"是典型症状——因为只有桌面快捷方式走 VBS 一条路径，手动修复命令走的是 `service-manager.ps1` 正确路径
- 两条路径的**服务集合**也会分叉：某条路径新增/遗漏旁路服务时没有任何保护，症状只在前端表现为局部接口 500

**检测**:
```bash
# 1. 硬编码"向上 N 层"模式
rg "GetParentFolderName.*GetParentFolderName" scripts/deploy/  # VBS 嵌套调用
rg "Split-Path -Parent.*Split-Path -Parent" scripts/deploy/    # PowerShell 嵌套调用
rg "Join-Path \$PSScriptRoot ['""]\.\." scripts/               # 相对深度硬编码

# 2. VBS 中出现业务逻辑（应已收敛到 ps1）
rg "Sub |Function " scripts/deploy/*.vbs  # 旧 VBS 残留的业务子程序

# 3. 启动器无项目根自检
rg "Assert-ProjectRootValid|Find-EmsxviewRoot" scripts/deploy/  # 应至少出现一次
```

**修复**:
1. **单一信息源**：项目根放 `.emsxview-root` marker 文件，启动器通过 `Find-EmsxviewRoot` 向上查找 marker（同型实现见 `scripts/devtools/wt-common.ps1` 与 `scripts/deploy/launch-emsxview.ps1`）
2. **fail-fast 自检**：算出项目根后立即断言 `frontend\package.json`、`backend\api\main.py`、`.emsxview-root` 存在，错路径毫秒级 throw，禁止 120s 超时
3. **跨宿主陷阱消除**：VBS 削到 < 30 行 thin wrapper，只负责"隐藏窗口 + 调起 PowerShell"，**VBS 内零业务逻辑、零路径深度计算**
4. **marker 兜底**：marker 丢失时回退到 `$PSScriptRoot\..\..` 仍经自检，保持向后兼容
5. **服务集合同源**：旁路服务（如 MarketView）的启动逻辑只在 `service-manager.ps1` 实现一次，桌面启动器经 action（如 `start-marketview`）复用；守卫 `backend/api/tests/boundaries/test_launch_entrypoint_services.py`

**参考**:
- `scripts/deploy/launch-emsxview.ps1`（Find-EmsxviewRoot + Assert-ProjectRootValid）
- `scripts/deploy/launch-emsxview.vbs`（thin wrapper 范式）
- 事故根因：2026-06-29 VBS `GetParentFolderName` 少算一层导致 `EMSXVIEW_ROOT` 落到 `scripts\`，每次重启都 120s 超时且诊断页显示 B4 数据库清理日志
- 事故根因：2026-12-07 桌面快捷方式只拉起 backend/frontend，从未启动 MarketView（`:8001`），前端 Market View 标签页全部 500 并提示 "MarketView service unavailable"，而 `emsxview.bat start` 正常；修复为两条路径共用 `start-marketview` 动作

---

## 附录：一键扫描

```bash
# 全部 AP 检测
bash scripts/scan_anti_patterns.sh

# 单项检测
bash scripts/scan_anti_patterns.sh AP-01
bash scripts/scan_anti_patterns.sh AP-04
```

或逐条执行对应 `rg` 命令。
