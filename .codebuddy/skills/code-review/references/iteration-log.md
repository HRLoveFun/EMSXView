# 迭代记录（iteration-log）

> **已停用（2026-12-18）**：本文件仅保留历史评审记录，不再随每轮评审追加，也不再作为下次评审的校准输入。`code-review` 现默认按变更集只读评审，不写本文件；流程复盘与指标统一走项目既有指标（如 EMSXView `scripts/devtools/metrics.py`）或项目知识文档（如 `docs/spec/attribution-pitfalls.md`）。

本文件保留 2026-09-07 至 2026-09-11 的历史记录，供追溯；后续维护已停止。

## 历史记录模板（已停用）

```markdown
### <YYYY-MM-DD> <项目/评审对象简述>
- **输入**：模式=<全库/变更集/定点>；范围=<...>；语言=<...>；框架=<...>；变更类型=<...>
- **覆盖度**（全库模式）：<深审模块 / 抽样比例 / 扫描文件数>
- **发现统计**：P0 <n> / P1 <n> / P2 <n> / P3 <n>；疑点 <n>
- **问题类型分布**：<维度 × 模式及次数，如 安全/SQL拼接 ×2；效率/N+1 ×1>
- **误报**：<问题 → 原因：规则过宽 / 上下文不足 / 工具误报>
- **遗漏**：<问题 → 原因：清单缺模式 / 顺序不当 / 被工具告警淹没>
- **分级偏差**：<问题 → 原定级 → 合理定级 → 偏差原因>
- **改进建议**：
  - [规则] <调整哪条规则、怎么调>
  - [模式] <新增什么问题模式、写入哪个文件>
  - [分级] <修订第四步哪条判定标准>
  - [模板] <report-template.md 缺什么信息>
- **已落地改动**：<经确认写入的文件与摘要；未确认的标注"待确认">
```

### 2026-09-11 EMSXView CostView TCA 报告指标口径修复（14 项缺陷）
- **输入**：模式=<变更集>；范围=<工作区 24 修改 + 3 新增：CostView/src/monitoring、CostView/api/routers、frontend costview、scripts/reports、docs、ADR>；语言=<Python + TypeScript>；框架=<FastAPI + SQLite(mode=ro)；React 19 + Vite + shadcn/ui>；变更类型=<缺陷修复 + 破坏性口径变更>
- **发现统计**：P0 0 / P1 0 / P2 4 / P3 3；疑点 2
- **问题类型分布**：一致性/API 明细上限硬编码与 REPORT_SPEC 分叉（已修）×1；效率/新增一致性探针的订单级 GROUP BY 缺覆盖索引 ×1；一致性/前端规则列表缺 order_par_gt100（已补注释）×1；可维护性/前端渲染上限硬编码 ×1；效率/直方图 1 次查询增至 3 次轻量 COUNT ×1；测试/白盒导入下划线函数 ×1；文档/ADR 索引未同步（已修）×1
- **误报**：`_apply_fx` 参数前置在新增 unfilled_notional 查询上的复用 → 核对 CTE 2 + 主查询 N 占位符计数后排除；前端 types 破坏性改动初看疑似影响多消费方 → 引用搜索确认仅 ReportView 使用
- **遗漏**：无
- **分级偏差**：`_query_consistency` 效率问题初判 P1 → 降 P2（离线批处理路径 + 日期/交易所白名单过滤，无请求级放大）
- **改进建议**：
  - [模式] 新增「口径常量分叉」模式：声明为唯一真相源的常量（如 REPORT_SPEC）落地时须 grep 全仓核对其同义硬编码值是否同源——写入 maintainability-checklist
  - [规则] 破坏性口径变更必查四项：旧口径对比值是否残留、前端类型是否同步、ADR 是否修订/新增、golden snapshot 是否需人工标注预期变更
  - [分级] 离线批处理路径（非请求级）的效率问题默认不超过 P2
- **已落地改动**：仅追加本记录；清单修改待用户确认

