# 057 子任务清单（DL-01 至 DL-33）

> L1 | 权威：各 DL 的状态、子编号与验收口径，以及派工/执行/交付规程 | 不权威：模块成熟度（见 `README.md` §0）、架构与结构（见 `docs/spec/project-structure.md`）、文档规则（见 `docs/index.md`）

> 伞计划：[`plan.md`](plan.md)。DL 编号即执行顺序。每项含 G1 三栏（理论依据 / 技术方案 / 检验方法）与预留接口；**检验方法即该子任务的验收标准**。
> 状态以本文件为准，由各子任务 PR 随代码一起更新。

## 开工规程

一个 DL 对应一个子编号、一个 worktree、一个分支、一个 PR。子编号是三位数字（从 058 起）；feature-id 是子编号加 slug（如 `058-export-intent-parser`），worktree、分支与 `specs/` 目录都用它（`docs/spec/git-workflow.md` §2）。派工由用户在主工作树完成，执行由 Agent 在 worktree 内完成（同文 §7：一个 Agent 绑定一个 worktree）。

### 派工（用户，主工作树）

1. **选条目**：从状态总览挑依赖已全部完成的条目；第一波是 DL-01 与 DL-02 并行（`plan.md` 第 11 节）。同时派多个时，先对比各自的预计改动文件，重叠大的改为串行（同文 §7.6）。
2. **定子编号**：取 `specs/`、`docs/archive/` 与本地分支中的最大编号加 1，配 2–4 个英文词作 slug。同时派多个就依次加 1，由派工人一次分配，避免两个 Agent 算出同一个编号。
3. **建 worktree 并开会话**：运行 `./scripts/devtools/wt-new.ps1 <feature-id>`，在 `../EMSXView-wt-<feature-id>` 打开新的 Agent 会话，发下方的开工指令。

### 执行（Agent，worktree 内）

4. **读**：确认当前分支（`git branch --show-current`）；按 `AGENTS.md` 文档地图的「何时读」列取文档（开工前至少读：本文件、`plan.md`、`docs/spec/project-structure.md`、`.codebuddy/rules/module-boundary.md`）；读 `plan.md` 全文，以及 `dl-specs.md` 中目标条目和它依赖的条目。
5. **写子规格（G1）**：新建 `specs/<feature-id>/plan.md`，沿用 030–048 的单文件写法。抬头写父计划（本伞计划的 DL-xx）、分支与依赖；正文分问题、方案（P2 三栏）、范围锁、验收（P4）四节。三栏与验收取自 `dl-specs.md` 条目，只细化到文件与函数，不扩范围。写完先停下等用户确认；发现条目本身有错或有缺口时也停下报告，计划修订单独走 docs PR，不夹带在实现 PR 里。子规格不套用自动化 spec 生成命令：它会另生成 spec.md，其建分支钩子也会与 worktree 已有的分支冲突。
6. **实施（G2）**：只改范围锁内的文件；新能力默认关闭，开关在 Config 声明（配置即契约，ADR-0012）；测试按「检验方法」写；夹具只用虚构或脱敏数据（公开仓库）。单 PR 建议 ≤200 行 diff，超出时拆成多个子编号，各自一个 PR。
7. **交付（G3）**：`wt-sync.ps1` 同步并跑相关测试，压成一个提交（同文 §4.8），push 后开 PR。标题形如 `feat: <摘要> (057-DL-01/058)`，描述逐条对照「检验方法」给证据。同一 PR 内把状态总览该行改为「已完成」并填子编号；squash 合并的提交标题会带上 PR 号，用 `git log --oneline --grep "057-DL-01"` 可查。几个并行 PR 都改状态表时，后合并的那个 rebase 会在相邻行冲突，两边都保留即可。合并后用户在主工作树运行 `wt-finish.ps1 <feature-id> -DeleteBranch`。
8. **管道侧条目**：标「管道仓库实施」的条目在 EMSXDataPipeline 仓库按其规范实施；本仓库只做契约镜像、只读适配器与复验，并在管道改动后同步 `docs/EMSXDataPipeline-TECHNICAL_GUIDE.md` 副本。

