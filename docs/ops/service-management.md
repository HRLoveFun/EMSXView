# EMSXView Trading Tool - Service Management Guide

> L2 | 权威：服务启停、健康检查、日志、故障排查、环境变量清单 | 不权威：启动命令速查（见 `README.md` §9）、编码与文件放置约定（见 `.codebuddy/rules/coding-style.md`）

> Last updated: 2026-12-25 | 与 [`README.md` §9 Installation & Running](../../README.md#9-installation--running) 对齐
>
> **占位符约定**（详见 [`docs/index.md` §5](../index.md#5-占位符与可配置参数约定)）：`<repo-root>` = 仓库根（由 `.emsxview-root` marker 定位）；`<host>` 默认 `localhost`；`<API_PORT>`=3000（`/api/health` 等端点基址记作 `<API_BASE_URL>`）、`<FRONTEND_PORT>`=5173（dev）/ 80（prod）。

## Quick Start

快速启动指南见 `QUICKSTART.md`（交互菜单）或 `scripts/ops/service-manager.ps1`（命令行）。
本文档专注服务架构细节和故障排查。

## Service Architecture

### Backend Service
- **Port**: `<API_PORT>`（默认 3000，覆盖变量 `API_PORT`）
- **Process**: Python (uvicorn)
- **Entry Point**: `<repo-root>/backend/api/main.py`（或 `uvicorn main:app --port <API_PORT>`）
- **Health Check**: `<API_BASE_URL>/api/health`
- **Startup Time**: 通常几秒，但 Bloomberg 初始化和首轮订阅可能更久（30-120s）

### Frontend Service
- **Port**: `<FRONTEND_PORT>`（dev 默认 5173 / prod 默认 80）
- **Process**: Node.js (Vite)
- **Entry Point**: `<repo-root>/frontend/` (npm run dev)
- **Startup Time**: ~5 seconds

### MarketView Service（2026-10-28 起纳入统一启停）
- **Port**: `<MARKETVIEW_PORT>`（默认 8001）
- **Process**: Python（`python main.py`）
- **Entry Point**: `<repo-root>/MarketView/main.py`
- **Ready 探针**: `<MARKETVIEW_BASE_URL>/openapi.json`（FastAPI 自带路由，不触库、不受鉴权影响）
- **依赖**: 不依赖 core backend 与 Bloomberg 会话；core 侧**没有** `/api/marketview/*` 桥接，只能独立运行
- **未启动的后果**: 前端 Market View 标签页**所有**数据面板返回 500（Vite 代理上游 `ECONNREFUSED`），日志另见 §Troubleshooting
- **启停**: `emsxview.bat start|stop|restart|status` 与 `service-manager.ps1` 均已覆盖；桌面快捷方式（`scripts/deploy/launch-emsxview.ps1`）经 `service-manager.ps1 start-marketview` 复用同一实现（幂等），两条路径覆盖的服务集合一致；启动失败只告警，不阻断 backend/frontend
- **生产容器**: `backend/docker-compose.yml` 与 `docker-compose.host.yml` 均包含 `marketview` 服务（镜像由 `MarketView/Dockerfile` 构建）。容器内监听 `MARKETVIEW_HOST=0.0.0.0`，bridge 模式仅把端口发布到 `127.0.0.1:<MARKETVIEW_PORT>`；Nginx 的 `location /api/marketview/` 直接转发到该服务（core 后端不挂载）。数据根以只读方式挂载到 `/data`（`EMSXVIEW_DATA_DIR`）并同时提供给 backend 与 marketview，导出收件箱挂载到 `/export-inbox`（`EMSXVIEW_EXPORT_INBOX_DIR`）。

## Synchronized Startup Process

```
┌─────────────────────────────────────────────────────────────┐
│                    Service Startup Flow                      │
└─────────────────────────────────────────────────────────────┘

1. Check port availability
   ├── Port <API_PORT> (backend, default 3000) - must be free
   └── Port <FRONTEND_PORT> (frontend, default 5173) - must be free

2. Start Backend
   ├── Launch Python process
   ├── Wait 3 seconds for initialization
   └── Health check (GET /api/health)

3. Start Frontend (only if backend is healthy)
   ├── Launch Node.js process
   ├── Wait 5 seconds for initialization
   └── Verify port is listening

4. Startup Complete
   ├── Backend: <API_BASE_URL>
   └── Frontend: http://<host>:<FRONTEND_PORT>
```

## Synchronized Shutdown Process

```
┌─────────────────────────────────────────────────────────────┐
│                   Service Shutdown Flow                      │
└─────────────────────────────────────────────────────────────┘

1. Stop Frontend First
   ├── Send SIGTERM to Node processes
   ├── Wait for graceful shutdown (2 seconds)
   └── Force kill if still running

2. Stop Backend
   ├── Send SIGTERM to Python processes
   ├── Wait for graceful shutdown (2 seconds)
   └── Force kill if still running

3. Port Cleanup
   ├── Verify port 3000 is released
   └── Verify port 5173 is released

4. Shutdown Complete
```

## Port Conflict Resolution

### Detecting Port Conflicts
The service manager automatically detects port conflicts:

```powershell
# Check what's using port 3000
netstat -ano | findstr :3000

# Check what's using port 5173
netstat -ano | findstr :5173
```

### Resolving Port Conflicts

#### Option 1: Automatic (via service manager)
```powershell
# The service manager will attempt to kill processes using these ports
powershell -ExecutionPolicy Bypass -File "service-manager.ps1" stop
```

#### Option 2: Manual Kill
```powershell
# Find PID using port
$port = 3000
$proc = Get-NetTCPConnection -LocalPort $port | Select-Object -First 1
Stop-Process -Id $proc.OwningProcess -Force
```

#### Option 3: Force Kill All
```powershell
# Kill all Python and Node processes
powershell -ExecutionPolicy Bypass -File "service-manager.ps1" kill
```

## Environment Configuration

### Development Mode (Default)
```powershell
# Uses:
# - Backend: port 3000
# - Frontend: port 5173 (Vite dev server)
powershell -ExecutionPolicy Bypass -File "service-manager.ps1" start -Environment dev
```

### Production Mode
```powershell
# Uses:
# - Backend: port 3000
# - Frontend: port 80 (built files)
powershell -ExecutionPolicy Bypass -File "service-manager.ps1" start -Environment prod
```

### Local Config Files (.env)

配置分两层，两个文件都被 `.gitignore` 忽略：

| 文件 | 内容 | 读取方 |
|------|------|--------|
| `<repo-root>/backend/.env` | 后端专属：`BLOOMBERG_*`、`API_PORT`、`API_WORKERS`；也兼容沿用其中的 `JWT_SECRET` | core backend（优先）、MarketView（回退） |
| `<repo-root>/.env` | 跨服务共享：`JWT_SECRET`、`BYPASS_AUTH` | core backend（补缺）、MarketView（优先） |

加载规则：`backend/.env` 优先，仓库根 `.env` 补缺；已存在的进程环境变量不被文件覆盖（临时覆盖直接 export/set 即可）。MarketView 优先读仓库根 `.env`，取不到 `JWT_SECRET` 时回退 `backend/.env`，兼容密钥只写在后端配置的既有部署。

**本地开发与鉴权**：前端没有登录页（设计前提是 Bloomberg 终端已本地认证），因此本地开发需在仓库根 `.env` 设置 `BYPASS_AUTH=true`，否则受保护端点（含 `/api/startup-status`、`/api/marketview/*`）返回 401。生产/共享环境必须保持 `false`（默认），两个服务行为一致：bypass 返回本地终端身份，非 bypass 一律 fail-closed。

前端若显示 `Startup chain error` 且消息为 `Authentication required`，即表示后端未开启 bypass 且浏览器未注入 token——这不是后端宕机。

### 环境变量清单

服务地址（`<host>` 默认 `localhost`）：

| 服务 | 默认 | 覆盖 |
|------|------|------|
| Frontend (dev) | `http://<host>:5173` | `npm run dev -- --port <FRONTEND_PORT>` |
| Core Backend / Swagger | `<API_BASE_URL>` / `/docs` | `API_HOST`、`API_PORT` |
| MarketView | `http://<host>:8001/docs` | `MARKETVIEW_HOST`、`MARKETVIEW_PORT` |
| CostView | `http://<host>:8002/docs` | `COSTVIEW_HOST`、`COSTVIEW_PORT` |
| 健康检查 | `<API_BASE_URL>/api/health` | `API_PORT` |

后端（默认值权威来源 `backend/api/config.py`）：

| 名称 | 作用 | 默认值 |
|------|------|--------|
| `BLOOMBERG_HOST` / `BLOOMBERG_PORT` | Bloomberg SAPI 连接 | `localhost` / `8194` |
| `JWT_SECRET` | JWT 签名密钥（core 与 MarketView 共用，建议放仓库根 `.env`） | 空（未设且未开 `BYPASS_AUTH` 时启动即报错） |
| `BYPASS_AUTH` | 本地开发跳过 Bearer 鉴权（core 与 MarketView 同语义；生产必须保持 `false`） | `false` |
| `EMSXVIEW_OPTIONAL_MODULES` | 可选路由桥接清单（`*`/`all` 加载全部，置空禁用） | `costview:CostView` |
| `EMSXVIEW_HANDOFF_BACKEND` | handoff 后端（`memory` / `redis`）；core 与 MarketView/CostView standalone 跨进程部署必须统一为 `redis`（standalone 默认 redis，core 默认 memory） | `memory` |
| `EMSXVIEW_REDIS_URL` | Redis 连接串（handoff / 缓存） | `redis://localhost:6379/0` |
| `ENABLE_DB_PERSISTENCE` | 运营库订单/路由持久化开关（关闭时内存 fallback；默认 SQLite，路径见 `EMSXVIEW_OPS_DB_DIR`，显式设 `DATABASE_URL` 可走 PostgreSQL，见 [ADR-0022](../spec/adr/0022-operational-db-sqlite.md)） | `false` |
| `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` | SQLAlchemy 连接池常驻 / 溢出台数；写突发（EMSX 批量订单/路由）与重查询并发时防池饥饿（2026-11-27 事故） | `10` / `20` |
| `DB_POOL_TIMEOUT_SECONDS` | 取连接等待上限；超时快速失败而非挂满 30s | `10` |
| `DB_WRITE_ERROR_THRESHOLD` | 写熔断阈值（**连续**失败；任一次写成功即清零） | `10` |
| `DB_CIRCUIT_COOLDOWN_SECONDS` | 写熔断打开后的冷却窗口；到期进入 half-open 放行单个探针，成功即闭合 | `30` |
| `HEALTH_DB_TIMEOUT_SECONDS` | `/api/health` 的 DB 探测等待上限；池忙时快速报 `disconnected`，避免外部 5s 告警探针误报 `BACKEND_UNREACHABLE` | `2` |
| `EMSXVIEW_DECISION_LOG_ENABLED` | 影子决策日志写入 `routing_decisions`（DL-21）；生产节点二落地为 `true` | `false` |
| `EMSXVIEW_SHADOW_RUN_ENABLED` | 订单到达/启动恢复时运行影子引擎并落决策（DL-22）；生产节点二落地为 `true` | `false` |
| `EMSXVIEW_OPS_DB_DIR` | 运营库目录（仓库外，未设取 `~/.emsxview/ops`，ADR-0022） | 空 |
| `ALLOWED_ORIGINS` | CORS 允许来源（逗号分隔） | `http://localhost:5173,http://localhost:80` |
| `EMSXVIEW_RUNNER_URL` | 数据管道 Runner 地址（代理目标） | `http://127.0.0.1:8100` |
| `EMSXVIEW_GATEWAY_MODE` | 行情/参考数据通道：`off` 纯直连 / `shadow` 双跑比对 / `on` 以网关为准（`on` 故障时手动改回 `off` 重启回滚） | `off` |
| `EMSXVIEW_GATEWAY_URL` | 上游网关 HTTP 基址（`emsx-gateway`） | `http://127.0.0.1:8101` |
| `EMSXVIEW_GATEWAY_WS_URL` | 上游网关 WS 基址；空 = 从 `EMSXVIEW_GATEWAY_URL` 派生（http→ws / https→wss），跨机/反代时显式覆盖 | 空 |
| `EMSXVIEW_GATEWAY_SHADOW_DIR` | shadow 比对 JSONL 落盘目录 | 空（`<后端工作目录>/logs/gateway_shadow`） |
| `TCA_EVAL_MAX_ROUTES` | 评估报告 / 券商分项得分单次最多路由数（默认 2000；长窗口可提高，避免「已截断」影响 D1/排名样本） | `2000` |

> **2026-11-27 节点二落地**：生产 `.env` 已设 `ENABLE_DB_PERSISTENCE=true`、`EMSXVIEW_DECISION_LOG_ENABLED=true`、`EMSXVIEW_SHADOW_RUN_ENABLED=true`；回滚为改回 `false` 并重启 backend（`.env` 已备份为 `.env.bak-20261127-node2`）。

前端（`frontend/.env`）：

| 名称 | 作用 | 默认值 |
|------|------|--------|
| `VITE_API_URL` | Backend 基址；**留空 = mock / 无后端模式** | 空 |
| `VITE_MARKETVIEW_URL` | MarketView 微服务基址（dev 代理 `/api/marketview/*` 的目标） | `http://localhost:8001` |

数据访问：

```bash
# 数据根解析优先级：${EMSXVIEW_DATA_DIR}（空串视为未设置）> Config.DEFAULT_DATA_DIR（~/emsx_data，与上游 DataPipeline 统一）
# 三个服务启动时若未设 EMSXVIEW_DATA_DIR 且默认目录不存在，会输出 warning（不 fail-fast）
set EMSXVIEW_DATA_DIR=<data-dir>          # Windows cmd
$env:EMSXVIEW_DATA_DIR = "<data-dir>"     # PowerShell
export EMSXVIEW_DATA_DIR=<data-dir>       # Linux / macOS

python -c "from data_access import ConnectionManager, Config; print(Config.DATA_DIR)"
```

> 已失效：`EMSXVIEW_MERGE_MODULES`（无消费点，改用 `EMSXVIEW_OPTIONAL_MODULES`）、`CORS_ORIGINS`（实际变量名 `ALLOWED_ORIGINS`）、`VITE_USE_MOCK`（mock 由 `VITE_API_URL` 是否为空决定）。完整清单见 [归档：已失效声明](../archive/2026-10-29/agents-invalidated-claims.md)。

## Health Checks

### Backend Health Endpoint
```bash
# Check backend health
curl <API_BASE_URL>/api/health

# Expected response:
{
  "success": true,
  "data": {
      "bloomberg": {
         "status": "connected"
      },
      "database": {
         "status": "disabled|connected|disconnected",
         "message": "DB persistence disabled|connected|<error>",
         "write_errors": 0,
         "max_write_errors": 10,
         "circuit_open": false,
         "circuit_state": "closed|open|half_open"
      }
  }
}
```

说明：

- 当 ENABLE_DB_PERSISTENCE=false 时，database.status 为 disabled，这是正常状态。
- 当前健康检查的核心含义是“服务可用 + Bloomberg 连接状态可见”，不是“本地必须连上 PostgreSQL”。
- `write_errors` 为**连续**写失败计数；`circuit_state=open` 表示写回退内存（不落盘），
  `half_open` 表示冷却结束、正在用单个探针复位（无需重启）。打开后每
  `DB_CIRCUIT_COOLDOWN_SECONDS` 自动尝试恢复。
- DB 探测受 `HEALTH_DB_TIMEOUT_SECONDS` 约束：连接池被写突发占满时快速返回
  `disconnected`，不会拖垮健康端点（外部告警探针预算 5s）。

### Gateway 通道运维（`EMSXVIEW_GATEWAY_MODE=on`）

`on` 模式后端行情/参考数据完全依赖 `emsx-gateway`（默认 `http://127.0.0.1:8101`），按 ADR 设计网关故障时**不自动回落直连**。网关中断时，尚未取到的 `fxRate` / `dollarValueUsd` / `pctChange` 等行情增强字段会保持为空或缺失（`adv5d` 优先来自日度库查询，网关中断不必然为空；MonitorBoard 仅在核心行情字段（`$Value` / `%Change` / `FX Rate`）为空/无效时显示 Data Incomplete 告警，`ADV 5D` / `Odd Lot` 等辅助输入缺口仅显示低优先级提示；若断链前缓存已冻结，界面可能继续显示陈旧值，应结合健康检查判断）。

以下为特定 Windows 部署环境（本机，2026-12-23）注册的计划任务，非仓库自带能力：

| 任务 | 频率 | 作用 |
|------|------|------|
| `EMSXGateway-Watchdog` | 每 5 分钟 | 经 `scripts\ops\run-hidden.vbs` 隐藏运行 `<pipeline-repo>\scripts\ops\gateway_watchdog.ps1`，健康检查 + 掉线/降级自动拉起（不弹出命令行窗口） |
| `EMSXGateway-DailyRestart` | 每日 06:50 | 经 `run-hidden.vbs` 隐藏运行 `<pipeline-repo>\scripts\ops\gateway_restart.ps1`，盘前重启网关避免长连接退化 |
| `EMSXView-Platform-Alert` | 每 2 分钟 | 经 `run-hidden.vbs` 隐藏运行 `<pipeline-repo>\scripts\ops\platform_alert.ps1`，网关不可达/平台断开/缓存冻结告警 |

> 计划任务统一使用 `wscript.exe //B //Nologo <repo-root>\scripts\ops\run-hidden.vbs ...` 启动（任务的“起始于”需设为 `<repo-root>`，或直接使用绝对路径）：`run-hidden.vbs` 以隐藏窗口（window style 0）运行 PowerShell 并透传退出码，巡检过程不会闪现命令行窗口，也不会抢占焦点。若未来要彻底取消定时进程，可改为常驻后台服务（需管理员权限安装 Windows 服务/NSSM）。

手动恢复与验证：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File <pipeline-repo>\scripts\ops\gateway_restart.ps1
Invoke-RestMethod http://127.0.0.1:8101/api/gw/v1/health   # 期望 mktdata_session=up, connected=true, refdata_session=up
```

> **`refdata_session=connecting` 不等于平台断开**：网关的 refdata 会话是懒连接，进程启动后尚未收到任何 `/refdata` 请求时状态为 `connecting`（`/health.connected` 随之是 `false`）。闲置期（无订单且 backend 刚重启）下游不会主动发 refdata 请求；`gateway_watchdog.ps1` / `platform_alert.ps1` 在判定前会主动发一次轻量 `EURUSD Curncy` `PX_LAST` 探针，把 `connecting` 解析为 `up`/`down`，避免误报 `GATEWAY_PLATFORM_DOWN` 或反复重启（2026-12-25 修复）。真正的平台故障表现为探针后 `refdata_session=down`、`connected=false`、`GATEWAY_PLATFORM_DOWN`/`BACKEND_BLOOMBERG_DOWN` Critical 告警。

网关恢复后后端 WS 行情自动重连（≤30s）、refdata 熔断 60s 后自动重试并回填订单字段。

### Frontend Health
```bash
# Check frontend is serving
curl http://<host>:<FRONTEND_PORT>

# Should return HTML content
```

## Logging

### Log Locations
- **Backend Structured Logs**: `logs/emsx_api.log` 及其轮转文件
- **Frontend Dev Output**: Vite 终端输出
- **Service Wrapper Output**: 由 service-manager 或启动终端承接，不保证单独生成固定文件名

### Viewing Logs
```powershell
# View recent backend logs
Get-Content logs\emsx_api.log -Tail 50

# View all logs via service manager
powershell -ExecutionPolicy Bypass -File "service-manager.ps1" logs
```

## Troubleshooting

### Issue: Backend fails to start
**Symptoms**: Port 3000 not responding

**Solutions**:
1. Check if port is already in use:
   ```powershell
   netstat -ano | findstr :3000
   ```

2. Kill existing process:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "service-manager.ps1" stop
   ```

3. Check Python dependencies:
   ```bash
   cd backend/api
   pip install -r requirements.txt
   ```

### Issue: Frontend fails to start
**Symptoms**: Port 5173 not responding

**Solutions**:
1. Install Node dependencies（npm workspaces：在**仓库根**执行；依赖提升到根 `node_modules`，frontend 与 ExecutionView 共用）:
   ```bash
   npm install
   ```
   桌面快捷方式启动器会在前端依赖缺失时自动执行上述命令（日志见 `logs/vite-startup.log`）；自动安装失败时再按本节手动排查。

2. Check for port conflicts:
   ```powershell
   netstat -ano | findstr :5173
   ```

### Issue: Frontend can't connect to backend
**Symptoms**: Frontend shows connection errors

**Solutions**:
1. Verify backend is running:
   ```bash
   curl <API_BASE_URL>/api/health
   ```

2. Check CORS configuration in backend `.env`:
   ```
   ALLOWED_ORIGINS=http://<host>:<FRONTEND_PORT>,http://<host>:80
   ```

3. Restart both services:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "service-manager.ps1" restart
   ```

### Issue: Market View 标签页所有数据面板报 500 / "MarketView service unavailable"

原因：MarketView 微服务（`:8001`）未启动。前端 `/api/marketview/*` 由 Vite 代理转发，
上游不可达时代理返回 500——不是数据问题，也不是后端异常。

桌面快捷方式（`scripts/deploy/launch-emsxview.ps1`）与 `emsxview.bat start` 都会拉起该服务；
自 2026-12-07 起两条路径共用 `service-manager.ps1` 的 `start-marketview` 动作（幂等）。
若仍报 500，先看 `logs/service/marketview-*.log` 的最新一份。

```powershell
# 1) 看状态（MarketView 段应显示 RUNNING / READY）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/ops/service-manager.ps1 status -Environment dev

# 2) 拉起（幂等：已在运行会直接返回）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/ops/service-manager.ps1 start -Environment dev

# 3) 单独启动（排查用）
cd MarketView; python main.py     # 日志：logs/service/marketview-*.log
```

判据：`curl http://localhost:8001/openapi.json` 返回 200 即服务就绪；若端口被占但
`/openapi.json` 无响应，说明是被别的进程占用，先 `stop` 或手工释放端口。

### Issue: Services start but stop immediately
**Symptoms**: Processes start then exit

**Solutions**:
1. Check backend logs for errors:
   ```bash
   cat logs/backend-*.log
   ```

2. Verify Bloomberg connection (if required):
   ```bash
   # Check BLOOMBERG_HOST in .env
   ```

3. Run backend manually to see errors:
   ```bash
   cd <repo-root>/backend/api
   python main.py
   ```

## Advanced Usage

### Custom Startup Delay
Edit `scripts/ops/service-manager.ps1`:
```powershell
$Config = @{
    Backend = @{
        StartupDelay = 5  # Increase if backend is slow
    }
    Frontend = @{
        StartupDelay = 10  # Increase if frontend is slow
    }
}
```

### Custom Ports
Edit `backend/.env`:
```
API_PORT=3001  # Change from default 3000
```

Edit `frontend/vite.config.ts`:
```typescript
server: {
    port: 5174,  // Change from default 5173
}
```

Then update `scripts/ops/service-manager.ps1`:
```powershell
$Config = @{
    Backend = @{
        Port = 3001
    }
    Frontend = @{
        DevPort = 5174
    }
}
```

### Windows Service Installation
To run as Windows Service (auto-start on boot):

1. Install NSSM (Non-Sucking Service Manager)
2. Create service:
   ```batch
   nssm install EMSXViewBackend "python" "<repo-root>\backend\api\main.py"
   nssm install EMSXViewFrontend "node" "<repo-root>\frontend\node_modules\vite\bin\vite.js"
   ```

> `<repo-root>` 需替换为实际仓库根（即包含 `.emsxview-root` marker 的目录，由 `Find-EmsxviewRoot` 解析得到），禁止写死具体磁盘路径。`ExecutionView\` 子目录已不再存在（2026 年 5 月重构后并入 `backend/api/`）；本节命令的 entry point 须使用 `main.py` 而非历史版本中的 `start_server.py`。

## Script Reference

### service-manager.ps1
Main PowerShell script with comprehensive service management.

**Parameters**:
- `Action`: start, stop, restart, status, logs, kill
- `Environment`: dev, prod
- `VerboseOutput`: Switch for detailed output

**Examples**:
```powershell
# Start in production mode with verbose output
.\service-manager.ps1 start -Environment prod -VerboseOutput

# Force kill all related processes
.\service-manager.ps1 kill

# Show recent logs
.\service-manager.ps1 logs
```

### Batch Files
- `emsxview.bat [start|stop|restart|status]`: unified entry in the repo root（默认 `status`；退出码透传自 `service-manager.ps1`）
- `relaunch_service.bat`: double-click wrapper — restart + wait for frontend + open the page

### relaunch_service.bat
One-click restart wrapper that delegates to `service-manager.ps1 restart` and waits for frontend readiness.
（仓库根实际文件名为 `relaunch_service.bat`，与早期文档中提到的 `重启服务.bat` 对应。）

## Best Practices

1. **Always use service manager**: Don't start services manually to ensure proper synchronization

2. **Check status before restart**: Use `status` action to verify current state

3. **Monitor logs**: Check logs when issues occur

4. **Graceful shutdown**: Always use `stop` action rather than killing processes manually

5. **Port cleanup**: If services crash, use `kill` action to clean up ports

6. **Environment consistency**: Use same environment (dev/prod) for both services

## Support

For issues or questions:
1. Check logs in `logs/` directory
2. Verify configuration in `.env` files
3. Run status check: `emsxview.bat status`

## 降级路径（Degradation Paths）

主路径失败时的已知降级行为（均经代码核实）：

| 触发条件 | 降级行为 | 用户感知方式 |
|----------|----------|--------------|
| `fill_bdib.db` 文件缺失 | TCA 查询/时序查询返回**空结果**（`tca_query_builder.py` 捕获 `FileNotFoundError`） | 响应为空页/空时序 + WARNING 日志 |
| 分析库任一文件/表缺失 | 可用性探测降级为 `False`（`tca_query_service.py`） | API 返回空数据 + WARNING 日志 |
| 报告导出时 BDIB 健康扫描超时/异常 | 附录降级为**跳过**，报告主体照常生成（`monitoring/bdib_health.py`，守护线程 + 超时控制） | 导出的 HTML 缺 BDIB 缺口附录 + WARNING 日志 |
| CostView 查询缓存 Redis 连接失败 | 降级为**直连查询**（`tca_cache.py` get/set 处 try/except） | 响应变慢，无数据差异 |
| Bloomberg 会话未连接 / DB 断开 | `GET /api/health` 返回 `success=false` + 组件状态串 | 健康检查响应 + `bloomberg=..., database=...` 消息 |
| 运营库连接池瞬时耗尽（写突发 + 重查询并发） | 写熔断：连续失败达阈值 → 暂停落盘（内存继续）；冷却后 half-open 单探针自动复位，无需重启。`/api/health` 的 DB 探测 2s 超时降级，不拖垮存活探针 | `/api/health` 的 `database.write_errors` / `circuit_state`；WARNING `persist_* failed (err#N)` |
| `ENABLE_DB_PERSISTENCE=false` | RepositoryProvider 回退**内存存储**（重启即失） | 无持久化，重启数据丢失 |
| 数据管道 Runner 不可达 / 已在运行 | 代理返回失败 / `pipeline already running`（§3.2） | `ApiResponse.error` 字段 |
| `TCA_ORDER_AGG_ENABLED=0` | `/api/tca/analyze-orders` 返回**空列表** | 订单聚合页无数据 + `capabilities` 端点可见开关状态 |
| `TCA_EVAL_ENABLED=0` | `/api/tca/evaluation/report` 返回 `enabled=false` 的**显式不可用**（不回退到未校验的均值比较） | 评估页提示「评估层未启用」 |

**精度损失声明**：上述降级均为"缺数据 → 空结果/缺附录"，**不存在静默的数值精度替换**；报告口径的固有缺口（非降级、属数据源硬缺口）见 [docs/report-tca-known-limitations.md](../report-tca-known-limitations.md)。

---
