# EMSXView Scripts Directory

> L2 | 权威：自动化脚本清单与用途 | 不权威：CI 接线（见 `docs/spec/quality-gate.md` 与 `.github/workflows/`）

Quick-launch batch files for local development workflows.

## Directory Layout

```
scripts/
├── ci/                     # CI 专用替身
│   └── blpapi_stub/            Bloomberg API 桩（无 blpapi 许可的 CI 环境）
├── cleanup/                # 代码清理门禁（CL-xx 冗余 / PF-xx 性能热点）
├── quality_gate/           # 质量门禁（AP-xx 边界契约 / OE-xx 过度工程）
├── ops/                    # Operational scripts (service management, data ops)
│   ├── service-manager.ps1     Primary service lifecycle manager
│   ├── cleanup-logs.ps1        Log rotation / purge
│   ├── run-hidden.vbs          Hidden launcher for scheduled watchdog/alert tasks
│   └── 其余运维脚本（backup_ops_db.py / probe_intraday_freshness.py / reconcile_route_arrival.py 等，见目录）
│
├── qa/                     # 回检 CLI（只读运营 / TCA 库，输出归档 JSON）
│   ├── shadow_weekly_report.py     影子周报（DL-22/215）
│   └── signal_lift_report.py       信号与规则月度回检（DL-26/221）
│
├── devtools/               # Developer tooling
│   ├── export-localstorage-cache.js  Browser storage cache export
│   ├── self_check.py           本地增量自检统一入口（按改动范围选测；全量以 CI 为准）
│   ├── metrics.py              轻量流程指标 JSONL（logs/process_metrics.jsonl）
│   ├── loop_guard.py           PreToolUse 收敛护栏：拒绝同一 Bash 命令 180s 内第 3 次重复
│   ├── tests/                  上述工具自测（接入 CI 门禁工具自测）
│   └── wt-*.ps1                Git worktree 多任务并行工具集（ADR-0700；wt-gc 负责残留自动清理）
│
├── deploy/                 # Deployment & environment setup
├── diagnose/               # Diagnostic / troubleshooting scripts
├── hooks/                  # Git hooks 辅助脚本
├── mcp/                    # MCP knowledge server
├── reports/                # 报告生成器（generate_tca_report.py；输出受 .gitignore 管理）
│
│
└── audit_*.py              # 契约/数据路径/文档漂移/下划线访问审计（CI 边界门禁调用）
    doc_check.py            # 文档地图对账（七项：覆盖/元信息头/状态枚举/死链/失效词表），周报与本地手动执行
```

## Quick Reference

> 除注明「根目录」外，命令默认在 `scripts/` 目录执行；从仓库根执行时请加 `scripts/` 前缀。

| Use case                          | Command                                      |
|-----------------------------------|----------------------------------------------|
| Start / stop / restart / status   | 根目录 `emsxview.bat [start\|stop\|restart\|status]`（内部调 `ops\service-manager.ps1`） |
| Clean log files                   | `ops\cleanup-logs.ps1`                       |
| Create desktop shortcuts          | `deploy\create-desktop-shortcut.ps1`          |
| Check startup status              | `diagnose\check-startup-status.ps1`          |
| J3 bar 量 vs 网关 VOLUME 对账     | `python diagnose/reconcile_j3_bar_volume.py --tickers "ZAB PW Equity" --seconds 60` |
| 本地增量自检（改动后优先）         | `python devtools/self_check.py`（`--scope full` 全量） |
| 质量门禁（全量 + 债务报告）        | `python quality_gate.py --report`            |
| 流程指标记录/汇总                  | `python devtools/metrics.py record --kind review --duration-s 180 --findings 4 --confirmed 2` / `python devtools/metrics.py summary` |
| 文档地图对账（改文档后）           | `python doc_check.py`（`--strict` 让 WARN 也失败） |
| 清理门禁（冗余 / 性能热点）        | `python cleanup.py --report`                 |
| 模块边界审计（CI 同款）            | `python audit_cross_imports.py`              |
| 影子周报（DL-22）                 | `python qa/shadow_weekly_report.py`          |
| 信号/规则回检（DL-26，默认月度）   | `python qa/signal_lift_report.py [--week\|--month YYYYMM]` |

### 收敛护栏 `loop_guard.py` 注册（用户级 hook）

`scripts/devtools/loop_guard.py` 通过 stdin 接收 Claude Code hook 事件，按会话+cwd 统计同一 Bash 命令；同一命令 180s 内第 3 次起返回 `permissionDecision: deny`。在 `~/.claude/settings.json` 注册（使用仓库绝对路径，任意 cwd 均可触发）：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "python \"<repo绝对路径>/scripts/devtools/loop_guard.py\"",
            "timeout": 5
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "python \"<repo绝对路径>/scripts/devtools/loop_guard.py\"",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

说明：`Edit`/`Write` 成功后的 PostToolUse 会重置该会话计数（失败的编辑走 PostToolUseFailure，不重置）；异常与状态损坏一律 fail-open。状态文件默认 `~/.claude/hooks/.loop_guard_state.json`（可用 `LOOP_GUARD_STATE_FILE` 覆盖）。