### 2026-09-09 EMSXView CostView 模块定点评审
- **输入**：模式=<定点>；范围=<CostView/（src + api + monitoring，tests 仅引用核对）>；语言=<Python>；框架=<FastAPI + SQLite(mode=ro)/DuckDB + Redis（推断）>；变更类型=<模块健康度>
- **发现统计**：P0 0 / P1 3 / P2 10 / P3 5；疑点 3
- **问题类型分布**：逻辑/聚合叠加分页截断 ×1（P1）；效率/复用路径上的无谓重查询（scorecard→time_series）×1（P1）；安全/无鉴权+0.0.0.0+写端点 ×1（P1）；效率/循环内重建 set O(n·k) ×1；效率/无界查询+全量行入 Python ×2；安全/CORS 通配+credentials ×1；资源/超时线程不可回收 ×1；逻辑/输入校验缺失（mode 白名单）×1；效率/Redis KEYS ×1；一致性/线程缓存与 close 习惯冲突 + docstring 漂移 ×1；文档漂移/指向已删端点 ×1；死代码 ×2
- **误报**：`_apply_fx`/`_ANOMALY_FX_CTE` 参数复制初看疑似错位 → 核对占位符计数后排除（CTE 2 + 主查询 N = params 2 + N），未列入清单
- **遗漏**：无
- **分级偏差**：Redis invalidate KEYS 初判 P1 → 降 P2（低频管理操作且实例为单用途 db1）；order 聚合分页缺陷确认 P1（货币成本 SUM 截断属数据正确性）
- **改进建议**：
  - [模式] 新增「复用入口隐式携带重组件」模式：一个服务方法被另一路径复用时，检查其无条件执行的重负载（如 time_series 拉取）是否对复用方无意义——写入 performance-checklist
  - [模式] 新增「聚合粒度 × 分页粒度错配」模式：对 rows 做分组聚合的端点，若分页发生在聚合前的明细层，必判指标截断——写入 python-checklist 或通用清单
  - [规则] 效率清单增补：循环体内出现集合/字典字面量推导（`x in {…}`）应检查是否可外提
  - [分级] 管理类低频操作的效率问题默认不超过 P2
- **已落地改动**：仅追加本记录；清单修改待用户确认

### 2026-09-07 EMSXView 外部数据只读性定点评审
- **输入**：模式=<定点（主题式：外部数据只读性）>；范围=<data_access, platform_data, CostView, MarketView, backend/api, scripts>；语言=<Python>；框架=<FastAPI + sqlite3 + DuckDB（推断）>；变更类型=<合规性审查>
- **发现统计**：P0 0 / P1 0 / P2 2 / P3 3；疑点 2
- **问题类型分布**：防御深度/护栏绕过路径 ×2（调试脚本裸 connect；只读仓库内残留写代码）；一致性/文档漂移 ×1；数据缺失掩盖/死代码 mkdir ×1；规则白名单过宽 ×1
- **误报**：无
- **遗漏**：无
- **分级偏差**：WriteRepository 残留初判 P1，降为 P2——运行时被 get_connection tier 硬拒绝结构性封死，且仅测试夹具使用，属防御深度而非可达写路径
- **改进建议**：
  - [模式] 新增「只读契约单点守卫」模式：审查只读约束时必查（a）护栏是否单点、（b）仓库内是否残留可达性为零的写代码、（c）_tmp/调试脚本是否裸 connect 绕过护栏——写入 security-checklist
  - [规则] 定点合规性评审应先从 config 常量（数据根/表清单）反推全部触点，再逐触点取证，而非按目录遍历
  - [分级] 「运行时不可达但绕过主护栏的代码」默认 P2；若存在 env/配置开关可激活则升 P1
- **已落地改动**：仅追加本记录；清单修改待用户确认

