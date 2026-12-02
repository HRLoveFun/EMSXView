# MarketView Module

> L2 | 权威：市场走势模块结构、端点与数据来源 | 不权威：节点交付范围与限制（见 `docs/milestone-1-pretrade-board.md`）

> **Market Trend View** · 🟢 **Beta** · Independent Microservice (port 8001)

> 成熟度分级定义见主 [README.md §0](../README.md#0-模块成熟度分级契约定义)。定级 Beta 的证据：11 个端点、`python -m pytest MarketView/tests/ -q` 全绿、已知限制清单（[docs/milestone-1-pretrade-board.md](../docs/milestone-1-pretrade-board.md) §5）。

---

## 使命

**检查、更新股票池，监测股票池内标的**，把「今天该关注哪些票、这些票的意图是什么、执行难度多大、成本大概多少」算清楚。

- 观察轴：**标的 × 交易日**（市场走势）。
- **不碰下单路径**：不发送、不修改、不撤销订单/路由，不写任何库；只读数据、只做提示。
- 池内标的的量价指标、执行难度与成本参考值同屏展示（DL-29，`GET /api/marketview/pool-board`）；成本按「100 万美元名义额 → qty ÷ ADV20 参与率」估算，标注为池内横向比较而非订单级预测。

## 与 ExecutionView 的分工

两个视图共享同一批行情、基线与意图数据，但观察轴不同，**并存且不可互相替代**：

| | MarketView | ExecutionView |
|---|---|---|
| 观察轴 | 标的 × 交易日 | 订单/路由 × 执行区间 |
| 回答 | 该关注哪些票、意图是什么、难度多大、成本多少 | 这笔（这批）委托正在做得怎么样、偏离多少 |
| 数据 | 只读快照、基线、盘中特征 | 复用 MarketView 数据 + 订单生命周期 |
| 动作 | 只做提示 | 发送、修改订单/路由 |

## Architecture

```
MarketView/                      # Independent microservice
├── main.py                      # FastAPI app entry (:8001)
├── config.py                    # Service configuration
├── requirements.txt             # Python dependencies
├── routers/
│   ├── marketview.py            # snapshot / intraday-features / handoff
│   ├── export_orders.py         # pre-trade-orders（EMSX 导出解析）
│   ├── pretrade.py              # pretrade-board（意图 + 基线 + 状态 + 成本）
│   ├── baseline.py              # daily-baseline（60 日稳健分布）
│   ├── regime.py                # market-regime（事件与市场状态）
│   ├── pool_board.py            # pool-board（固定池量价/难度/成本同屏，DL-29）
│   └── monitor_board.py         # pools / monitor-board / ticker-detail（节点一监控台）
├── module/                      # 前端模块（仓库根级，与 frontend/ 平级）
└── tests/                       # 测试规模跑命令看，不写死数字
```

## Deployment

### Standalone (microservice mode)
```bash
cd MarketView
pip install -r requirements.txt
python main.py                    # Starts on :8001
```

> MarketView runs as a standalone service only. The merge-mode integration
> in `backend/api/` has been removed (Phase B3).

### Docker (production stack)

MarketView is a service in `backend/docker-compose.yml` and
`backend/docker-compose.host.yml`; Nginx routes `/api/marketview/*` directly
to it (the core backend does not mount those routes).

```bash
cd backend
docker compose up -d --build            # includes marketview + postgres + redis
# host-network deployment (Bloomberg on the host):
docker compose -f docker-compose.host.yml up -d --build
```

Required host settings (in `backend/.env` or the shell):

| Variable | Purpose |
|---|---|
| `JWT_SECRET` | Shared with core backend; MarketView fails closed without it |
| `EMSXVIEW_DATA_DIR` | Host path to the read-only data root, mounted at `/data` (e.g. `D:/db`) |
| `EMSXVIEW_EXPORT_INBOX_DIR` | Host path to the EMSX export inbox, mounted at `/export-inbox` |
| `MARKETVIEW_PORT` | Loopback-published port (default `8001`) |

The image installs `platform_data` and copies `data_access`, because both are
imported by the market adapters. Health probe: `GET /openapi.json` on :8001.

## Endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /api/marketview/snapshot` | 股票池检查与日度市场快照（池 / 筛选 / 排序） |
| `GET /api/marketview/intraday-features` | 盘中 BDIB bar 特征（按交易所本地时段分桶） |
| `GET /api/marketview/pre-trade-orders` | EMSX 导出解析与 PM 意图映射（DL-01） |
| `GET /api/marketview/pretrade-board` | 盘前单四路装配：意图 + 基线 + 状态 + 预期成本（DL-14） |
| `GET /api/marketview/daily-baseline` | 60 日稳健个股基线（DL-10） |
| `GET /api/marketview/market-regime` | 市场级状态与事件标记（DL-11） |
| `GET /api/marketview/pool-board` | 固定池池板：量价 + 难度分位 + 成本参考值（DL-29） |
| `GET /api/marketview/pools` | 可用固定池清单与摘要 |
| `GET /api/marketview/monitor-board` | 监控台高亮面板 + 监控表（节点一） |
| `GET /api/marketview/ticker-detail` | 行详情三联图数据（价格量分布 / 累计量 / 累计量占比） |
| `POST /api/marketview/handoff/execution` | 向 ExecutionView 发布提示性候选（不触发下单） |

> 实时状态与证券简称由 core backend 提供：`GET/POST /api/market-state/*`、`GET /api/securities/names`（本服务不重复实现）。

## Pool source (2026-12-02)

Pool priority is **table-first, config-fallback**:

1. `index_constituent.db` (pipeline-owned; seven pools: SPX 503 / HSI 95 /
   SHSZ300 300 / SXXP 600 / NKY 225 / KOSPI2 201 / AS51 201 → 2125 members);
2. `MarketView/pools/index_pools.json` when the DB/table is absent or empty.

Every response carries `source=table|config` and `as_of`; the JSON list must
never be presented as live index constituents. Cache invalidation is by DB
mtime, so a daily pipeline write is visible without restarting MarketView.
`MARKETVIEW_DEFAULT_POOL` selects the default pool (default `SPX`).

Live subscriptions are **not** full-pool: core keeps the full member list as
candidates and subscribes only open-market members inside the remaining
~900-ticker Bloomberg quota (budget = quota − order tickers − seeded extras),
allocated per market and unsubscribed at session close. Non-subscribed rows
still show bars/baseline.

The monitor table defaults to an **alerts** view when a pool has more than 20
rows (liquidity/volatility alerts or |move| ≥2%; data gaps alone do not
count), renders at most 100 rows, and provides ticker/name search plus an
**All** toggle to browse the full pool.

## Local dev with the React shell

The Vite dev server proxies `/api/marketview/*` to this service, so no Nginx is needed locally:

- proxy target = `VITE_MARKETVIEW_URL`（默认 `http://127.0.0.1:8001`；用 `127.0.0.1` 而非 `localhost`，避免 Node 把 `localhost` 解析成 IPv6 `::1` 而服务只监听 IPv4）
- core backend（`:3000`）不挂载 `/api/marketview/*`——只启动 core 时该页会全部 404

```bash
# 终端 1：MarketView
cd MarketView && python main.py

# 终端 2：前端壳
cd frontend && npm run dev
```

**鉴权**：受保护端点（`pool-board`、`handoff` 等）校验 Bearer JWT，密钥与 core backend 共用 `JWT_SECRET`。读取顺序为仓库根 `.env` → `backend/.env`（回退，兼容密钥只写在后端配置的既有部署）。默认 fail-closed（无密钥/无 token 一律 401）；本地开发可在仓库根 `.env` 设 `BYPASS_AUTH=true` 免注入 token，语义与 core backend 一致，生产必须保持 `false`。

生产环境由 Nginx 把同一前缀转发到 `MARKETVIEW_BASE_URL`（见下）。

## Dependencies

- `emsxview-platform-data` (pip editable install)
- Redis (for cross-process handoff in microservice mode)
- No Bloomberg EMSX session required
- No PostgreSQL required

## Data Flow

```
bdib_daily_summary / bdib_market_snapshot / 盘中库（SQLite，只读）
  → platform_data/adapters/（market / baseline / events）
    → MarketView/routers/*.py（FastAPI endpoint）
      → MarketView/module/MarketViewModule.tsx（UI，仓库根级模块）
        → Shell 共享层 handoff-api 发布提示性候选 → ExecutionView
```

## Nginx Routing

Implemented in `backend/config/nginx.conf` (bridge network) and
`backend/config/nginx-host.conf` (host network). The longest-prefix match
keeps MarketView traffic away from the core backend:

```nginx
location /api/marketview/ {
    # bridge:       http://marketview:8001/api/marketview/
    # host network: http://127.0.0.1:8001/api/marketview/
    proxy_pass http://marketview:8001/api/marketview/;
    proxy_read_timeout 600s;   # long BDIB / intraday queries
}
```

---

*Status: Independent microservice with Redis handoff to main EMSXView service.*
*Last verified: 2026-10-27（端点清单经 `MarketView/routers/*.py` 全量 grep 核实；成熟度与测试计数取自主 README §0）*
