# 240 — 234 超限 PR 重拆记录

> L3 | 权威：234 超限后重拆的子编号、PR 与验收记录 | 不权威：234/235 原子规格（见 `specs/234-*` / `specs/235-*`）
>
> 父计划：057 §4.0 三层时效数据层延伸（独立项）｜分支：`240-intraday-promote-tests-docs`｜依赖：234、235

## 1. 问题

234 管道仓 PR #65 实测为 12 files changed / 699 insertions，超过 `specs/057-execution-decision-loop/tasks.md:22` 的「单 PR 建议 ≤200 行 diff」。按该规程应拆成更多子编号与 PR。由于 #65 已 squash 合并进 `main`，采用非改写历史的 `git revert` 提交 `94041f4` 撤销该合并，再按依赖顺序拆成 236–240 五个 PR 重新落地。

## 2. 方案（P2 三栏）

| 理论依据 | 技术方案 | 检验方法 |
| --- | --- | --- |
| 超限 PR 应拆分，且已推送历史不得强推改写 | `git revert 4b16914 -m 1` 生成 `94041f4`，保留原合并与回退两条提交 | `git log` 可见 `4b16914` → `94041f4` → 五个重拆提交 |
| 每个 PR 不应超过 200 行 diff | 236=143、237=151、238=114、239=148、240=144 行 | 五个 PR 描述均记录实测 diff |
| 拆分不能丢失 234 的行为与测试 | 按依赖顺序恢复 raw fills job、bar request job、promote job、接线、测试与台账 | 五个 PR CI 全绿；240 定向 pytest 59 passed |

## 3. 范围锁

**EMSXDataPipeline**

- PR #66 / 分支 `236-intraday-raw-fills-job`：Config 开关、store 唯一索引与 `upsert_bars()`、`raw_fills_job.py`。
- PR #67 / 分支 `237-intraday-bar-request-job`：`bar_request_job.py`。
- PR #68 / 分支 `238-intraday-promote-job`：`promote.py`。
- PR #69 / 分支 `239-intraday-jobs-promote-wiring`：`jobs.py`、`stages_process.py`、`daily_update.py`。
- PR #70 / 分支 `240-intraday-promote-tests-docs`：`test_promote.py`、STATUS、技术指南、跨仓 CHANGELOG。

**EMSXView**

- 本 PR：新增本记录，`tasks.md` 增加 236–240 状态行。

**不做**：强推 `main`、改写原 PR #65 历史、变更 233/234/235 的功能边界、变更默认开关。

## 4. 验收（P4）

- 五个管道仓 PR #66–#70 均 CI 全绿并 squash 合并。
- 各 PR diff 均 ≤200 行：143 / 151 / 114 / 148 / 144。
- 管道仓 `main` 包含 `94041f4` 回退记录与五个重拆提交；功能内容与回退前一致。
- EMSXView `doc_check.py` 与 `audit_doc_drift.py` 退出 0。

## 5. 已知限制

1. 原 PR #65 仍显示 `MERGED`；后续 `94041f4` 回退与 236–240 重拆提交共同决定 `main` 的最终内容。
2. 234 的语义、默认关闭与小池灰度边界未变；重拆只修复 PR 大小问题。
3. 上线前仍需交易机影子对账，未通过前 `EMSXVIEW_INTRADAY_PROMOTE` 保持默认关闭。
