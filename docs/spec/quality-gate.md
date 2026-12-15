# 质量门禁框架（Quality Gate）

> L2 | 权威：质量门禁规则（AP-xx / OE-xx）、框架设计与基线演进、全仓验证命令矩阵 | 不权威：测试用例数量（会漂移，用命令实跑）、模块职责（见 `project-structure.md`）

> **状态**：实施中（2026-08-21）
> **代码**：`scripts/quality_gate/` 包 + `scripts/quality_gate.py` 平铺入口
> **规则**：AP-xx 契约违规（包装既有 `audit_*.py`）+ OE-xx 过度工程（自研 AST 检测器）

## 设计动机

监测机制本身不能成为过度工程。本框架将两类规则统一于一套基础设施：
- **AP-xx 契约违规**：确定性规则（import 某路径 = 违规），零误报，立即阻断
- **OE-xx 过度工程**：启发式阈值判断，有固有误报，基线演进（新增阻断/存量放行）

两者共用 CLI、SQLite 基线、Markdown 报告、pre-commit 集成，避免重复建设。

## 与 anti-patterns.md 的关系

- `docs/spec/anti-patterns.md` 是 AP-xx 规则的文档清单（AI 必查入口）
- 本文档是 OE-xx 规则 + 框架基础设施的设计文档
- `anti-patterns.md` 顶部索引指向本文档（交叉引用）

## CLI 用法

```bash
# 全量扫描（手动触发，建基线 / 趋势追踪）
python scripts/quality_gate.py

# 全量扫描 + Markdown 技术债报告
python scripts/quality_gate.py --report

# 增量模式（pre-commit 用，stdin 接收暂存文件列表）
git diff --cached --name-only | grep -E '\.(py|ts|tsx)$' \
  | python scripts/quality_gate.py --staged --quiet

# 仅运行 AP 契约审计（快速）
python scripts/quality_gate.py --ruleset ap --quiet

# 人工豁免误报
python scripts/quality_gate.py --suppress <fingerprint> --note "理由"
```

## OE 规则清单

| ID | 检测 | 算法 | 阈值 |
|----|------|------|------|
| OE-01 | 冗余模块 | import 图可达性（含 f-string 动态导入兜底） | 入口白名单见 config.py |
| OE-02 | 过度抽象 | 单实现 ABC / 1:1 传递函数 | 单实现 <50 行 |
| OE-03 | 不必要设计模式 | 过深继承链 / 单产品工厂 | 继承链 >3 层 |
| OE-04 | 重复代码块 | AST 归一化 + 整函数体匹配 | ≥30 行等价块 |
| OE-05 | 复杂度超标 | 圈复杂度/嵌套/参数/长度 | CC>15 / 嵌套>4 / 参数>7 / 函数>120 行 |
| OE-06 | 前端未使用导出 | import/export 名字图 | 全库无消费者 |
| OE-07 | 前端超长组件 | 文件行数 / useState 计数 | 行数>400 / hooks>10 |

阈值集中定义于 `scripts/quality_gate/config.py`，调优只改该文件。

## 量化模型

- **Finding**：`{rule_id, severity, file, line, symbol, message, fix_hint, fingerprint, est_effort_h}`
- **fingerprint** = `sha1(rule_id + 归一化代码段)`，跨扫描追踪同一问题的生命周期
- **OEW 分**：`Σ(severity 权重 × OE 数量) / KLoC`，权重 high=3 / medium=2 / low=1
  - 分档：<2 健康 / 2-5 需关注 / >5 快速累积期
- **技术债工时**：`Σ est_effort_h`（仅 OE 计入，AP 不计工时）
- **趋势**：与上次全量扫描对比 delta（新增/修复/存量）

## 基线演进