**开工指令模板**（替换 DL 编号与 feature-id 即可）：

```text
你在 worktree ../EMSXView-wt-058-export-intent-parser（分支 058-export-intent-parser）中工作，任务是 specs/057-execution-decision-loop 伞计划的 DL-01，子编号 058。
1. 先确认当前分支；按 AGENTS.md 文档地图的「何时读」列取文档；再读 specs/057-execution-decision-loop/plan.md 全文，以及 dl-specs.md 中 DL-01 和它依赖的条目。
2. 按 tasks.md 开工规程第 5 步写 specs/058-export-intent-parser/plan.md，只细化条目、不扩范围。写完先停下等我确认。
3. 确认后按范围锁实施：新能力默认关闭，测试按条目「检验方法」写，夹具只用虚构或脱敏数据，单 PR 不超过 200 行。
4. 交付：压成一个提交，PR 标题带 (057-DL-01/058)，描述逐条对照检验方法给证据；同一 PR 内把 tasks.md 状态总览的 DL-01 改为「已完成」并填子编号。
```

## 状态总览

| DL | 子任务 | 批次 | 风险 | 预估周 | 依赖 | 状态 | 子编号 |
|---|---|---|---|---|---|---|---|
| DL-01 | EMSX 导出解析与 PM 意图映射（只读 MVP） | 1a | 低 | 1.5 | 无 | 已完成 | 058 |
| DL-02 | SQLite 持久化开启与加固 | 1a | 中低 | 1 | D-4 已定 | 已完成 | 060 |
| DL-03 | 交易所会话注册表 | 1a | 低 | 1 | 无 | 已完成 | 061 |
| DL-04 | 算法族与意图映射 | 1a | 低 | 0.5 | DL-01 | 已完成 | 062 |
| DL-05 | 数据盘点与额度测量 | 1a | 低 | 1 | DL-01、DL-04 | 已完成 | 064 |
| DL-06 | 即时化契约与双仓 ADR | 1a | 低 | 0.5 | DL-01、DL-02 | 已完成 | 065 |
| DL-07 | 管道盘中作业 J1：成交增量、导出入库、运营库采集（管道仓库实施） | 1b | 中低 | 1.5 | DL-02、DL-05、DL-06 | 已完成（管道 #9/#10；本侧读侧 081/082/083） | 管道#9/#10、081/082/083 |
| DL-08 | 收盘后 bar 作业 J2 与日更复用（管道仓库实施） | 1b | 中低 | 1.5 | DL-03、DL-05、DL-06 | 已完成（管道 #11 + cba5629） | 管道#11 |
| DL-09 | 交易前供给表：日快照、日内量曲线与批量通道（管道仓库实施） | 1b | 中低 | 1.5 | DL-03、DL-06、DL-08 | 已完成第一批（管道 #12：`bdib_market_snapshot` + `bdib_volume_profile` + S7.5 + Parquet 探测；开/收盘竞价量与 bar 级价差列待第二批） | 管道#12 |
| DL-10 | 日度基线适配器 | 1c | 低 | 1.5 | DL-03、DL-05 | 已完成（066）；DL-09 快照表优先由 086 接入 | 066/086 |
| DL-11 | 事件与市场流动性状态 | 1c | 低 | 0.5 | DL-01、DL-10 | 已完成 | 067 |
| DL-12 | 路由到达价与延迟拆分（本侧自给 + 上游请求） | 1c | 低 | 1 | 无 | 已完成 | 063 |
| DL-13 | 预期成本与 timing risk 模型 | 1c | 低 | 1.5 | DL-04、DL-10、DL-12 | 已完成 | 068 |
| DL-14 | 盘前单与 handoff v2 | 1c | 低 | 1 | DL-01、DL-10、DL-11、DL-13 | 已完成 | 069 |
| DL-15 | 盘中市场状态 | 1d | 中低 | 1.5 | DL-10 | 已完成（079 后端契约/订阅扩字段/快照服务/REST+WS + 080 MonitorBoard 阈值下发与前端消费；2026-12-15 订单 `adv5d` 改取日度 `bdib_daily_summary.adv_5d`、`pctChange` 补充实时回落，修复 Qty/ADV 与 %Chg 告警不触发；2026-12-16 MonitorBoard 新增 `%Chg > 4.5% (Sell)` 与 `%Chg < −4.5% (Buy)` 两个默认启用条件，服务端阈值升 `monitor-thresholds-v2`，并修复首次挂载即写 localStorage 导致服务端阈值未拉取；2026-12-17 MonitorBoard 隐藏 COMPLETED/SUSPENDED 订单，并在每行新增跳转到 Trade 页签定位对应订单；2026-12-23 MonitorBoard 识别行情字段缺失的活跃订单，显式告警并归入 Data Incomplete 分组，不再误报 No orders match；2026-12-24 收敛监控口径：仅 $Value/%Change/FX 等核心行情缺失才计 Data Incomplete（不并入订单告警计数），ADV 5D/Odd Lot 单条件输入缺口仅作低优先级提示；2026-12-24 修复未成交 MARKET 单缺 `$Value`（如 KLK MK）：`order_projections` 增加市场 LAST_PRICE 兜底并过滤非正 VWAP/ADV/round-lot） | 079/080 |
| DL-29 | MarketView 固定筛选池汇集与检查（量价/难度/成本同屏） | 1e | 低 | 1.5 | DL-13、DL-14、DL-15 | 已完成（097：`pool-board` 端点 + `PoolBoardPanel`）；**前端池板于 2026-10-28 退役，取数层与额外订阅机制由 DL-32 复用** | 097 |
| DL-30 | ExecutionView 执行区间量价视图（区间曲线 + 对照） | 1e | 中低 | 1.5 | DL-12、DL-13、DL-15 | 已完成（098）；**2026-10-28 移出节点一**，按执行侧需要另排 | 098 |
| DL-31 | 指数成分股池与订阅范围（池 → 订阅） | 1e | 低 | 1.5 | DL-03、DL-15、DL-29 | 已完成（100 + 218 + 2026-12-02：管道 `index_constituent.db` 7 池 2125 只；MarketView 表优先/缺表回落；会话窗口 + 850 配额按市场分配 + 收盘退订；`pytest MarketView/tests -q` → 103 passed） | 100/218/2026-12-02 |
| DL-32 | 监控台聚合端点（高亮面板 + 监控表） | 1e | 低 | 1.5 | DL-10、DL-15、DL-29、DL-31 | 已完成（100：`monitor-board` 端点 + `MonitorBoardPanel`；实时列走既有 market-state；231 节点一 UI 复核：高亮行压缩/提示精简） | 100/231 |
| DL-33 | 行详情三联图（价格量分布 / 累计量 / 累计量占比） | 1e | 中低 | 2 | DL-31、DL-32 | 已完成（100：`ticker-detail` 端点 + `TickerDetailDrawer`；231 节点一 UI 复核：三联图居中） | 100/231 |
| DL-16 | 规范参数注册表 | 2a | 低 | 1 | DL-04 | 已完成（070 策略参数 schema；220 券商字段名注册表 + 只读 API） | 070/220 |
| DL-17 | 约束策略引擎 | 2a | 低 | 1.5 | DL-01、DL-03、DL-11、DL-16 | 已完成（071/072/073）；**闭环以 A01/A02 为准** | 073 |
| DL-18 | 参数策略 v0 | 2a | 低 | 1.5 | DL-03、DL-10、DL-13、DL-16、DL-17 | 已完成 | 074 |
| DL-19 | 评估控制变量去后验化 | 3a | 低 | 1 | DL-01、DL-03、DL-04、DL-12 | 已完成（211/212） | 211/212 |
| DL-20 | 订单内配对评估 D1 | 3a | 低 | 1 | DL-04、DL-05、DL-12 | 已完成（213；236 节点三披露：D1 覆盖率/配对检验/固定效应） | 213/236 |
| DL-21 | 决策日志与决策时点快照（影子方式） | 2b | 中低 | 1.5 | DL-02、DL-17、DL-18 | 已完成 | 075 |
| DL-22 | 影子模式与周报 | 2b | 低 | 1 | DL-13、DL-21、**A02** | 已完成（214/215） | 214/215 |
| DL-23 | 聚类推断与收缩排名 | 3b | 低 | 1.5 | DL-13、DL-20 | 已完成（216；236 排名 v2 区间/P(top-k)/不可区分集合展示） | 216/236 |
| DL-24 | BrokerScoreSnapshot 与分项得分 | 3b | 低 | 1 | DL-23 | 已完成（217；222 分项在 ASSIST 预填中消费；236 分项得分展示） | 217/222/236 |
| DL-25 | 辅助模式：预填批量路由（人工确认） | 2c | 中 | 1.5 | DL-16、DL-22、DL-24（2026-11-25 取消 4 周观察前置） | 已完成（219 预填 + 改写原因 + decision_id；220 参数注册表迁移与前端映射删除；222 预填展示 DL-24 分项） | 219/220/222 |
| DL-26 | 信号与规则回检 | 3c | 低 | 0.5 | DL-14、DL-24、DL-25 | 已完成（221 月度 lift CLI：分层控制规模 + 按日标准化 + 聚类 CI + 规则指纹归档；224 `--week` 周度模式与周一 07:20 任务） | 221/224 |
| DL-27 | 券商轮换（硬约束内，预算后议） | 2d | 中 | 1.5 | DL-24、DL-25 | 待开始（用户 2026-11-26 决定搁置，等其主动提出；D-2 预算未定） | — |
| DL-28 | 自动提交（预留，不排期） | 预留 | 高 | — | D-3 默认人工确认 | 不排期 | — |
| 233 | 盘中库 v3 契约/ADR/文档（第一批） | R5 | 低 | 0.5 | 用户 2026-12-10 三项确认 | 已完成 | 233 |
| 234 | 管道 J1/J3/promote（第二批） | R5 | 中 | 1.5 | 233 | 已完成 | 234 |
| 235 | 读侧与灰度（第三批） | R5 | 中 | 1 | 234 | 已完成 | 235 |
| 236 | 234 重拆：J1 原始成交载荷作业 | R5 | 低 | 0.3 | 234 | 已完成 | 236 |
| 237 | 234 重拆：J3 同源 10 秒 bar 作业 | R5 | 低 | 0.3 | 236 | 已完成 | 237 |
| 238 | 234 重拆：盘后 promote 作业 | R5 | 低 | 0.3 | 237 | 已完成 | 238 |
| 239 | 234 重拆：盘中作业与日更 promote 接线 | R5 | 中 | 0.5 | 238 | 已完成 | 239 |
| 240 | 234 重拆：回归测试、台账与重拆记录 | R5 | 低 | 0.3 | 239 | 已完成 | 240 |