### 2026-09-07 EMSXView 全库回顾
- **输入**：模式=<全库>；范围=<backend/api, frontend/src, CostView, platform_data, data_access, scripts, MarketView>；语言=<TypeScript + Python（推断）>；框架=<React 19 + Vite + shadcn/ui；FastAPI + Pydantic v2（推断）>；变更类型=<全库健康度>
- **覆盖度**（全库模式）：深审=backend/api（部分精读）、frontend costview、platform_data/data_access、CostView monitoring；抽样=execution store、MarketView router、scripts；跨切面 grep 扫描 100% 文件
- **发现统计**：P0 0 / P1 1 / P2 5 / P3 6；疑点 2
- **问题类型分布**：安全/硬编码凭证 ×1；安全/SQL拼接（防御深度）×1；安全/未鉴权内网调用 ×1；一致性/迁移残留死配置 ×1（跨 6 处）；可维护性/门禁口径漂移 ×1；可维护性/依赖停维 ×1；效率/SELECT * ×1；一致性/注释文档漂移 ×3
- **误报**：边界门禁报 broker.py 43 端点"未返回 ApiResponse" → 实为缺 `-> ApiResponse` 注解（端点均通过 response_model 返回 ApiResponse），门禁口径过窄
- **遗漏**：无（本轮无后续暴露）
- **分级偏差**：npm audit 1 critical（vitest UI RCE）→ 定 P2 而非 P1，理由：devDependencies、需 --ui 模式才可利用、无运行时调用点；regime_dim SQL 拼接 → 调用方有白名单，P0 降为 P2
- **改进建议**：
  - [规则] security-checklist 增补：门禁/审计工具自身口径需与代码实际风格对齐（检查注解型 vs 运行时型断言），避免大面积误报
  - [模式] "大迁移残留清零"模式：特性迁移收尾时 grep 旧标识符（模块名/路由前缀/构建脚本）应零命中，写入 architecture-checklist
  - [分级] devDependency 中的漏洞默认降一档（P1→P2），除非存在本地开发实际调用点
- **已落地改动**：本次仅追加本记录；清单修改待用户确认

### 2026-09-07 EMSXView 全库体检模块设计方案评审
- **输入**：范围=对话内设计稿（无 diff）；语言=Python（FastAPI + Pydantic v2 + 多 SQLite + 可选 PG，推断）；框架=FastAPI；变更类型=设计评审（新功能前置）
- **发现统计**：P0 0 / P1 2 / P2 4 / P3 2；疑点 2
- **问题类型分布**：架构/数据所有权 ×1（结果库写入 EMSXVIEW_DATA_DIR）；架构/重复建设 ×1（未整合既有 quality_gate、monitoring、DatabaseView 诊断）；架构/scope 模型与存储模型错配 ×1；设计不足/执行生命周期未定义 ×1；安全/报告敏感泄露面 ×1；需求缺口/周期触发 ×1；可维护性/弱类型 metrics ×1；可维护性/留存策略 ×1
- **误报**：无
- **遗漏**：初轮设计产出时未检索仓库既有同域资产（quality_gate、monitoring、DatabaseView），导致方案含重复建设——设计类评审应在第一步增加"既有资产盘点"动作
- **分级偏差**：无
- **改进建议**：
  - [规则] architecture-checklist.md §1.1 增补：设计/方案评审必须先盘点仓库内同域既有实现，评估复用/桥接后再规划新建
  - [模式] 设计评审常见模式：写路径落入他人所有的数据根（所有权错位）→ 记入 architecture-checklist.md §1.5 数据所有权条目的示例
- **已落地改动**：本次仅追加本记录；清单修改待用户确认

## 高频误报（滚动维护）

> 累计出现 >=2 次的误报模式与规则收窄方向；已在清单中修复的移除。

<暂无记录>

## 高频遗漏（滚动维护）

> 累计出现 >=2 次的遗漏模式与补充方向；已在清单中修复的移除。

<暂无记录>

## 模板与分级变更史

> report-template.md 或第四步判定标准每次变更在此留痕（日期 + 变更摘要），便于回溯口径漂移。

<暂无记录>
