# 235 — 读侧与灰度

> L3 | 权威：235 子规格的范围与验收 | 不权威：契约正文（见 `platform_data/contracts/intraday_store_contracts.py`）
>
> 父计划：057 §4.0 三层时效数据层延伸（独立项）｜分支：`235-intraday-read-gray`｜依赖：234（管道 J1/J3/promote 已合并）

## 1. 问题

234 已实现管道侧采集与 promote，但读侧仍会把 `forming` 的 10 秒桶当成可消费数据，manifest 的 `market`/`trade_date` 也未进入新鲜度响应；`data_status` 不足以让前端区分「当日临时」与「正式」。第三批需要把这些只读消费面补齐。

## 2. 方案（P2 三栏）

| 理论依据 | 技术方案 | 检验方法 |
| --- | --- | --- |
| 只有已结束的 10 秒桶才是稳定 bar | `read_bars_window()` 过滤 `forming`，兼容旧 J2 bar 的 NULL `bar_state` | 新增单测断言 forming 被排除、NULL 保留 |
| manifest v3 维度必须透传到 freshness | `_dataset_status()` 解析 `market`/`trade_date`，`freshness()` 原样返回 | 新增 manifest v3 单测 |
| 消费方必须显式知道数据来源性质 | `IntervalSeries` 增加 `data_status`；`data-freshness` 返回 `provisional` 与 `market` | 读侧测试 + 后端契约测试 |
| 灰度不会自动关闭重拉 | 保持 234 的 `EMSXVIEW_INTRADAY_PROMOTE=false` 默认；本批不改默认值，不写生产数据 | 开关默认值检查；文档声明 |

## 3. 范围锁

**EMSXView**

- `data_access/storage/intraday_store_reader.py`：manifest v3 解析、`read_raw_fills()`、bar `final` 过滤、freshness 维度。
- `backend/api/services/interval_series.py`：`data_status` 字段。
- `CostView/api/routers/costview.py`：`data-freshness` 返回 `data_status` 与 `market`。
- `backend/api/tests/test_intraday_store_reader.py`：新增两项回归测试。
- `specs/235-intraday-read-gray/plan.md`、`specs/057-execution-decision-loop/tasks.md`。

**EMSXDataPipeline**

- 本批不改运行时代码；第三批 worktree 仅用于同步 doc 状态（如需要），无实际文件改动则直接清理。

**不做**：新 WS / Runner 端点、前端组件改动、改默认开关、盘中写正式表、全市场轮询。

## 4. 验收（P4）

- `python -m pytest backend/api/tests/test_intraday_store_reader.py -q` 全绿。
- `python scripts/doc_check.py` 退出 0；`python scripts/audit_doc_drift.py` 无漂移。
- 两仓 CI 全绿后 squash 合并并清理 worktree / 分支。

## 5. 已知限制

1. 读侧 `provisional` 标记用于提示，不替代交易机影子对账；未通过前 `EMSXVIEW_INTRADAY_PROMOTE` 必须保持默认关闭。
2. 旧 J2 bar 的 `bar_state IS NULL` 被视为稳定数据保留，确保既有区间序列不回退。
3. 本批不改前端展示样式；前端消费 `data_status` 可在后续按需迭代。