> 各 DL 的三栏详情（理论依据 / 技术方案 / 检验方法）见 [`dl-specs.md`](dl-specs.md)；本文件只保留状态、依赖与派工规程。
>
> **节点二（合规路由与券商选择）2026-11-27 落地**：2a/2b/2c 已完成；DL-27 按 2026-11-26 用户决定搁置。运行开关已开启，决策日志周报 **459 条 SHADOW**、硬违例 **0**、实际路由关联 **96**；当前 `route_plans=0`，周报 `no_suggestion`，配置计划与真实 ASSIST 使用后补齐建议/改写证据。
>
> **节点三（科学评估）2026-11-27 运行态检查与披露补全**：TCA 四项开关默认全开；生产单日（2026-11-20）评估报告 3,112 路由，D1 覆盖率 1.2%、排名 25 家、分项 25 个；236 将 D1/排名 v2/分项得分接入 EvaluationView 与 HTML 归档。信息泄露分项仍不可得（S10 未进作用域，不填 0）；`TCA_EVAL_MAX_ROUTES` 默认 2000，长窗口可提高。
>
> **节点一（MarketView 监控台）已于 2026-11-26 用户复核通过并关闭**：8 个验证 ticker（dev-validation）、监控表 15 列（含 Exchange）、三联图抽屉居中、缺数据显式标注；指数全集待管道 `index_constituent` 表（不阻塞节点关闭）。

