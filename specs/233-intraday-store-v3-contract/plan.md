# 233 — 盘中库 v3 契约与盘后 promote 边界

> L3 | 权威：233 子规格的范围与验收 | 不权威：契约正文（见 `platform_data/contracts/intraday_store_contracts.py`）、ADR 正文（见 `docs/spec/adr/0023-intraday-store-contract.md`）
>
> 父计划：057 §4.0 三层时效数据层延伸（独立项）｜分支：`233-intraday-store-v3-contract`｜依赖：用户 2026-12-10 三项确认

## 1. 问题

现有 `intraday-store-v2` 只有 7 张表：`intraday_fills` 是清洗后的 18 列投影，缺 `raw_fills` 的原生字段与 `fetch_log` 审计；`bars_10s_t0` 只有 11 列且无唯一索引，无法表达「当前 10 秒桶仍在形成」和「收盘后可直接提升为正式 bar」。因此需要先把契约、ADR 与两仓镜像测试升到 v3，为后续 J1/J3/promote 与读侧灰度留出可校验的形状。

跨仓门禁同时暴露存量漂移：上游 `gateway_schema.json` 已于 2026-12-03 将 `maxSubscriptions` 由 300 提到 2000，下游镜像与 `MAX_SUBSCRIPTIONS` 常量仍是 300，导致 `cross_repo_contract_check.ps1` 失败。本批按「发现即修」一并同步，不改变 v3 契约语义。

## 2. 方案（P2 三栏）

| 理论依据 | 技术方案 | 检验方法 |
| --- | --- | --- |
| 正式库只能接受同源、同口径数据；原始成交必须保留完整载荷与审计链 | 新增 `intraday_raw_fills`，列集与 `raw_fills` 的 33 列对齐，另加 `data_hash`、`source_run_id`、`quarantine_reason` | `backend/api/tests/test_intraday_store_contract.py` 断言列覆盖；管道镜像测试逐字比对 |
| 10 秒 bar 在窗口结束前可变，结束后才定稿；只有定稿行能 promote | `bars_10s_t0` 增加 `bar_state`、`as_of`、`watermark`；常量 `BAR_STATE_FORMING/FINAL` 与 `BAR_PROMOTE_SOURCE` | 契约测试断言新列与常量；后续批次用幂等与逐行对账验收 |
| 跨仓契约靠字面量镜像防漂移，先于实现冻结 | 两仓 `INTRADAY_TABLES` / `TABLE_COLUMNS` / 版本常量同步；`ADR-0023` 增 v3 修订；技术指南副本同步变更记录 | 两仓镜像测试、`python scripts/doc_check.py`、管道 `scripts/doc-check.ps1` 退出码 0 |
| 盘后 promote 是日更内部动作，不是盘中写正式表 | ADR 决策 5 明确：J1/J2 仍不写正式表；收盘后 S5 通过守卫后写 `raw_fills` / `raw_bdib` 并标 `source` | ADR 修订记录；后续批次回归 `formal-first` 与守恒审计 |

## 3. 范围锁

**EMSXView**

- `platform_data/contracts/intraday_store_contracts.py`
- `platform_data/contracts/__init__.py`
- `platform_data/contracts/gateway_schema.json`
- `platform_data/contracts/gateway_contracts.py`
- `backend/api/tests/test_intraday_store_contract.py`
- `docs/spec/adr/0023-intraday-store-contract.md`
- `docs/spec/memory.md`
- `docs/spec/contract-adoption-log.md`
- `docs/EMSXDataPipeline-TECHNICAL_GUIDE.md`
- `specs/057-execution-decision-loop/tasks.md`
- `specs/233-intraday-store-v3-contract/plan.md`

**EMSXDataPipeline**

- `DataPipeline/config.py`
- `DataPipeline/tests/intraday/test_contract_mirror.py`
- `tests/contracts/catalog.json`
- `docs/spec/contracts/CHANGELOG.md`
- `docs/spec/contracts/HANDOFF.md`
- `docs/DATABASE_MANUAL.md`
- `docs/TECHNICAL_GUIDE.md`
- `STATUS.md`

**不做**：新增运行时代码、改 `data_access/` 只读适配器、改 Runner 端点、改网关 bar 接口、盘中写正式库、全市场 10 秒轮询。

## 4. 验收（P4）

- EMSXView 契约/读侧定向测试：`21 passed`；后端契约子集：`42 passed, 833 deselected`。
- EMSXView `doc_check.py`：`0 FAIL / 1 WARN`（`config-vs-generated-data.md` 存量元信息头告警）；`audit_doc_drift.py`：`No documentation drift detected`；`quality_gate.py --ruleset ap --quiet`：AP 违规 0。
- 管道仓 `pytest tests/contracts DataPipeline/tests/intraday -q`：`76 passed`；契约目录单跑：`20 passed`；`scripts/doc-check.ps1`：`PASS (0 warnings)`。
- `cross_repo_contract_check.ps1 -ConsumerRepo <worktree> -RunTests`：上游 `20 passed`、下游 `42 passed`、`gateway.api` 内容一致，退出码 0。
- 两仓 PR diff 均 ≤200 行；本批只改契约/文档/测试与存量镜像同步，不含运行时写入路径。

## 5. 已知限制

1. `IntradayDatasetStatus` / `DataFreshness` 新增 `market`、`trade_date` 带默认值，旧 manifest 仍可解析；新字段的消费在第三批落地。
2. v3 只冻结形状，不实现 `IntradayBarRequest`、promote 或灰度开关；这些分别在 234、235 交付。
3. 同源 10 秒 bar 与次日全量 BDIB 的字段/竞价口径仍需交易机影子对账，未通过前不得关闭重拉。
