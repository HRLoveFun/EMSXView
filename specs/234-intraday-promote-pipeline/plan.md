# 234 — 管道 J1/J3/promote 作业

> L3 | 权威：234 子规格的范围与验收 | 不权威：契约正文（见 `platform_data/contracts/intraday_store_contracts.py`）、ADR 正文（见 `docs/spec/adr/0023-intraday-store-contract.md`）
>
> 父计划：057 §4.0 三层时效数据层延伸（独立项）｜分支：`234-intraday-promote-pipeline`｜依赖：233（v3 契约已合并）

## 1. 问题

233 冻结了 v3 形状，但盘中库还没有 J1 原始成交载荷与 J3 同源 10 秒 bar 的实际采集；现有 S5 复用分支也不写正式库，日更缺当日数据仍会重拉。需要按「盘中只写临时库、盘后由日更 promote」实现双通道，且默认关闭、小池灰度。

## 2. 方案（P2 三栏）

| 理论依据 | 技术方案 | 检验方法 |
| --- | --- | --- |
| 原始成交必须保留 36 列载荷与审计链，清洗投影不能当正式层 | `raw_fills_job.collect_raw_fills()` 注入 fetcher，按 `[水位−重叠, now]` 拉 GetFills，列严格对齐 `intraday_raw_fills` | `test_promote.py` 断言审计顺序；全量 pytest |
| 同源 10 秒 bar 在窗口结束前可变，结束后才定稿 | `bar_request_job` 用 `IntradayBarRequest` 拉 10 秒 bar；`upsert_bars()` 让 forming 覆盖、final 冻结；小池默认空 | final/forming 冻结单测；同源 source 过滤 |
| promote 是日更内部动作，不在盘中写正式表 | `promote.py` 只由 `daily_update.py` 与 S5 调用；raw fills 按既有三步骤写审计，bars 只 promote 同源 final | 审计顺序与同源过滤单测；失败不推进水位 |
| 稳态不重复拉取，灰度期保留影子对账 | `INTRADAY_PROMOTE_ENABLED` 默认关闭；S5 先 promote，成功写 `raw_bdib` 后跳过 Bloomberg；未通过影子对账不得关闭重拉 | 开关默认关闭断言；无 final 行回落路径 |

## 3. 范围锁

**EMSXDataPipeline**

- `DataPipeline/config.py`：三个默认关闭的开关 + 小池 ticker / market。
- `DataPipeline/intraday/store.py`：三个唯一索引 + `upsert_bars()`。
- `DataPipeline/intraday/raw_fills_job.py`、`bar_request_job.py`、`promote.py`：新增作业模块。
- `DataPipeline/intraday/jobs.py`：按开关接入 J1/J3 与 manifest 的 `market`/`trade_date`。
- `DataPipeline/orchestration/stages_process.py`：S5 先 promote final bar，失败回落 Bloomberg。
- `scripts/daily_update.py`：Stage A 前 promote raw fills，失败显式传导。
- `DataPipeline/tests/intraday/test_promote.py`：新增回归测试。
- `STATUS.md`、`docs/DATABASE_MANUAL.md`、`docs/TECHNICAL_GUIDE.md`、`docs/spec/contracts/CHANGELOG.md`、`docs/spec/contracts/HANDOFF.md`。

**EMSXView**

- `specs/234-intraday-promote-pipeline/plan.md`
- `specs/057-execution-decision-loop/tasks.md`
- `docs/EMSXDataPipeline-TECHNICAL_GUIDE.md` 副本版本史。

**不做**：新增 WS / Runner 端点、读侧适配器改动、mktdata tick 聚合 bar、网关 bar 接口、盘中写正式表、全市场 10 秒轮询。

## 4. 验收（P4）

- `pytest DataPipeline/tests/intraday -q` → `59 passed`。
- 全量 `pytest -q` 与 `scripts/doc-check.ps1` 退出 0。
- `python scripts/doc_check.py`、`python scripts/audit_doc_drift.py` 退出 0。
- 灰度前必须在交易机逐行对账盘中 10 秒 bar 与次日全量 BDIB；未通过前保持 `EMSXVIEW_INTRADAY_PROMOTE=false`，日更仍重拉。

## 5. 已知限制

1. `IntradayBarRequest` 不返回成交额，临时以 `close × volume` 填充 `value`；影子对账未通过前不得 promote 为正式数据，实际默认关闭。
2. `intraday_raw_fills` 的隔离行保留在盘中库但不 promote，避免未知交易所污染正式表；隔离原因写入 `quarantine_reason`。
3. 本批只实现管道侧采集与 promote；读侧 `data_status` 与小池灰度开关消费在 235 交付。
