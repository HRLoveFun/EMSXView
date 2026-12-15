# Agent 工作流规则（作业节奏与等待）

> 定位：约束 AI 代理（CodeBuddy / Claude Code / Cursor 等）在本仓库**执行作业时的等待、并行复核与重试/护栏行为**。
> 与 [`docs/spec/git-workflow.md`](../../docs/spec/git-workflow.md)（多任务并行 / worktree / hooks / 并发纪律，含 §4.10「收工即提交或走 `wt-finish`」与 §5 收工检查项）互补：本文件只管等待节奏、并行复核、重试上限与质量护栏，其余不重复、不另立规则。

---

## 1. 等待与轮询节奏（★ 每 5 秒一次）

**凡需要等待外部状态变化后再决策的步骤，一律每 5 秒检查一次**：既不用更长间隔空转，也不无间隔忙等。

| 场景 | 规范命令 |
|---|---|
| PR 的 CI 门禁 | `gh pr checks <编号> --watch --interval 5` |
| 先判断检查是否已启动 | `gh pr checks <编号>`（不阻塞；未启动则 5 秒后重查） |
| Actions run 详情 | `gh run watch <run-id> --interval 5` |
| 服务 / 端口 / 进程就绪 | 5 秒间隔轮询至就绪或超时 |

约束：

- 轮询一律用**只读**命令；拿到一次完整结果后再决策，不在等待过程中穿插无关写操作。
- 以**退出码**作为门禁判定（`gh pr checks --watch` 全绿才继续合并），不靠人工目测输出。
- 超时仍未到终态时，报告当前状态并停止等待，不无限空转。

## 2. 复核与 CI 并行（P0-3）

快速自检通过（`python scripts/devtools/self_check.py`，受影响范围）后立即：

1. push 分支并创建 **draft PR**（`gh pr create --draft`），让 CI 先跑；
2. 同时启动/等待代码复核（`code-review` 或子 agent 复核）；
3. 用通知/异步等待，**不要用 `sleep 60`/`sleep 90` 空等**，也不要把复核与 CI 排成串行；
4. 复核返回需要修复时，直接修改并追加提交到**同一 PR 分支**（CI 会因 `cancel-in-progress` 自动重跑），修复后只重跑受影响范围，不重跑整套复核；
5. CI 全绿、无未解决评审意见且复核问题收口后，`gh pr ready`（若为 draft）再合并。

等待期间的纪律：

- 除上述「复核意见修复」外，等待期间**不得**修改工作树（尤其禁止穿插 `git add` / `git commit` 无关改动），避免与他人在途作业交错。
- 连续多次轮询仍为 `pending` 且明显超过近期 Job 耗时（实测前后端约 1.5–2 分钟，边界审计约 20s）时，先取一次 run 详情再决定是否继续等待。
- 合并、删除分支、删除 worktree 等动作的约束仍见 [`docs/spec/git-workflow.md`](../../docs/spec/git-workflow.md) §5、§9、§10（破坏性动作永不自动）；同目录并发与会话独占锁见同文件 §4.8、§10。

## 3. 权限分类器 / 网络抖动重试上限

- `gh pr create` / `gh pr merge` 等命令被 auto-mode classifier 以 `Stage 2 classifier error` 等瞬时原因拦截时，**最多重试 1 次**；仍失败就记录原因、保持现有状态，在最终回复里给出待执行命令，不连续重试数分钟。
- PR 描述优先写入临时文件并用 `--body-file`，避免超长 heredoc 命令反复触发分类器/引号问题。
- 上下文/分支状态明确时不要重复尝试同一失败命令；先看输出与 `gh pr view` 当前状态。

## 4. 质量护栏（P2）

- `self_check.py` 打印高风险标记（`data-access` / `contract` / `auth-compliance` / `sql-db` / `boundary` / `golden`）时：保留深档复核与对应全量测试，不得以缩小范围为由跳过；AP 零容忍、boundary/golden 测试不被增量自检替代。
- 每类任务收尾可记录一条流程指标（`python scripts/devtools/metrics.py record ...`），用于按 2–3 周窗口回看复核耗时与确认发现数。
