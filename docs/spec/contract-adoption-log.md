# 跨仓契约采用记录（Consumer Adoption Log）

> L2 | 权威：上游契约在本仓库的采用状态、消费者改动与门禁证据 | 不权威：契约正文（见上游 EMSXDataPipeline `docs/spec/contracts/`）

本表只记录**本仓库作为消费方**已接入的上游契约。每接入一条，追加一行；
`adopted` 的收口证据 = 本仓库代码 commit + 消费者门禁结果。两列的名称、类型、
单位与上游状态机一律以上游 `CCP-20261112-sqlite.tca_route_summary`、
`DATABASE_MANUAL` 与 `HANDOFF` 为准，本文件不复述、不复制表结构。

| contract id | class | 本仓库状态 | 接入 commit | 消费者门禁证据 |
|---|---|---|---|---|
| `sqlite.tca_route_summary` | A | `adopted`（2026-11-13） | `db5baf21` + `b4cbafaa` | `pytest CostView/tests -q` → `517 passed`；`pytest backend/api/tests -k contract -q` → `37 passed, 1 skipped, 667 deselected` |
| `intraday.store` | A | `adopted`（2026-12-10，v3） | `855ded83` | `pytest backend/api/tests/test_intraday_store_contract.py backend/api/tests/test_intraday_store_reader.py -q` 退出 0；`python scripts/doc_check.py` 退出 0；`cross_repo_contract_check.ps1 -RunTests` 退出 0 |

## `sqlite.tca_route_summary` — adv_20d / daily_volatility

- **缺失语义（本仓库消费约定）**：两列均可空。当日行情缺失、样本不足或旧 schema
  无列时，全链路保持 `None` / `NULL`，**禁止 0 填充**；前端显示「—」并在悬停
  提示「行情未就绪」。
- **消费者路径**：
  - 查询：`CostView/src/tca_query_builder.get_tca_route_summaries` 使用
    `SELECT *`，新列自动进入行字典；旧 schema 无列时按未知列容忍，不报错。
  - 接口：`TcaRouteSummary`（`platform_data/contracts/tca_contracts.py`）新增
    两字段；`CostView/api/routers/costview.py::_serialize_route` 原样下发。
  - 展示：`CostView/module/components/TcaOrderTable.tsx`（路由表两列）与
    `AnalysisView.tsx`（Selected Route Detail 两卡）；交易员详情
    `trader_service._routes_payload` 同步下发。
  - 环境分层：`monitoring/env_context.py` 优先取路由行两列，旧 schema / `NULL`
    时回退 `bdib_daily_summary` 的 `(ticker, 日期)` join（消除同事实双写路径）。
- **契约测试**：
  - `CostView/tests/test_tca_route_summary_contract.py`：临时 SQLite 造
    「新 schema 有列 / 旧 schema 无列 / 新 schema 但 NULL」三种情况，覆盖
    查询、服务映射、API 序列化与 NULL≠0；
  - `backend/api/tests/test_tca_route_summary_contract.py`：跨层形状与
    `None` 序列化镜像（随 `-k contract` 门禁执行）。
- **上游回报**：请上游在 `docs/spec/contracts/HANDOFF.md` 将该契约下游状态置
  `adopted`，并在 `docs/spec/contracts/CHANGELOG.md` 登记本仓库 commit
  `db5baf21` + `b4cbafaa` 与上述门禁结果。本仓库按任务约束未修改
  EMSXDataPipeline。

## `sqlite.index_constituent` — 指数成分池（2026-12-02）

- **消费者**：MarketView；`platform_data/adapters/index_pool.py`（只读
  `index_constituent.db`），`MarketView/pool_registry.py` 表优先、缺表回落
  `MarketView/pools/index_pools.json`。
- **接口**：`IndexPool` / `IndexPoolMember`（`platform_data/contracts/index_pool_contracts.py`）；
  响应透出 `source=table|config` 与 `as_of`，禁止把验证池当实时成分。
- **消费约定**：`member_name` / `currency` / `weight_pct` 可空（`INDX_MEMBERS`
  不提供），缺失保持 NULL，禁止 0 填充；`market_code` 由 `session_market`
  派生；同根多交易所保留本地后缀（SAN FP/SQ 等）。
- **契约测试**：`pytest MarketView/tests/test_pool_registry_table.py -q`（表源、
  缺表回落、默认池顺序）；`pytest MarketView/tests -q` → 103 passed。
- **门禁**：`python scripts/quality_gate.py --ruleset ap --quiet` 退出 0（AP 违规 0）。

