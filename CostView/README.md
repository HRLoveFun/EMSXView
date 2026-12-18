# CostView Module

> L2 | 权威：盘后 TCA 模块结构、端点表与 CLI | 不权威：报告口径缺口（见 `docs/report-tca-known-limitations.md`）

> **Post-Trade TCA Analytics** · 🟡 **Beta** · Independent Microservice (port 8002)

---

## Overview

The **CostView** module provides post-trade TCA (Transaction Cost Analysis)
and broker recommendation services. It runs as an independent FastAPI service,
is a **read-only consumer** of the analytical SQLite stores (via `data_access/`,
all connections `mode=ro`), and never writes to any database.

> 成熟度分级定义见主 [README.md §0](../README.md#0-模块成熟度分级契约定义)。定级 **Beta** 的证据：`python -m pytest CostView/tests/ -q` 全绿（含 CLI 入口与黄金样本回归）；已知限制清单公开发布；**23 个** API 端点全部可追溯到代码。欠缺（诚实列出）：测试覆盖率未量化（`pyproject.toml` 已配 pytest + coverage 但未设 `--cov-fail-under` 门槛）、无 CostView 专项运维手册（`docs/ops/service-management.md` 未覆盖本模块，故不进 GA）、黄金样本回归依赖冻结快照与 golden 基线（缺失时自动 skip）。

> **执行简报（230）**：前端 `CostView → Brief`，端点 `GET /api/tca/brief`，时间范围可选当天 / 上一交易日 / 最近数据日 / 每周 / 每月 / 每季 / 每年 / 自定义区间；以订单为主粒度输出概览、买卖拆分、完成分桶、成本、重点订单、异常与数据缺口，并在右栏按 **Route 粒度**镜像同一组面板做对照（`route_stats`；盘中临时口径无逐 route 明细，右栏显式披露不可用）。金额统一双币展示：美元金额 / 本币金额；多币种时间范围本币不可直接加总，后端本币合计为 `null` 并披露 `coverage.currencies`。单日按**所选市场的本地日期**解析（`CostView/src/brief_time.py`），`auto` 只在同一目标日内选择正式/临时来源，不改变日期或范围。口径与数据边界以 `CostView/src/execution_brief.py` 的模块文档与 `docs/report-tca-known-limitations.md` 为准。

## Architecture

```
CostView/                          # CostView domain
├── pyproject.toml                 # Pip package (emsxview-costview)
├── api/                           # Independent microservice
│   ├── main.py                    # FastAPI app entry (<COSTVIEW_PORT>, default 8002)
│   ├── config.py                  # Service configuration
│   ├── requirements.txt           # Python dependencies
│   └── routers/
│       ├── costview.py            # TCA analysis endpoints (/api/tca/*)
│       ├── monitoring.py          # Monitoring endpoints (/api/tca/monitoring/*)
│       ├── trader.py              # 交易员复盘台 (/api/tca/trader/*，210 PR-1)
│       └── brief.py               # 执行简报 (/api/tca/brief，230：日/周/月/季/年/自定义)
├── src/
│   ├── tca_query_service.py       # TCA query orchestrator (reads tca_route_summary precomputed table)
│   ├── tca_query_builder.py       # SQL query builders (库/表缺失 → 降级空结果, 009)
│   ├── tca_utils.py               # pure functions (date/time, cohort, scorecard)
│   ├── tca_cache.py               # query result cache (Redis; 连接失败 → 降级直查)
│   ├── query_cli.py               # QueryEngine 类（CLI 命令分发目标）
│   ├── __main__.py                # CLI 入口：python -m CostView.src（退出码 0/2/3，见 §4.2）
│   ├── trader_query.py            # 交易员复盘台 SQL（订单列表 / 筛选项 / 报告内执行摘要，210）
│   ├── trader_metrics.py          # 交易员复盘台纯函数（徽章 / KPI / 探针，210 PR-1）
│   ├── trader_models.py           # 交易员复盘台契约模型（210 PR-1）
│   ├── trader_service.py          # 交易员复盘台编排（列表 / 详情 / peer / CSV 导出，210）
│   ├── execution_brief.py         # 执行简报聚合（订单级概览/完成分桶/成本/未成交，230）
│   ├── monitoring/                # bdib_health · metric_coverage · report_aggregator · report_document ·
│   │                              # report_dims · anomaly_query · tca_report_html · time_range
│   └── evaluation/                # 综合评估 · 分层 · 配对 · 排名 · 券商分 · 信号 lift（DL-26）
├── tests/                          # 规模跑命令看（python -m pytest CostView/tests/ -q）：
│                                   #   test_report_metrics 133 / test_monitoring 59 /
│                                   #   test_tca_query_service 27 / test_data_freshness 11 /
│                                   #   test_order_aggregation 9 /
│                                   #   test_cli_entrypoint 3（参数化展开 9）/
│                                   #   test_golden_samples 1 /
│                                   #   test_trader_metrics 34 / test_trader_query 15 /
│                                   #   test_trader_service 39 / test_trader_router 20 /
│                                   #   test_signal_lift 10）
├── scripts/                        # golden 基线生成（gen_golden.py / make_golden_snapshot.py）
# 注：原 data.migrated.202609022339/（2026-09-02 数据迁移留证，约 145GB，从未入版本库）
#     已于 2026-09-16 确认数据根稳定指向 ${EMSXVIEW_DATA_DIR}（D:\db）后经用户确认删除；
#     `.gitignore` 的 `CostView/data.migrated.*/` 规则保留以防迁移脚本再次产生归档目录
```

> **数据根（唯一来源）**：`${EMSXVIEW_DATA_DIR}` 环境变量 > 默认 `~/emsx_data`（`data_access/config.Config.DEFAULT_DATA_DIR`）。库/表常量唯一来源 `data_access/config.py`，禁止在本模块硬编码。
> **数据更新触发**（010-extract-pipeline）：`platform_data/pipeline_jobs.py`（`trigger_pipeline` / `get_job`）与 `/api/tca/trigger-update`、`/api/db/update` 端点已移除；数据更新维护的唯一写入方是独立仓库 EMSXDataPipeline，经 backend 鉴权代理（`POST /api/tca/runner/run` / `GET /api/tca/runner/status`，`backend/api/routers/costview.py`）转发至其 Runner（`POST /run`、`GET /status`，本机 `:8100`，单任务模型，重复触发返回 409 幂等受理）。

## Deployment

### Standalone (microservice mode)
```bash
cd CostView
pip install -e .                    # Install emsxview-costview package
cd api
pip install -r requirements.txt
python main.py                      # Starts on :8002
```

### 路由桥接（backend 单进程内访问 TCA）
```bash
# backend/api/main.py 经 EMSXVIEW_OPTIONAL_MODULES（默认 costview:CostView）挂载
# /api/tca/* 到 core :3000，前端单入口访问，无需单独启动 :8002
cd backend/api
python main.py
```

## Endpoints

共 23 个端点（10 个 costview 路由 + 7 个 monitoring 路由 + 5 个交易员路由 + 1 个执行简报路由），按路由文件分组：

| Endpoint | Description | Source |
|----------|-------------|--------|
| `POST /api/tca/analyze` | Run TCA analysis with optional filters (route 级，读 `tca_route_summary`) | `api/routers/costview.py` |
| `POST /api/tca/analyze-orders` | TCA order-aggregate query（`TCA_ORDER_AGG_ENABLED` 默认开启，`env=0` 可关闭并降级提示） | `api/routers/costview.py` |
| `POST /api/tca/scorecard` | Broker/strategy cohort scorecard | `api/routers/costview.py` |
| `POST /api/tca/evaluation/report` | 027 综合评估报告（与报告内嵌 `evaluation` 章节同一编排） | `api/routers/costview.py` |
| `GET /api/tca/broker-scores` | 券商分项得分快照（DL-24/217；不合成综合评分） | `api/routers/costview.py` |
| `POST /api/tca/recommendations/pin` | Pin a broker recommendation handoff（ExecutionView 经 `GET /api/broker-recommendations` 读取） | `api/routers/costview.py` |
| `GET /api/tca/handoff/post-trade/{order_id}` | Peek ExecutionView → CostView handoff | `api/routers/costview.py` |
| `GET /api/tca/data-freshness` | TCA 数据新鲜度（最新交易日 / 滞后工作日数） | `api/routers/costview.py` |
| `GET /api/tca/capabilities` | 当前可见的能力开关（订单级 / 核心基准 / 风险冲击 / 评估） | `api/routers/costview.py` |
| `GET /api/costview/regime-distribution` | Per-day regime label counts（响应含 `latest_date`，区间无数据时披露标签最新交易日） | `api/routers/costview.py` |
| `GET /api/tca/monitoring/bdib-health` | BDIB data health scan | `api/routers/monitoring.py` |
| `GET /api/tca/monitoring/metric-coverage` | Computed-metric non-NULL coverage | `api/routers/monitoring.py` |
| `GET /api/tca/monitoring/report-summary` | TCA report aggregation（含 `side_summary` 与各小节方向拆分字段；顶层附 `health`（同区间/同作用域 BDIB 健康扫描）与 `document`（统一 ReportDocument：小节顺序/共享展示块/口径脚注）） | `api/routers/monitoring.py` |
| `GET /api/tca/monitoring/report-filter-options` | Report filter dropdowns (time-independent; avoids a second full aggregation) | `api/routers/monitoring.py` |
| `GET /api/tca/monitoring/anomaly-thresholds` | Anomaly route-filter thresholds | `api/routers/monitoring.py` |
| `GET /api/tca/monitoring/export-html` | One-click self-contained HTML report download（与 report-summary 共用缓存与 ReportDocument；压缩包内含全量异常 CSV） | `api/routers/monitoring.py` |
| `GET /api/tca/monitoring/export-anomaly-csv` | 当前筛选下异常路由全量 CSV（与页面/HTML 导出同参数，页面异常表一键下载） | `api/routers/monitoring.py` |
| `GET /api/tca/trader/orders` | 交易员订单复盘列表（服务端分页/排序 + KPI + 质量探针 + 当前页逐笔补列；筛选维度含市场 `exchange`） | `api/routers/trader.py` |
| `GET /api/tca/trader/orders/{order_id}` | 订单详情（routes/fills/时间线逐桶参与率/成本分解/主动被动/延迟） | `api/routers/trader.py` |
| `GET /api/tca/trader/orders/{order_id}/peer` | 同类 peer 分位（8 维指纹 + 两级口径 + 延迟 p90；样本不足不给分位） | `api/routers/trader.py` |
| `GET /api/tca/trader/export` | CSV 导出（订单汇总 / 成交明细；服务端流式输出，UTF-8-SIG + 3 行 `#` 注释 + 公式注入防护；orders 50k / fills 500k 上限在首块前判定 → 422） | `api/routers/trader.py` |
| `GET /api/tca/trader/filter-options` | 交易员筛选下拉（traders/strategy_types + 维度表；含市场 `exchanges`，维度表缺失时回退 `Exchange` DISTINCT） | `api/routers/trader.py` |
| `GET /api/tca/brief` | 执行简报（订单级概览 / 买卖拆分 / 完成分桶 / 成本 / 重点订单 / 异常 / 数据缺口 + `route_stats` Route 级对照；时间范围 `today/prev/day/week/month/quarter/year`、显式 `start_date/end_date` 或单日 `trade_date`（三者互斥）；`source=formal|auto|intraday`，`auto` 正式优先、缺目标日再盘中；响应含 `resolution`（请求→实际时间范围/来源/原因）、`data_status`（ok/no_data/no_trades/not_ready）与双币字段（`*_usd` / `*_local` + `currency`/`currencies`） | `api/routers/brief.py` |

> 报告口径缺陷清单见 [`docs/report-tca-known-limitations.md`](../docs/report-tca-known-limitations.md)（§一 硬缺口 / §三 口径脚注）。
>
> **报告口径（当前口径，`SPEC_VERSION 2026.11.25e`）**：①`tca_route_summary.Amount` 是**委托股数**（非金额），异常明细单列「委托股数」；成交金额（本币/美元）与异常金额门槛均为 `fill × p_avg`（USD 列再乘汇率），零成交路由按 `RouteShares × p_avg × 汇率` 计。②订单参与率**不按组内求和判定**：单路由看自身参与率、多路由看组内最大路由参与率（求和不可加总），`>100%` 标 `par_suspect`、`>1000%` 为 critical。

### 信号与规则回检（DL-26/221，月度/周度）

`python scripts/qa/signal_lift_report.py --month YYYYMM`（或 `--week` 取上一个完整自然周）只读 `tca_route_summary`，输出
`logs/qa/signal_lift/signal_lift_<start>_<end>.json`：每条告警规则的命中/未命中成本差
（按日 z 标准化、`Exchange × 名义额五分位` 分层、`OrderId` 聚类 95% CI），并归档规则指纹
与 `SPEC_VERSION`。成本派生规则（`pnl_vwap_bps` / `intraday_volatility`）照常输出但不进入
`any_actionable_signal`；订单级规则在路由层标 `available=false`（v0 不伪造）。区间内无
`tca_route_summary` 行时退出码 **3** 并打印最新汇总日期，避免把管道滞后误当成「0 样本」。

## 筛选交互（UI 约定）

目标是「一次点击完成切换」：短枚举平铺、长列表可搜索、已选条件常驻可见。

| 组件 | 适用 | 关键行为 |
| --- | --- | --- |
| `components/SegmentedField.tsx` | 2–6 个短枚举（方向 / 排序 / 导出格式等） | 平铺按钮，点击即切换；多选模式再点取消，`clearValue` 提供「全部」 |
| `components/DateRangeField.tsx` | 日期区间（Brief / Report 的「自定义」可编辑，其余页签按能力冻结） | 起止成对输入，起始 ≤ 截止由 min/max 互相约束，未来日期不可选，倒置以刚改动的一端为准 |
| `components/SearchableSelect.tsx`（re-export 共享 `@/components/searchable-select`） | 选项 > 6 或多选（交易员 / 标的 / Broker / 算法 / 市场），以及时间范围 / 聚合粒度（单选） | 输入即过滤（多关键词 AND）、↑↓/Enter/Esc、已选/最近/全部分组、已选 chip 可直接移除、`allowCustom` 支持自由输入；弹层固定向下展开（`side="bottom"`，不覆盖触发框），打开期间冻结分组顺序且隐藏已选 chip，勾选只更新标记、列表与弹层不位移 |

约定：

- 常用维度常驻首屏，长尾维度收进「更多筛选」并显示生效项数徽标（见 `TraderFilterBar`）。
- 多选控件不因选择而关闭，允许连续勾选；单选控件选中即关闭。
- 最近使用值按 scope 记录（`lib/recent-values.ts`），同一作用域最多 6 个，列表顶部置顶。
- **时间范围（2026-12-09 起）**：界面标签为「时间范围」，解析结果区同样称「时间范围」（不再使用「期间」这一旧叫法），与聚合粒度同用 `SearchableSelect` 单选下拉；时间行固定三格（时间范围 / 日期区间 / 聚合粒度），在任何子模块都占同一位置，不适用的按能力矩阵冻结（暗色置灰 + 原因提示，不加图标），不按页签增减字段。选「自定义」时日期区间可编辑，首次展开自动补齐近 7 天，日期不得晚于今天；Brief / Report 的非自定义时间范围、Monitoring / Configure 的日期区间均冻结。切换页签时预设按目标页白名单收敛（Brief 的「当天 / 上一交易日」落到 Report / Monitoring 时回落「最近数据日」），避免下拉无选中项而后端静默回落。
- 筛选变更立即生效；页码统一由 `lib/trader-filters.ts` 的 `traderFiltersToQuery` 换算，非翻页变更回到第 1 页。
- **Brief 条件「变更即生效」**：时间范围（预设或自定义日期）与维度筛选直接写入模块级共用筛选态，查询键随之变化并自动重新取数；包头只保留一个「刷新」按钮，用于按当前条件手动重取（没开自动检查或想立即刷新时用）。面板不再出现第二个「生成简报」按钮——生效入口按子模块收敛：Brief / Report / Trader / Monitoring / Evaluation 改完即生效，Analysis 用面板的 Analyze，Scorecard 用页内「计算评分卡」，Configure 不使用筛选（`lib/filter-capabilities.ts::filterApplyMode` 是唯一判定）。
- **Brief 单日按市场本地日期解析**：`today` = 所选市场本地当天，`prev` = 上一交易日（周末回退到周五，暂未接交易所节假日日历），`day` = 该市场正式库最近数据日；多市场当前不在同一交易日时单日请求返回 422，要求只选一个市场或改用正式区间。自定义区间结束日不得晚于市场今天，未来日期 422。
- **Brief 自动刷新是「探测式」**：每 1 分钟（可切 5 分钟或关闭）调用 `/api/tca/data-freshness`；`today` / `prev` / `day` / `week` 在数据日变化时自动重取，`month` / `quarter` / `year` / 自定义区间只提示「数据已更新（大区间请手动刷新）」。展示临时口径或自动口径的「当天/上一交易日」时直接重取简报，以便收盘后及时切到当日临时。间隔存 `localStorage`（`emsx_costview_brief_refresh_v1`），页面隐藏时不探测、恢复可见时立即补一次。
- **Brief 数据来源与范围解耦**：`auto` 只在**同一目标日**内选择来源——正式库已有该日 → 正式；否则 → 当日临时；区间范围固定正式并在 `resolution.reason` 说明。临时口径读 `intraday_order_snapshots`（运营库订单投影的只读镜像），支持同一套维度筛选（暂不支持 Algo，选中时 422），标 `provisional`；IS / 机会成本 / 延迟成本与未成交订单的委托金额不可得，均在 `data_availability` 披露。文件存在但表缺失、清单状态异常或清单交易日不一致时返回 503 `data_not_ready`，只有清单可用且确实 0 单才返回 `data_status=no_trades`。次日日更后同一订单以正式数据为准，排名与对外结论只用正式口径。

## 指标口径（2026-11-27 起）

- **Report 统一文档模型（2026-12-16 起）**：`CostView/src/monitoring/report_document.py` 是报告内容装配的唯一来源——`REPORT_SECTIONS` 声明小节顺序（header/credibility/market_overview/kpi/data_quality/side_summary/trader_summary/rankings/market_charts/charts/impact/anomaly/evaluation/coverage/health_appendix/footer），`build_report_document(report, health, generated_at)` 输出共享展示块（可信度、数据质量提示、买卖拆分、交易员摘要、排行门槛、异常提示、评估摘要、覆盖率缺口日）与统一展示格式化。`report-summary` 同时返回同一份 `health` 与 `document`，前端 `ReportView` 按 `document.sections` 决定小节顺序/存在性并消费共享块；HTML 渲染器同样按该文档迭代并按 `data-section-id` 输出锚点。通用展示格式化（数值/金额/百分比/日期/历时/加权覆盖/空值）由 `report_document` 与前端 `report-format.ts` 通过同一份 `CostView/tests/fixtures/report_format_golden.json` 约束。Regime 分布标注为「页面上下文（固定近 30 天，不随报告筛选变化，不属于导出报告）」；评估章节作用域随报告市场过滤（`ScorecardFilters` / `TcaFilters` 支持 `exchange`）统一。
- **Report 买卖方向（2026-12-15 起）**：方向统一由 `report_measure.side_case_sql` / `normalize_side` 归并（`B`/`BUY` = 买入，`S`/`SELL` = 卖出，其余与缺失 = 其他）；`report-summary` 的 `side_summary`（买/卖/其他/合计）与各小节方向拆分字段（市场概览、成交金额排名与趋势、pnl 分布、按日走势、Broker/Algo 排行、PWP 曲线、冲击分解）共用同一加权口径。前端 `components/report-view/side.tsx` 是方向徽标/配色的唯一来源（买红、卖绿、其他灰）；异常明细支持按方向筛选。HTML 静态报告同步展示买卖拆分表、KPI 买卖行、市场概览买卖列、排行方向拆分表、冲击买卖列与 PWP/日走势/直方图方向序列。覆盖率、BDIB 健康度、市场环境（Regime）与综合评估属方向无关小节，不做方向拆分。
- **Report 加载缓存与性能（2026-12-17 起）**：`report-summary` 与 `export-html` 共用报告聚合缓存，缓存 key 纳入数据版本签名（`fill_bdib` + `processed_fills` + `raw_bdib` 三源 SQLite 主库/WAL 指纹，评估环境分层同口径；健康扫描另含 `bdib_10s` parquet 文件指纹），数据未变时成功结果长 TTL 1h 复用、源库更新自动换 key；健康扫描按交易日并行（最多 8 线程），并在后台 daemon 线程 + Future 中运行——前台等待超过 12s 先返回 `skipped(timeout)` 让报告主体先出（该次结果不写缓存），后台完成后回填缓存；后台返回的 `skipped/error` 短 TTL 300s 避免重复阻塞。前端 `ReportView` 使用查询键级内存缓存（`module/lib/report-cache.ts`，新鲜期 60s / 最多 8 条 LRU，按登录 token 隔离并随 token 变化清空），切回页签或重复筛选先秒开、过期后后台 revalidate；筛选切换同步切到新 key 缓存不沿用旧报告，前台 health timeout 的 payload 不写页面缓存以便下次重试。
- **金额双币（2026-12-14 起）**：Brief 的委托金额 / 成交金额 / 未成交金额 / 机会成本同时下发 USD 与**本币**两套字段（`*_usd` / `*_local`）。本币合计只在组内币种一致时计算；多币种（如同时含 USD 与 HKD）直接相加没有业务含义，此时本币字段为 `null`、前端显示「—」，并在 `coverage.currencies` 披露币种清单。
- **Brief 统计粒度切换（2026-12-14 起）**：统计面板不再左右并排两套，而是同一组面板用「订单级 / Route 级」切换，默认订单级。两侧的委托 / 成交金额、股数与完成率合计按定义一致，真正差异只在：①完成分桶（订单级按整单状态分桶，Route 级按逐 route 状态分桶）；②多路由订单的维度归属（订单级按成交股数最大路由归属，Route 级逐行归属）；③筛选语义（订单级「任一路由命中即保留整单」，Route 级逐 route 行级命中）。盘中临时口径没有逐 route 明细，Route 级选项禁用并提示。完成状态分桶与算法 / 交易员 / 券商分布同时展示「订单占比」与「Route 占比」两列（分别按去重订单数与 route 数计算，后端 `share_of_orders` / `share_of_routes`）。
- **完成分桶顺序（2026-12-14 起）**：超成交（数据矛盾）→ 零成交 → 部分成交 → 完全成交，数据矛盾与未执行优先暴露。
- **异常命中值精度（2026-12-14 起）**：`anomaly_query.evaluate_metrics` 是命中规则数值的唯一源头，`value` 统一 `round(..., 2)`；Brief 异常摘要与 CSV / HTML 文本再以两位小数渲染（如 `Pnl VWAP 190.05bps`、`ADV20 Participation 27.90percent`）。
- **时间范围文案单源**：`module/lib/filter-capabilities.ts::PERIOD_OPTIONS` 是预设标签/说明的唯一来源，共用面板下拉与 Brief「时间范围」解析展示共用；日期统一由 `report-format.ts::formatTradeDate` 渲染为 `YYYY-MM-DD`。
- **Pnl VWAP 必须带口径展示**：Analysis 为路由未加权均值（当前页），Scorecard 为 `|pnl_vwap|` 未加权均值，Report/Brief 为成交额加权，Trader 为订单内股数加权；不得都叫 `Avg Pnl VWAP`。统一文案见 `module/lib/metric-labels.ts`。
- **页面结构**（2026-12-09）：Overview 页退役，消除「看板继承 Analysis 隐藏筛选」的耦合。默认落地页为 Brief；数据新鲜度并入 Brief 头部（独立走 `/api/tca/data-freshness`），Regime 分布并入 Report，上次导出记录移入 ExportDialog。筛选改为**模块级共用面板**（`components/UnifiedFilterPanel.tsx`），各页消费同一份统一筛选态；生效方式按子模块收敛（见上节），Analysis 由面板 Analyze 手动触发。
- **Scorecard**：`avg_fill_pct = Σfill / ΣRouteShares × 100`；`avg_volume_pct_adv20 = mean(fill / adv_20d × 100)`（逐路由比值再平均）；`avg_daily_volatility = mean(daily_volatility)`；真实日内波动率列不可得时 `avg_intraday_volatility = null`，代理量见 `avg_abs_pnl_vwap_continuous_bps`；`avg_price_movement_pct = mean(|p_close/p_arrival − 1| × 100)`；每个指标随 `metric_coverage` 披露 `n_used / n_total / pct`。
- `low_fill_rate` 标志改用 cohort 完成率 `<80%`；不再用平均成交股数判定。

## 不做什么（职责边界）

- **不触发 ETL**：数据更新唯一写入方是独立仓库 EMSXDataPipeline；触发链路（含失败与幂等语义）见 [schema-contract §3.2](../docs/schema-contract.md#32-etl-触发链跨仓库costview-是只读消费者)。
- **不写任何数据库**：全部经 `data_access` 只读连接（`mode=ro`），WRITE/admin tier 请求被拒绝。
- **不直连 Bloomberg**：无 blpapi 依赖。
- **不重复实现 ETL 入口**：`src/__main__.py` + `src/query_cli.py` 仅为只读巡检 CLI（见下方 §CLI），不承担任何数据写入职责。

## CLI（只读巡检）

```bash
# 仓库根执行；退出码 0=成功 / 2=数据源不可用 / 3=结果为空且加了 --fail-on-empty
python -m CostView.src --query fills      --date 20260408
python -m CostView.src --query summary    --date 20260408 --output json
python -m CostView.src --query raw-fills  --order-id 12345
python -m CostView.src --query log        --last 10
python -m CostView.src --query tickers    --ticker-type equ_ticker
python -m CostView.src --query inventory        --date 20260408   # DL-05 数据盘点
python -m CostView.src --query fit-cost-model   --date 20260408   # DL-13 成本模型拟合落盘
python -m CostView.src --query cost-calibration                   # DL-13 样本外校准
```

> `--query` 取值共 10 个：`fills` / `raw-fills` / `log` / `order-log` / `orders` / `tickers` / `summary` / `inventory` / `fit-cost-model` / `cost-calibration`。入口由 `tests/test_cli_entrypoint.py` 锁定，详见主 [README.md §4.2](../README.md)。

## Verification

```bash
# 运行单元测试（规模以实跑为准）
python -m pytest CostView/tests/

# 黄金样本回归（口径漂移硬阻断；缺 golden 基线/冻结快照时自动 skip）
python -m pytest CostView/tests/test_golden_samples.py -v

# 覆盖率（未设门槛，仅观测）
python -m pytest CostView/tests/ --cov=CostView/src --cov=CostView/api --cov-report=term-missing

# 健康启动验证（standalone 模式）
cd CostView/api && python main.py    # Swagger: http://<host>:<COSTVIEW_PORT>/docs
```

## Dependencies

包级依赖声明在 `pyproject.toml`（`pip install -e .`）：`pydantic`、`pandas`、`scipy`、`emsxview-platform-data`（`emsxview-datapipeline` 已于 2026-09-16 移除，管道迁独立仓库）。
微服务进程依赖见 `api/requirements.txt`（fastapi / uvicorn / redis 等）。

- `data_access/`（仓库内只读数据访问层，非独立 pip 包）
- Redis (for cross-process handoff in microservice mode + query cache；缓存连接失败自动降级直查)
- No Bloomberg EMSX session required
- No PostgreSQL required (SQLite only)

## Nginx Routing

```nginx
location /api/tca/ {
    proxy_pass <COSTVIEW_BASE_URL>/api/tca/;   # 默认 http://localhost:8002，环境变量 COSTVIEW_HOST / COSTVIEW_PORT
}
```

---

*Status: Independent microservice with Redis handoff to main EMSXView service.*
*Last updated: 2026-12-17（Report 加载性能：后端缓存纳入数据版本签名并延长 TTL、健康扫描按日并行且后台回填、前端查询键级内存缓存与 stale-while-revalidate）。此前：2026-12-14（Brief：金额双币（USD / 本币，多币种不可加总）、统计面板「订单级 / Route 级」切换（去掉左右并排重复）、完成分桶顺序改为超成交→零成交→部分→完全、时间范围文案单源与日期统一 `YYYY-MM-DD`；共用筛选面板移除「策略类型」，Brief 下线「策略类型分布」）。此前：2026-12-09（Brief 生成入口收敛：筛选面板不再重复提供「生成简报」，Brief 包头只保留「刷新」；筛选生效方式统一由 `filterApplyMode` 判定；Brief 头部改为「标题 + 刷新」与「新鲜度 / 口径 / 自动检查」两组工具区）。此前：2026-12-01（Brief「待处理订单」统一更名为「重点订单」，仅展示名与文档，接口与字段不变）。此前：2026-11-30（Brief 筛选修复：表单复数键 → 请求单数键映射补齐，维度筛选真正下发；已选标签改用 `FilterSummaryBar` 汇总展示，不再逐下拉堆叠 chip。同日此前：Overview 页退役：默认落地页改为 Brief，数据新鲜度并入 Brief 头部、Regime 分布并入 Report、上次导出移入 ExportDialog；Analysis 成为唯一带筛选的查询页，历史 `overview` 页签自动迁移到 Brief）。此前：2026-11-27（口径一致性：订单级新增 `fill_pct`、`par_rate` 改为组内最大参与率；Trader/Brief 异常阈值随 Configure 下发；新增 `report-filter-options` 端点避免首屏二次聚合；评估结果按筛选+DB 签名缓存；Report/Monitoring 覆盖率改用后端微平均；补齐异常清单的连续参与率/连续盈亏/RPM 判定；Scorecard 修正 fill/ADV20/daily vol/price move 公式并披露逐指标覆盖率；Pnl VWAP 按页面统一命名与 tooltip，Overview/Analysis 同时展示未加权与成交额加权值。此前：2026-11-04（210 PR-10 CSV 导出：订单汇总 / 成交明细，服务端流式输出 + UTF-8-SIG + 版本注释 + 注入防护 + 首块前判定行数上限；F1 前端补充：Analysis 订单表成交金额改 `fill×p_avg`、`Amount` 单列「委托股数」；2026-11-03：210 PR-0a/0b F1 `Amount` 语义纠正 + F2 参与率拆分；210 PR-1 订单列表 / 筛选项；210 PR-2 订单详情端点，桶和=总成交、参与率比值 0.99–1.01、残差 <0.5bps 实测达标）*
*Last verified: 2026-09-15（端点清单与行号提取自 `api/routers/` 源码；测试计数经 grep `def test_` 统计并与 pytest 实际收集数比对；`python -m pytest CostView/tests/` 实测 217 passed。**未做运行时验证**——服务启动响应、端口连通性与查询延迟未在本轮测量）*