| 阶段 | 门禁语义 | 行为 |
|------|------|------|
| Phase 1 record（当前） | AP=block / OE=guard（硬编码于 `scoring.gate_verdict`） | 新增阻断、存量放行、修复正向提示 |
| Phase 2 block（规划） | OE 亦为全量阻断 | 存量清零后启用；需新增配置开关并在 `scoring.gate_verdict` 中读取（当前无语义开关） |

- full 扫描后自动标记本轮未见的 open 项为 fixed
- **首次扫描（基线库为空）**：本次结果即基线快照，全部 OE 记存量、**不判新增**。判定依据是
  `GateStore.has_baseline()`，与「存量已全部清偿（无 open 项）」严格区分——后者仍按 guard 语义
  判定新增。原因：基线库（`scripts/reports/quality_gate/*.db`）不入库、按 worktree / 机器独立，
  若无此豁免，新克隆或新 worktree 的首个提交会被仓库既有债务整体误阻断（实测两次）。
  **AP 契约违规不适用该豁免**，始终阻断。见 [ADR-0021](adr/0021-gate-first-scan-baseline.md)
- 误报治理：`--suppress <fingerprint> --note "理由"` 或文件级豁免清单

## pre-commit 集成

`.githooks/pre-commit` 在暂存文件含 `.py/.ts/.tsx` 时执行 `quality_gate.py --staged`：
- AP 适配层仍调用既有 `audit_*.py` 三个脚本（零重写零回归）
- OE 检测器受 25s 预算 fail-open 保护（监测器故障不阻断正常开发）
- AP 检测器异常不 fail-open（契约防线语义）

## 自反性约束

框架自身遵守的过度工程禁令：
- 零第三方依赖（纯标准库 ast/sqlite3/hashlib）
- 检测器共享 ast_utils，单文件 <300 行
- staged 路径严格限时 + fail-open
- 不为统一而重写既有 `audit_*.py`（ap_adapter 只做包装）
- 不迁移 `tests/boundaries/` pytest 套件（独立演进，避免迁移风险）

## 产出

- 趋势库：`scripts/reports/quality_gate/quality_gate.db`（scans/findings/baseline 三表）
- 报告：`scripts/reports/quality_gate/report-YYYYMMDD.md`

## 全仓验证矩阵（CI 同款）

规模只写命令、不写用例数——数字必然漂移，命令永远可复跑。

| 范围 | 命令 | 说明 |
|------|------|------|
| 本地增量自检（默认） | `python scripts/devtools/self_check.py` | 按相对 `origin/main` 的改动范围选测：文档→doc_check+doc_drift；Python→AP 审计+受影响 pytest；前端→typecheck+改动文件 eslint+受影响 vitest；跨切面/公共文件自动升级全量；可选 `--scope full` 显式全量 |
| 后端全量 | `cd backend/api && python -m pytest tests/ -q` | 含 `tests/boundaries/` 契约测试 |
| 后端边界 | `python -m pytest backend/api/tests/boundaries/ -q` | 跨模块 import、DB 路径等契约 |
| CostView | `python -m pytest CostView/tests/ -q` | 含 golden 指标锁定 |
| MarketView | `python -m pytest MarketView/tests/ -q` | — |
| 全仓（单命令） | 仓库根 `python -m pytest -q` | 由根 `conftest.py` 分套件子进程执行（backend / CostView / MarketView / scripts）并汇总退出码——`backend/api` 与 `MarketView` 存在同名顶层模块（`config` / `auth` / `routers`），不能共享同一解释器 |
| 前端 | `npm run typecheck && npm run lint && npm run lint:modules && npm test` | vitest |
| 边界审计 | `python scripts/audit_cross_imports.py`、`audit_underscore_access.py`、`audit_db_paths.py`、`audit_doc_drift.py` | CI `boundary-protection` 硬阻断 |
| 文档对账 | `python scripts/doc_check.py` | 七项：地图覆盖 / 元信息头 / 状态枚举 / 死链 / 失效词表；周报执行（非阻断），规则见 `docs/index.md` §4 |
| 质量门禁 | `python scripts/quality_gate.py [--report\|--staged]` | 本文档 AP + OE 规则 |
| 流程指标 | `python scripts/devtools/metrics.py record/summary` | 轻量 JSONL（`logs/process_metrics.jsonl`，gitignored）：任务/复核耗时、findings、确认数 |