## 独立优化项：232 Route 级实时执行速度监控

> 非 DL 编号项，不占 DL 顺序。初版与后续修复已合并：232（初版端点/面板）、233（补 PARTFILL/QUEUED）、234（不再按剩余量过滤）、235（原生滚动容器/自适应高度）、236（按交易所分组/严重度排序）、237（明确区间填充率与分母）、238（移除 Last Fill% 列）。注意：这些子编号早于 R5 盘中库占用的 233–240，查提交用 `git log --oneline --grep "(23[2-8])"` 并结合 PR 标题区分。
>
> 状态（2026-12-11）：**面板与口径已完成**；活跃状态判定改为「排除终态」，补上 `SENT` / `A-SENT` / `OA-SENT` / `HOLD` / `CXLREQ` / `CXLREJ` / `CXLREP` / `CXLRPRQ` / `CXLRPRJ` / `REPPEN` / `OMS-PEND` 等写法，未识别状态按活跃处理，避免漏路由。`Ivl Fill%` / `Ivl Vol` / `Vol Cap` / `Ivl VWAP` 的实时覆盖率与 `raw_bdib` 边界已实测并登记在 [`docs/report-route-speed-data-availability.md`](../../docs/report-route-speed-data-availability.md)。
>
> **17:07 HKT 行情通道恢复**（启动上游 `emsx-gateway`，未改 `.env`、未重启后端）：15 条活跃 PW 路由 `quote=ok` 15/15、`Ivl Vol` 15/15、`Ivl Fill%` 15/15、`Ivl VWAP` 15/15；`Vol Cap`/`Plan` 仍 0/15（券商未推送），与恢复无关。恢复前 17 条 VWAP 路由全部 `no_quote` 的证据保留在报告 §1/§9，恢复后复测见 §10。
>
> **Vol Cap 下单时持久化已实施**（报告 §11）：运营库新增 `route_strategy_params`，单笔/批量下单与改单写入 `strategyParams` 原样载荷及保守提取的 `part_rate1/2`、`start/end_time`；route-speed 在券商实时字段缺失时兜底，来源标 `persisted_part_rate1/2`，实时值优先、写入失败不阻断交易。只覆盖实施后的新单/改单，历史路由不追溯。
>
> **盘中库跨文件读取与去重已实施**（报告 §12）：`IntradayStoreReader` 按交易日合并 D/D+1 文件、显式过滤 `order_as_of_date`/`trade_date`，并按业务键去重成交/bar/快照；`read_intraday_fills()` 新增。各表消费方归属登记到 `docs/spec/data-domain.md`。管道写入方式未改。
>
> **实时 bar 通道已另立设计**（未实施）：[`specs/241-realtime-bar-channel/plan.md`](../241-realtime-bar-channel/plan.md)。推荐「订阅采样为主 + bar 对照/兜底」的分阶段路径（off → compare → fallback），默认关闭；不改管道写侧、正式库与 `raw_bdib`。P0–P3 每阶段独立 PR。
>
> **路由时间解析修正（2026-12-11 复核）**：实盘 `EMSX_ROUTE_CREATE_TIME` 是**服务器本地当日秒数**（`60617` = 16:50:17，`44113` = 12:15:13，723 条路由一致），旧代码按 HHMMSS 解析导致 `Elapsed` 系统性偏早（ZAB 471.7 → 264.6 min）。已修正为「route 创建秒数（服务器本地）+ 策略窗口（交易所本地）先换算 epoch 再比较」。同时 API 增加 `baseline_at` / `baseline_volume` / `baseline_vwap` / `baseline_filled`，明确 `since_first_sample` 的基线是首次采样时刻、不是 route 起点。详见报告 §13。
>
> **基线持久化与 Dev 降级（2026-12-11）**：运营库新增 `route_speed_baselines`，基线建立后 30s 节流 upsert，后端重启后首个请求恢复；`data_status.deviation` 新增 `ok|partial|missing`，仅 `ok` 时产出 `VWAP_DEVIATION`，`since_first_sample` 保留数值但置灰不告警。
>
> **PW / 全量 ticker bar 覆盖已联动上游落地（2026-12-11）**：上游 PR #77（动态 universe）、#78（GMT→交易所本地）、#79（TRADE tick 10 秒聚合）。生产重启后池 639、PW 15 只、J3 10 秒行 2,442/493 ticker、未响应 0；下游 `IntradayStoreReader` 已读到 PW 10 秒 bar。见 `specs/241-realtime-bar-channel/plan.md` §16 与上游 `docs/spec/019-j3-full-universe.md`。
>
> **字段级新鲜度 / CAP_MISSING / 对账（2026-12-11）**：行情缓存新增 `volume_updated_at` 与 `mkt_vwap_ts`，Route Speed 按实际使用字段标 `stale volume` / `stale vwap`；VOLUME stale 时不评估参与率告警。cap 缺失且参与率 ≥10%（`cap_missing_review_ratio`）时给 `CAP_MISSING` info（不猜 cap、不计入 flagged）。新增 `scripts/diagnose/reconcile_j3_bar_volume.py` 对账 J3 bar 量与网关 `VOLUME` 增量。ZAB 用 Bloomberg 历史 TRADE tick 回填 route 起点基线（83,560）后，`Ivl Fill%` 恢复为约 **19.8%**、`Ivl VWAP` 31.6748、`Dev bps` 约 -5.6（有利），修正了此前 21:38 局部窗口的 44% / +13.8。
>
> **J3 bar 基线回填（2026-12-14，报告 §14）**：网关中断后重启的 `since_first_sample` 基线改为先用盘中 `bars_10s_t0` final 10s bar 回填到路由起点（`data_status.baseline=since_route_start_bar`，`baseline_filled=0`，`deviation=ok`），bar 覆盖不足才保留 partial 口径；PW 15 条路由 `Ivl Vol` 由 20 分钟局部窗口恢复为完整路由区间（PGE 434k→1.80M、ALE 509k→2.33M、ZAB 86k→670k），`Ivl VWAP` 与 `Ivl Fill%` 同窗口。
>
> **Speed 面板口径与路由范围（2026-12-15，报告 §15）**：`Ivl Vol` 起点优先对齐路由开始时间（已有 `since_route_start` 锚点也升级为 `since_route_start_bar`，bar 不可用才保留样本基线）；Speed 面板默认改为全部活跃且 `filled > 0` 路由（不再限 VWAP 族，`family` 可选过滤），行情采样覆盖所有活跃 ticker；面板列移除 `Plan` / `Speed×` / `Ahead pp`，`Speed` 改为 `Δfilled ÷ Qty ÷ observed_min × 100`（%/min），`Remaining` 改为距交易所收市时刻（`market_close_at`，含半日市）的倒计时。后端 `test_route_speed.py` + `test_route_speed_bar_baseline.py` 93 passed；前端 `route-speed` 相关 vitest 10 passed。
>
> **Speed 面板默认折叠与 Dev 列（2026-12-15）**：exchange 分组默认全部折叠（点击组头展开/收起），组间固定按 exchange 字母顺序（不再按严重度重排）；新增 `Dev` 列放在 `Dev bps` 左侧，`vwap_dev = (Avg Px − Ivl VWAP) × sign × Filled`、`vwap_dev_bps = (Avg Px − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4`，sign：BUY=-1、SELL=+1（正=有利、负=不利）；`VWAP_DEVIATION` 仅按不利幅度 `-Dev bps` 告警。
>
> **bars_10s_t0 多来源去重口径（2026-12-16）**：`read_bars_window` 按 `(equ_ticker, order_as_of_date, mkt_timestamp)` 去重，仅在同一时间戳多来源时 J3 优先于 J2，不再删除 J3 未覆盖时段的 J2 行；混合来源仍由 `route_speed_bars` 的单一 J3 source 校验拒绝（fail-closed），避免局部 J3 覆盖被误判为完整覆盖。

