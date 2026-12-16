# EMSXView 前后端 API 通信接口契约

> L2 | 权威：后端端点、请求/响应与错误码规范 | 不权威：跨模块 TS↔Python 契约（见 `docs/schema-contract.md`）、端点实现（见 `backend/api/routers/`）

> **文档版本**: 1.0.0  
> **创建日期**: 2026-05-28  
> **适用范围**: 前端 `frontend/` ↔ 后端 `backend/api/`  
> **通信方式**: RESTful API + WebSocket

---

## 目录

1. [通信架构](#1-通信架构)
2. [标准响应格式](#2-标准响应格式)
3. [认证机制](#3-认证机制)
4. [端点总览](#4-端点总览)
5. [Core 路由详述](#5-core-路由详述)
6. [WebSocket 实时流](#6-websocket-实时流)
7. [NDJSON 批量流式接口](#7-ndjson-批量流式接口)
8. [错误码规范](#8-错误码规范)
9. [共享枚举](#9-共享枚举)

---

## 1. 通信架构

```
┌──────────────────────┐       HTTP/HTTPS (REST)        ┌──────────────────────┐
│    Frontend (React)   │ ◄─────────────────────────────► │   Backend (FastAPI)   │
│    frontend/           │         /api/*                 │   backend/api/        │
│                        │                                │                       │
│    Auth: JWT Token     │       WebSocket               │   Port: 3000           │
│    stored in            │ ◄─────────────────────────────► │                       │
│    localStorage         │         /ws/*                 │                       │
└──────────────────────┘                                └──────────────────────┘
```

### 开发环境

> 占位符约定见 [index.md §5](index.md#5-占位符与可配置参数约定)：`<host>` 默认 `localhost`，`<API_PORT>` 默认 3000（`API_PORT`），`<FRONTEND_PORT>` 默认 5173。

| 配置项 | 前端口址 | 后端地址 |
|--------|----------|----------|
| Dev Server | `http://<host>:<FRONTEND_PORT>` | `<API_BASE_URL>` |
| WebSocket | `ws://<host>:<FRONTEND_PORT>/ws/orders` (Vite proxy) | `ws://<host>:<API_PORT>/ws/orders` |

- Vite 开发服务器将 `/api/*` 和 `/ws/*` 代理到后端 `<API_BASE_URL>`
- 前端通过 `VITE_API_URL` 环境变量控制 API 基础路径

### 生产环境 (Docker + Nginx)

```
Browser → Nginx (:80) → Frontend (static files)
                       → /api/* → Backend (:3000)
                       → /ws/*  → Backend (:3000)
```

---

## 2. 标准响应格式

### 成功响应

```json
{
  "success": true,
  "data": { /* 业务数据 */ },
  "message": "操作成功描述",
  "timestamp": "2026-05-28T14:30:00"
}
```

### 错误响应

```json
{
  "success": false,
  "error": "错误描述",
  "data": null,
  "message": null,
  "timestamp": "2026-05-28T14:30:00"
}
```

### 前端类型定义

```typescript
// frontend/src/shared/types/index.ts
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}
```

### 后端 Schema (Pydantic v2)

```python
# backend/api/schemas/common.py
class ApiResponse(BaseModel):
    success: bool
    data: Optional[Any] = None
    error: Optional[str] = None
    message: Optional[str] = None
    timestamp: str = Field(default_factory=lambda: datetime.now().isoformat())
```

---

## 3. 认证机制

### JWT Bearer Token

所有 API 端点（标记为 `🔒`）需要 JWT 认证，公开端点（标记为 `🌐`）无需认证。

**流程**:
1. `POST /api/auth/login` 获取 `access_token`
2. 前端存储 token 于 `localStorage` (key: `emsx_token`)
3. 后续请求 Header: `Authorization: Bearer <token>`

**Token 配置**:
- 算法: HS256
- 有效期: 默认 480 分钟 (8 小时)
- 密钥: `JWT_SECRET` 环境变量

**前端 Token 管理** (`frontend/src/shared/services/token-service.ts`):
```typescript
export const tokenService = {
  setToken: (token: string) => localStorage.setItem('emsx_token', token),
  getToken: () => localStorage.getItem('emsx_token'),
  clearToken: () => localStorage.removeItem('emsx_token'),
};

export function getAuthHeaders(): HeadersInit {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}
```

---

## 4. 端点总览

### Core Routers (始终加载)

| 路由模块 | 前缀 | 认证 | 端点数 | 说明 |
|----------|------|------|--------|------|
| Connection | `/` | 混合 | 5 | 服务信息、健康检查、Bloomberg 连接 |
| Auth | `/api/auth` | 混合 | 1 | 用户登录认证 |
| Orders | `/api/orders`, `/api/executions` | 🔒 | 11 | 订单 CRUD、批量路由、父执行管理 |
| Routes | `/api/routes` | 🔒 | 5 | 路由管理（查询/修改/取消） |
| Broker | `/api/broker` | 🔒 | 10 | 券商算法配置、参数字段注册表与推荐 |
| Route Plans | `/api/route-plans` | 🔒 | 3 | 路由计划管理 |
| Market Broker Mapping | `/api/market-broker-mapping` | 🔒 | 2 | 市场-券商映射配置 |
| MarketView | `/api/marketview` | 🔒 | 2 | 市场走势与股票池数据（快照 / 盘中特征） |
| Routing Decisions | `/api/routing-decisions` | 🔒 | 2 | 影子决策记录查询与覆盖率（DL-21/075、DL-22/214） |
| Realtime | `/ws` | 🔒 | 1 | WebSocket 实时订单/路由流 |
| Debug | `/api/debug` | 🔒 | 2 | 调试端点 |

### Optional Routers (可选加载，异常不影响核心功能)

| 路由模块 | 前缀 | 说明 |
|----------|------|------|
| CostView | `/api/tca`, `/api/costview` | TCA 分析、评分卡、制度分布 |
| CostView 评估 | `/api/tca/evaluation/report`, `/api/tca/broker-scores` | 综合评估报告（含 `ranking` / `pairing` / `broker_scores` 章节）与券商分项快照（DL-23/24）；分项不合成综评（D-5） |
| CostView Trader | `/api/tca/trader` | 交易员订单复盘台（订单列表 / 订单详情 / 同类 peer 分位 / CSV 导出 / 筛选项；210，只读）。列表 payload 含 `probes`（4 类可信度检查）与 `anomaly_summary`（订单级异常摘要）；peer 端点返回 8 维分位（两级口径、样本不足不给分位、10 分钟缓存）与改进提示（H1/H4/H7，未落地规则随 degraded 披露）；`/export` 流式返回 UTF-8-SIG CSV（orders 50k / fills 500k 上限，超限 422，失败码 `export_failed`） |
| CostView Brief | `/api/tca/brief` | 执行简报（订单级概览 / 买卖拆分 / 完成分桶 / 成本 / 重点订单 / 异常 / 数据缺口 + `route_stats` Route 级对照；230，只读）。时间范围 `today/prev/day/week/month/quarter/year`、显式 `start_date/end_date` 或单日 `trade_date`（三者互斥）；`auto` 在同一目标日内正式优先、缺该日再盘中，响应含 `resolution`、`data_status` 与双币字段（`*_usd` / `*_local` + `currency`/`currencies`；多币种本币合计为 `null`）；表缺失返回 `data_source_warning`，不把「查不了」伪装成「没有委托」 |

> 010-extract-pipeline：DatabaseView（`/api/db`）与 Execution History（`/api/history`）端点已迁独立项目 EMSXDataPipeline Runner，本仓库不再提供。

---

## 5. Core 路由详述

### 5.1 Connection Router (`🌐` / `🔒`)

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/` | 🌐 | API 根路径 — 服务信息、版本 |
| GET | `/api/health` | 🌐 | 健康检查（Bloomberg + 数据库状态） |
| GET | `/api/connection` | 🔒 | Bloomberg 连接状态详情 |
| GET | `/api/startup-status` | 🔒 | 分层启动状态（backend → Bloomberg → 订阅就绪） |
| POST | `/api/connection/reconnect` | 🔒 | 强制重连 Bloomberg |

**启动状态快照 (StartupStatusSnapshot)**:
```json
{
  "phase": "ready",
  "ready": true,
  "message": "All systems operational",
  "backend": { "httpReady": true, "uptime": 120 },
  "bloomberg": { "status": "connected", "lastConnected": "..." },
  "subscriptions": { "ordersInitPaintDone": true, "routesInitPaintDone": true, "ready": true }
}
```

### 5.2 Auth Router (`🔒`)

| 方法 | 路径 | 认证 | 请求体 | 说明 |
|------|------|------|--------|------|
| POST | `/api/auth/login` | 🌐 | `{ username, password }` | 返回 `{ access_token, token_type, user }` |

### 5.3 Orders Router (`🔒`)

#### 订单查询/管理

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/orders/status` | 订单订阅状态 |
| GET | `/api/orders?symbol=&side=&status=&orderType=&trader=...` | 查询订单（支持多条件过滤） |
| GET | `/api/orders/refresh` | 强制刷新订单列表 |
| POST | `/api/orders/modify` | 修改单个订单 |
| POST | `/api/orders/route` | 路由订单到券商（含合规检查） |
| POST | `/api/orders/{order_id}/cancel` | 取消订单 |

#### 批量操作

| 方法 | 路径 | 响应类型 | 说明 |
|------|------|----------|------|
| POST | `/api/orders/batch-update` | JSON | 批量更新多订单 |
| POST | `/api/orders/batch-route` | JSON / NDJSON | 批量路由（dryRun=true 返回 JSON，false 返回 NDJSON 流）；item 可选 `decisionId` / `rewriteReason`（DL-25/219） |

#### 父级执行 (算法交易)

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/executions` | 创建父级算法执行（TWAP/VWAP/POV） |
| GET | `/api/executions` | 列出所有活动执行 |
| GET | `/api/executions/{parent_id}` | 获取父级执行状态 |
| POST | `/api/executions/{parent_id}/command` | 控制命令（PAUSE/RESUME/CANCEL） |

### 5.4 Routes Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/routes?orderId=` | 查询路由（可选按订单 ID 过滤） |
| POST | `/api/routes/modify` | 修改单个路由 |
| POST | `/api/routes/{route_id}/cancel` | 取消单个路由 |
| POST | `/api/routes/batch-modify` | 批量修改路由（NDJSON 流） |
| POST | `/api/routes/batch-cancel` | 批量取消路由（NDJSON 流） |

### 5.5 Broker Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/trader-info` | 终端交易员身份 |
| GET | `/api/asset-class` | 按 ticker 解析 EMSX 资产类别 |
| GET | `/api/broker-strategies` | 券商可用策略列表 |
| GET | `/api/broker-strategy-info` | 券商×策略参数字段详情 |
| GET | `/api/broker-param-fields` | 参数字段注册表（时间/volume cap 字段名，只读；DL-16/220） |
| GET | `/api/brokers` | 资产类别下的可用券商 |
| GET | `/api/broker-algorithms` | 已存储的券商算法配置 |
| POST | `/api/broker-algorithms/refresh` | 从 Bloomberg 刷新券商算法配置 |
| GET | `/api/broker-algorithms/status` | 券商算法配置存储状态 |
| GET | `/api/broker-recommendations` | CostView 券商/策略推荐（只读） |

### 5.6 Route Plans Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/route-plans` | 获取所有路由计划 |
| POST | `/api/route-plans` | 创建路由计划 |
| PUT | `/api/route-plans/{plan_id}` | 更新路由计划 |

### 5.7 Market Broker Mapping Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/market-broker-mapping` | 获取市场-券商映射数据 |
| POST | `/api/market-broker-mapping` | 更新市场-券商映射数据 |

### 5.8 MarketView Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/marketview/snapshot?pool_id=&limit=&sort_by=` | 市场快照数据（需 Bearer token） |
| GET | `/api/marketview/intraday-features?tickers=&bucket_minutes=` | 日内特征数据（需 Bearer token） |
| GET | `/api/market-state/snapshot?tickers=&pool_id=` | 盘中市场状态快照；`pool_id` 由服务端展开整池白名单（整池不要用 tickers，避免超 8KB 握手行） |
| GET | `/api/market-state/thresholds` | MonitorBoard 默认阈值（版本化，当前 `monitor-thresholds-v2`）；响应 `data={version, monitor{dollarValueLow/dollarValueHigh/pctChangeBuy/pctChangeSell/pctChangeSellUp/pctChangeBuyDown/qtyAdvRatio}}` |
| WS | `/ws/market-state?tickers=&pool_id=&token=` | 每 5 秒推送市场状态；白名单可为 `tickers` 或 `pool_id`；与 REST 同源鉴权（`token` query，BYPASS_AUTH 时可省） |
| POST | `/api/market-state/subscribe` | 注册池内额外 mktdata 订阅；请求 `tickers`（可选 `priorities`），响应含 `accepted/rejected/total_extra`、`session_filtered`、`subscription_truncated`（DL-31/218） |

### 5.9 Debug Router (`🔒`)



| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/debug/memory` | 内存诊断信息 |
| GET | `/api/debug/subscription-state` | EMSX 订阅状态详情 |

### 5.10 Routing Decisions Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/routing-decisions?order_id=&limit=` | 按订单查询不可变影子决策记录（DL-21/075） |
| GET | `/api/routing-decisions/coverage?start_date=&end_date=` | 影子运行覆盖率（DL-22/214）：决策数 / 来源分布 / `BLOCK` 硬违例 / 实际路由关联率 / 无建议数 |
| GET | `/api/routing-decisions/weekly?start_date=&end_date=` | 影子周报（DL-22/215）：一致率 / 改写率与原因分布 / 覆盖率 / 硬违例 / 预期成本（缺估计时 `available=false`） |

开关 `EMSXVIEW_SHADOW_RUN_ENABLED` 默认关闭；关闭时无记录、无副作用。

### 5.11 Execution Monitoring Router (`🔒`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/execution/route-speed` | 活跃且 `filled > 0` 路由的实时执行速度快照（232）：默认覆盖全部算法族；区间参与率 vs vol cap、成交均价 vs 区间 VWAP 偏离等。可选 `family` 取 `ALGO_FAMILIES` 按族过滤；`include_all=true` 包含 `filled=0` 的活跃路由（人工核对） |

响应 `data`：`{as_of, family, include_all, thresholds{version,...}, summary{routes,evaluated,flagged,critical,warning,unavailable}, routes[]}`；无 `family` 过滤时 `family` 为 `"all"`。每条路由含 `route_elapsed_min`、`observed_min`、`baseline_at` / `baseline_volume` / `baseline_vwap` / `baseline_filled`、`interval_volume`、`interval_vwap`、`interval_participation`、`cap_ratio`、`market_close_at`、`vwap_dev`（`(Avg Px − Ivl VWAP) × sign × Filled`，BUY=-1 / SELL=+1，正=有利）、`vwap_dev_bps`、`flags[]`、`data_status{baseline,quote,vwap,volume,cap,schedule,window,deviation}`，并保留兼容字段 `speed_shares_per_min`、`planned_speed_shares_per_min`、`speed_ratio`、`ahead_pp`、`planned_minutes`；`market_close_at` 是交易所当日收市时刻（ISO UTC，半日市覆盖生效；交易所未知为 `null`），前端 `Remaining` 按它倒计时；`speed_shares_per_min ÷ amount × 100` 即面板 `Speed (%/min)`。`baseline_at` 是区间实际起点（ISO UTC，`since_first_sample` 时为首次采样时刻，不是路由创建时刻）。`data_status.baseline` 取 `since_route_start | since_route_start_bar | since_first_sample | none`；其中 `since_route_start_bar` 优先由盘中 `bars_10s_t0` 的 final 10s bar 回填到路由起点（`baseline_filled=0`，`deviation=ok`），已有 `since_route_start` 订阅锚点也会升级；bar 不可用时保留订阅样本基线。`volume` / `vwap` 取 `ok | missing | stale`；`stale` 表示该字段自身更新时间超过 120s（即使 BID/ASK 仍在刷新）。cap 缺失且参与率 ≥ `cap_missing_review_ratio`（默认 0.10）时 `flags[]` 会含 `CAP_MISSING`（severity=`info`，不计入 flagged）。不可得指标为 `null`，原因在 `data_status` 中标注（不插值、不猜数）。只读：不触发 Bloomberg 连接、不等待 INIT_PAINT。

---

## 6. WebSocket 实时流

### 连接

```
ws://<host>:<API_PORT>/ws/orders        # 默认 ws://localhost:3000/ws/orders
ws://<host>:<API_PORT>/ws/market-state  # 盘中市场状态推送（?token=... 鉴权）
```

两条 WS 使用独立连接处理：`/ws/orders` 通过 `realtime_gw` 广播订单/路由增量；`/ws/market-state` 不注册进订单广播表，只发送 `market_state` 快照（避免未授权/行情客户端收到订单数据）。两条 WS 均在 accept 后校验 token，失败关闭码 4401（BYPASS_AUTH=true 可省略 token）。

### 协议

基于 JSON 消息的双向通信，支持心跳保活和游标恢复。

### 消息类型

#### 服务端 → 客户端

| type | 说明 | 示例 |
|------|------|------|
| `connected` | 握手成功 | `{ "type": "connected", "cursor": 42, "timestamp": "..." }` |
| `replay_done` | 游标追赶完成 | `{ "type": "replay_done", "replayed": 5, "cursor": 42 }` |
| `snapshot` | 初始全量数据 | `{ "type": "snapshot", "entity": "order", "key": "123", "data": {...} }` |
| `update` | 增量更新 | `{ "type": "update", "entity": "route", "key": "456", "data": {...} }` |
| `delete` | 实体删除 | `{ "type": "delete", "entity": "order", "key": "123" }` |
| `pong` | 心跳响应 | `{ "type": "pong" }` |

#### 客户端 → 服务端

| action | 说明 |
|--------|------|
| `{ "action": "ping" }` | 心跳 |
| `{ "action": "replay", "cursor": 42 }` | 请求游标追赶 |

### 前端实时客户端

```typescript
// frontend/src/shared/services/realtime.ts
import { createRealtimeClient } from '@shared/services/realtime';

// url 由 VITE_API_URL 派生（如 http://localhost:3000 → ws://localhost:3000/ws/orders），端口经 API_PORT 配置
const client = createRealtimeClient({ url: `${import.meta.env.VITE_API_URL.replace(/^http/, 'ws')}/ws/orders` });

client.on('order', (event) => { /* 处理订单更新 */ });
client.on('route', (event) => { /* 处理路由更新 */ });
client.onStatus((status) => { /* connecting | connected | disconnected */ });

client.connect();
// client.forceReconnect();  // 强制重连（页面可见性恢复）
// client.disconnect();
```

### 连接参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| heartbeatMs | 15000 | 心跳间隔 (ms) |
| maxReconnects | 0 | 最大重连次数 (0 = 无限) |
| reconnectBaseMs | 1000 | 重连基础延迟 (指数退避，上限 30s) |

---

## 7. NDJSON 批量流式接口

批量操作接口（`/api/orders/batch-route`, `/api/routes/batch-modify`, `/api/routes/batch-cancel`）使用 `application/x-ndjson` 流式响应。

### 响应格式

```
{"status":"success","orderId":"123","message":"Routed to BROKER_A","details":{...}}
{"status":"blocked","orderId":"456","message":"Compliance check failed","details":{...}}
{"summary":{"total":2,"succeeded":1,"blocked":1,"failed":0}}
```

每行是一个独立的 JSON 对象，最后一行包含 `summary` 汇总对象。

### 前端消费

```typescript
import { streamNdjsonBatch } from '@execution/services/http-client';

await streamNdjsonBatch('/api/orders/batch-route', payload,
  (item) => { /* 处理每项结果 */ },
  (summary) => { /* 处理汇总 */ }
);
```

---

## 8. 错误码规范

| HTTP 状态码 | 含义 | 处理方式 |
|------------|------|----------|
| 200 | 成功 | 读取 `data` 字段 |
| 400 | 请求参数错误 / 合规检查失败 | 读取 `error` 字段 |
| 401 | 未认证 | 清除 token，提示重新登录 |
| 403 | 无权限（非允许交易者） | 显示权限错误 |
| 500 | 服务器内部错误 | 显示通用错误信息 |
| 502 | Backend 不可用 (Bloomberg) | 显示 Bloomberg 连接错误（前端自动重试） |
| 503 | 服务不可用 | 显示后端离线信息 |
| 504 | 网关超时 | 显示超时信息 |

### 前端错误处理策略

```typescript
// ExecutionView/module/services/http-client.ts
async function apiFetch<T>(path: string, options?: RequestInit): Promise<ApiResponse<T>> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: { ...getAuthHeaders(), ...(options.headers ?? {}) },
  });

  if (!response.ok) {
    if (response.status === 401) {
      tokenService.clearToken();
      return { success: false, error: 'Authentication expired' };
    }
    if (response.status >= 502 && response.status <= 504) {
      if (errorMsg.includes('Bloomberg')) {
        return { success: false, error: errorMsg };
      }
      return { success: false, error: 'Backend unavailable' };
    }
    return { success: false, error: errorMsg };
  }

  const data = await response.json();
  return data as ApiResponse<T>;
}
```

---

## 9. 共享枚举

前后端共享以下枚举值，保持类型一致性：

### OrderSide
| 前端 (TypeScript) | 后端 (Python) |
|------------------|--------------|
| `"BUY"` | `OrderSide.BUY` |
| `"SELL"` | `OrderSide.SELL` |

### OrderStatus
| 值 |
|-----|
| `NEW`, `ASSIGN`, `WORKING`, `PARTIAL`, `FILLED`, `CANCELLED`, `PENDING_CANCEL`, `REJECTED`, `COMPLETED`, `QUEUED`, `SENT`, `SUSPENDED` |

### OrderType
| 值 |
|-----|
| `LIMIT`, `MARKET`, `STOP`, `STOP_LIMIT` |

### TimeInForce
| 值 |
|-----|
| `DAY`, `GTC`, `IOC`, `FOK`, `GTX`, `GTD` |

### RouteStatus
| 值 |
|-----|
| `SENT`, `WORKING`, `PARTFILLED`, `PARTFILL`, `FILLED`, `CANCEL`, `CXLREQ`, `CXLREJ`, `CXLREP`, `CXLRPRQ`, `CXLRPRJ`, `REJECTED`, `DONE`, `QUEUED`, `HOLD`, `BUST`, `CORRECTED`, `REPPEN`, `ROUTE-ERR`, `OMS-PEND`, `A-SENT`, `ALLOCATED`, `OA-SENT` |

---

## 附录：前后端目录结构

```
EMSXView/
├── frontend/                       # 独立前端项目（壳层 + 共享层）
│   ├── src/
│   │   ├── app/                    # App.tsx / AppShell.tsx（模块编排）
│   │   ├── shared/
│   │   │   ├── services/           # 共享服务（realtime, token-service）
│   │   │   └── types/              # ApiResponse 等共享类型
│   │   └── components/             # shadcn/ui 共享组件
│   ├── vite.config.ts             # /api/*, /ws/* → <API_PORT>(默认3000) 代理
│   └── package.json
│
├── ExecutionView/module/           # 业务模块（仓库根级，与 frontend/ 平级；各自调用 /api/* 端点）
├── CostView/module/
├── MarketView/module/
│
├── backend/                        # 独立后端项目
│   ├── api/
│   │   ├── main.py                # FastAPI 入口
│   │   ├── routers/               # API 路由定义
│   │   ├── services/              # 业务逻辑
│   │   └── schemas/               # Pydantic 数据模型
│   ├── config/                    # Nginx, Prometheus, Grafana
│   └── docker-compose.yml         # 生产部署编排
│
└── docs/
    └── api-contracts.md           # 本文档 — API 契约规范
```

---

> **维护说明**: 新增 API 端点或修改现有端点 Schema 时，请同步更新本文档。前后端共享枚举值的修改需在两端保持一致性。


## Handoff 通道与 Redis 不可用

- Redis 后端 handoff 写入（MarketView→ExecutionView、ExecutionView→CostView、CostView→ExecutionView）采用 Lua 原子 newest-wins：仅在 `generated_at >= existing` 时覆盖，坏 JSON/缺字段视为可覆盖。
- handoff 读写遇到 Redis 连接/超时异常统一返回 `503` + `error=handoff_redis_unavailable`；参数校验错误（如 strategy_params 超限）仍返回 `422`。
- 前端 token 续期/清理通过 `emsx:token-changed` 事件通知，AppShell 以最新 token 重建实时 WS 连接。