**本地自检与 CI 分工**：修改后先跑 `python scripts/devtools/self_check.py`（受影响范围，秒级到数十秒）；跨模块/公共层/`platform_data/contracts` 等会自动升级全量。**CI 仍是全量权威门禁**（约 1.5–2 分钟），同一树的相同门禁不重复跑；修复后只重跑受影响范围。`self_check.py` 输出的高风险标记（数据访问/契约/权限合规/SQL/golden/boundary）要求保留深档复核与对应全量测试，不得以缩小范围为由跳过。

CI（`.github/workflows/boundary.yml`，job `boundary-protection`）三组：**audit**（四个审计脚本）、**backend-tests**（boundaries + 后端全量 + CostView 全量 + MarketView 全量 + 门禁工具自测（quality_gate / cleanup / devtools），全部硬阻断；`quality_gate.py --report` 为建议性）、**frontend-tests**（typecheck + lint + lint:modules + vitest）。另有 `doc-drift-report.yml`（周报）与 `cleanup-report.yml`。

## 豁免政策（2026-12-01）

豁免只用于「显式保留的设计」或「规则不适用」，不用于掩盖可修复债务：

| 类别 | 处理方式 | 理由 / 复查 |
|------|----------|-------------|
| OE-02 1:1 传递函数 | `config.OE02_WRAPPER_EXEMPT` 代码级白名单（路径 + 符号 + 理由） | 仅限 ADR-0013 保留的公共查询方法与测试 seam；新增条目须在本文档留痕 |
| OE-05 参数个数 | 公开 API 签名不强制收敛；在 `--suppress` 备注中注明「公开签名，破坏性变更不划算」 | 内部辅助函数/构造器仍应收拢为配置对象；季度复查一次 |
| OE-07 测试文件 | 检测器豁免 `__tests__/` 与 `*.test.ts(x)` | 用例数量自然增长，拆分 describe 无维护收益；业务组件阈值不变 |
| OE-05 复杂度 | 存量 15–24 不强制清零，只要求「不恶化」；25+ 按 churn × 影响面排期 | 新增代码仍由 guard 模式阻断 |

**技术债预算（持续）**

- 每个迭代至少清偿 1 个 CC≥25 的热点函数，或 1 个前端状态/大文件热点。
- 触及 CC≥25 函数时执行 boy-scout：至少不提高复杂度，能拆则拆。
- 新增依赖/新模块不得引入新的 OE finding；AP 始终零容忍。
- 每季度复盘 `--report` 的 open/suppressed 列表，删除已不成立的豁免。

## 性能基线

静态 PF 候选不是工作单；先实测再决定。基线脚本：

```bash
python scripts/devtools/profile_critical_paths.py --iterations 5
python scripts/devtools/profile_critical_paths.py --case market --json
```

覆盖三条链路：MarketView 快照、TCA 报告构建、订单富化 + 过滤。
结果为当前机器与 DB 的参考值，不进入 CI 断言；换机器/换库后重跑。

2026-12-01 开发机参考值（3 次，仅用于趋势对比）：

| 链路 | p50 | p95 |
|------|-----|-----|
| market_snapshot(limit=25) | 49 ms | 53 ms |
| tca_report(limit=200) | 80 ms | 98 ms |
| orders_enrich_filter(1500) | 6.4 ms | 7.2 ms |

PF 静态候选的处置：PROFILE 后确认非热点的项用 `cleanup.py --suppress` 豁免并注明
「已 profile 验证非热点」；只有实测 Top 3 才进入排期。