## 审计整改（2026-10-25 全项目审计）

> 2026-10-25 全项目审计的整改项已全部闭环；逐项验收记录已随 2026-12-01 文档清理移出工作树（git 历史可查）。
> **优先级**：R1（A01/A02 准入与检查收敛 + A10/A11 工程基线）先于 DL-15/DL-19/DL-20/**DL-29/DL-30**；A02 是 DL-22 与 DL-25 的前置；DL-17 的闭环判定以 A01/A02 完成为准。**1e（DL-29/DL-30）排在 R1 之后、节点二之前**——它是两个视图基本使命的补齐，不进入下单路径。

| A | 审计 | 子任务 | 轮次 | 依赖 | 状态 | 子编号 |
|---|---|---|---|---|---|---|
| A01 | H1 | 准入白名单写入闭环（admin 权限 + roster 约束 + 密码加固 + 限速） | R1 | — | 已完成 | 076 |
| A02 | H2 | 下单前检查收敛（`pre_trade_checks` 四入口共用；补批量路径四层） | R1 | A01（审计同批） | 已完成 | 077 |
| A10 | E1 | `platform_data` 依赖修正（去 `emsxview-datapipeline`、补 `openpyxl`） | R1 | — | 已完成（2026-10-27：移除 `emsxview-datapipeline`，保留 `openpyxl`） | — |
| A11 | E2 | `greenlet` 显式声明 | R1 | — | 已完成（2026-10-27：requirements 显式声明） | — |
| A03 | M1 | 建议单状态回滚（CONFIRMING 不再永久卡死） | R2 | A02 | 已完成 | 078 |
| A04 | M2 | CostView 桥接与 MarketView 鉴权（token + 角色 + 绑定地址 + CORS） | R2 | — | 已完成 | 078 |
| A05 | M3 | 副作用端点补 `require_permission`（5 处）+ debug 仅 DEBUG 注册 + 每日确认弹窗角色门控 | R2 | A04 | 已完成 | 078 |
| A06 | M4 | 审计字段 `username` → `sub` + 断言测试 | R2 | — | 已完成（随 A01 交付） | 076 |
| A12 | E3 | Node 版本固定（engines + `.nvmrc`，Node 22） | R3 | — | 已完成（223） | 223 |
| A13 | E4 | 文档计数去硬编码 + `doc_check.py` 结构对账（方式变更，见整改卡 §2） | R3 | A12 | 已完成（2026-10-29） | 204–209 |
| A07 | L1 | 订单不在缓存时拒单 + 准入默认行为注释与实现统一 | R3 | A02 | 已完成（225：单笔/批量/route_order 父单缺失 409 + 审计 fail） | 225 |
| A08 | L2 | PM 授权按条件查询（去 `limit=5000` 全量 + 批量复用） | R3 | — | 已完成（225：按父单 id 精准取投影；批量预检一次加载） | 225 |
| A09 | L3 | locale 显式化 + 每日确认时区决策 + token-service 合并 | R4 | A13 | 已完成（226：en-US + Asia/Hong_Kong + token-service 单一来源） | 226 |
| A14 | E5 | 复杂度热点拆分（`get_intraday_features` 等 Top 3 优先，前端三件套排债） | R4+ | — | 已完成（227 `get_intraday_features`；228 handoff 参数对象；229 前端三件套拆分：RouteTable 857→640、monitor-board 754→423、ReportView 727→394） | 227/228/229 |
