# CostView HTML 报告 — 交接文档（下一会话）

> L2 | 权威：HTML 报告导出的接入方式与渲染器约束 | 不权威：报告口径缺口（见 `docs/report-tca-known-limitations.md`）

> 用途：供"优化 HTML 报告"的下一会话快速接手。
> 关联：`docs/archive/2026-09-16/006-costview-html-report/plan.md`（本次实施记录，已于 2026-09-16 归档）、
> `docs/report-tca-known-limitations.md`（口径缺陷清单）、提交 `5c9d9ba`。

## 现状一句话

CostView Report 页与 `GET /api/tca/monitoring/export-html` 共用同一份统一报告文档模型
`CostView/src/monitoring/report_document.py`（`REPORT_SECTIONS` + `build_report_document`）：
`report-summary` 与 `export-html` 共享缓存、同一份 `health`（同区间/同作用域 BDIB 健康扫描）与
`document`（小节顺序 / 共享展示块 / 口径脚注）。页面按 `document.sections` 渲染 React 组件并增强交互，
导出端按同一 ``document`` 渲染零 JS 自包含 HTML（内联 CSS + SVG 图表）；两边小节均带
`data-section-id` 锚点，由 `test_report_document.py` 与 `report-parity.test.tsx` 锁定
manifest / 共享格式化 golden 与内容 parity。CLI `scripts/reports/generate_tca_report.py` 仍共用
同一 HTML 渲染器（渲染器内部同样经 `build_report_document`）。

## 关键文件地图

| 文件 | 职责 |
|------|------|
| `CostView/api/routers/monitoring.py` | report-summary / export-html / export-anomaly-csv 端点（阈值解析复用 `CostView/api/config.py::parse_thresholds_query`；health 独立缓存 `_load_health_cached`） |
| `CostView/src/monitoring/report_document.py` | 统一报告文档模型：`REPORT_SECTIONS` manifest、共享展示块、共享格式化（前后端唯一来源） |
| `CostView/src/monitoring/tca_report_html.py` | HTML 渲染器（按 ReportDocument 小节顺序渲染；纯标准库，改样式/结构在此） |
| `CostView/module/lib/report-sections.ts` | 前端报告小节顺序常量（与 `report_sections.json` fixture 对齐） |
| `CostView/module/components/report/` | 前端补齐块组件：CredibilityBanner / DataQualityWarnings / TraderSummaryTable / PwpSmallMultiples / 扩展 EvaluationSummary、CoverageTable、BdibHealthAppendix、AnomalyTable |
| `CostView/src/monitoring/report_aggregator.py` | 报告数据聚合（KPI/走势/排行/直方图/PWP/extra/impact/anomaly） |
| `CostView/src/monitoring/anomaly_query.py` | 异常路由判定 + 阈值默认值 `DEFAULT_THRESHOLDS` |
| `CostView/src/monitoring/__init__.py` | 包导出（新模块须在此注册） |
| `CostView/src/monitoring/metric_coverage.py` | 38 项指标覆盖率白名单 `COMPUTED_METRICS` |
| `CostView/src/monitoring/bdib_health.py` | BDIB 健康附录 |
| `CostView/src/monitoring/time_range.py` | last 预设/日期区间解析 |
| `CostView/module/components/ReportView.tsx` | 导出按钮 + 阈值下发 |
| `CostView/module/services/api.ts` | `fetchExportHtml` |
| `CostView/module/lib/thresholds.ts` | 前端阈值（与后端 `DEFAULT_THRESHOLDS` 双处同步） |
| `scripts/reports/generate_tca_report.py` | CLI 入口（与 API 共用渲染器） |
| `CostView/tests/test_monitoring.py` | 后端测试（43 用例） |
| `CostView/module/__tests__/monitoring-view.test.tsx` | 前端导出按钮测试 |

## 数据流

```
前端 ReportView（统一筛选态 → last/broker/algo/symbol/exchange/granularity/thresholds）
  ├─ GET /api/tca/monitoring/report-summary
  │    → monitoring.py: _resolve_range → ThresholdRules.from_payload
  │    → 并行 _build_report_cached + _load_health_cached（同区间 + resolve_scope(exchange)）
  │    → TcaReportAggregator.build_report → attach_evaluation_summary（透传 exchange）
  │    → build_report_document(report, health, generated_at)
  │    → 响应顶层附 health + document（不污染缓存对象）
  │    → React: 按 document.sections 顺序渲染，消费共享展示块
  └─ GET /api/tca/monitoring/export-html
       → 复用同一 report 缓存 + health 缓存 → render_report_html(report, health, generated_at)
       → 内部 build_report_document → 同顺序/同锚点 HTML；有异常明细时打包 CSV zip
  └─ GET /api/tca/monitoring/export-anomaly-csv → 页面异常表全量 CSV 下载（同参数同源）
```

## 关键语义（改前必读）

### fill 是成交股数，不是百分比！
- `tca_route_summary.fill` = FillShares 总和（`tca_route_metrics.py:293`）
- 完成率 = `fill / RouteShares`（0-1），前端展示 ×100
- 前端 `thresholds.ts::getMetricValue('fill_pct')` 已修正为 `(fill/route_shares)*100`
- **勿再**把 `fill` 直接当百分比（历史 bug 已修）

### 阈值双处常量
- 后端：`anomaly_query.py::DEFAULT_THRESHOLDS`
- 前端：`thresholds.ts::DEFAULT_RULES`
- 前端导出时显式传 `thresholds` 参数覆盖（含 mode/warning/critical/enabled）
- 改阈值须同步两处

### 判定规则（S6 明细）
| 前端 key | 后端字段 | 缩放 |
|---|---|---|
| tracking_error_bps | pnl_vwap | ×1 |
| fill_pct | fill/route_shares | ×100 |
| volume_pct_adv20 | par_rate | ×100 |
| volume_pct_interval | par_rate_continuous | ×100 |
| intraday_volatility | pnl_vwap_continuous | ×0.01 |
| price_movement_pct | rpm | ×1 |

### 渲染器共用
- CLI 与 API 共用 `render_report_html()`——内部统一经 `build_report_document()`，改渲染器影响两处（统一增强是特性）
- 渲染器零依赖（纯 Python 生成 HTML + SVG），无 JS
- 新增报告小节：先改 `REPORT_SECTIONS` + `build_report_document` 共享块，再同步 `report-sections.ts` / `report_sections.json` 与两端渲染器；`test_report_document.py` + `report-parity.test.tsx` 为 parity 护栏
- 展示格式化：改 `report_document.py` 与 `report-format.ts` 时必须同步更新 `report_format_golden.json` 并跑两端测试
- 报告聚合 / 健康扫描缓存：`report-summary` 与 `export-html` 共用 `_build_report_cached` + `_load_health_cached`，缓存 key 纳入数据版本签名（报告为 `fill_bdib` / `processed_fills` / `raw_bdib` 三源 SQLite 主库+WAL；健康扫描另加 parquet 文件指纹），数据未变时成功结果长 TTL 1h 复用、源库更新自动换 key；健康扫描按交易日并行（最多 8 线程），在后台 daemon 线程 + Future 中执行，前台等待超时先返回 `skipped(timeout)`（不写缓存）让报告主体先出、后台完成后回填缓存，后台返回的 `skipped/error` 短 TTL 300s 避免重复阻塞；同 key 在途任务复用不重复扫描（任务绑定事件循环，跨 loop 不复用）
- 前端 Report 页：`ReportView` 以查询键做页面级内存缓存（`CostView/module/lib/report-cache.ts`，新鲜期 60s / 最多 8 条 LRU，按登录 token 隔离并随 token 变更清空），新鲜期内切回页签秒开且不重复请求；过期后先展示旧结果再由取数层后台 revalidate；筛选切换同步切到新 key 缓存（不沿用上一筛选旧报告）；前台 health timeout 的 payload 不写页面缓存

### 新增模块注意
- 新 py 模块须在 `CostView/src/monitoring/__init__.py` 注册导出
- 端点改后须**重启后端进程**才生效（`scripts/deploy/start-backend.ps1`；本次曾因旧进程 404）

## 当前已知问题 / 可优化点

1. **文件名**：`tca_report_<start>_<end>.html` 无时间戳，同区间重复下载会覆盖（浏览器默认）。可加 `_HHMMSS`。
2. **明细表**：S6 无分页/排序控件，大量异常时 HTML 大（当前 143KB）。可加前端分页或后端 LIMIT+分页。
3. **`monitoring-metrics.ts:42`**：`fill: '成交率'` label 不精确，应为 `成交股数`（监控热力图展示用，非完成率）。
4. **范围外**（`docs/report-tca-known-limitations.md`）：显性费用/返佣/税费（K1）、L2 订单簿（K2）、事前预测（K3）、可操作性（K4）——有条件后补齐。
5. **order 级明细**：当前 S6 是 route 级；如需 order 级可复用 `build_order_report()` 聚合逻辑。

## 已完成增强（2026-08-21 第二批）

### 分市场标签页
- 后端 `report_aggregator.py::_query_markets()`：报告新增 `markets` 清单（Exchange 去重 + route 数，
  **忽略 exchange 过滤**，尊重 broker/algo/symbol/preset），供前端标签页展示全部市场。
- 前端 `ReportView.tsx`：过滤栏去掉 exchange 输入框，改为**分市场标签页**（全部 + 各市场）。
  切换标签 → 按 Exchange 重载报告；导出 HTML 时自动携带当前市场。
- 测试：后端 `test_monitoring.py` 新增 markets 4 用例；前端 monitoring-view 新增标签页 2 用例。

### HTML 分市场标签页（radio 驱动，修复虚假跳转）
- `tca_report_html.py::_render_market_tabs`：从 CSS `:target` 锚点方案改为 **radio 驱动的纯 CSS 标签页**
  （`input:checked + label` 高亮 + `:checked ~ .mk-panel` 显示面板）。
- 修复 `:target` 的"虚假跳转"：早期方案点击标签产生页面锚点跳转（滚动跳动），且首次加载不显示任何面板；
  radio 方案默认选中「全部」、切换无滚动跳转，零 JS 保持离线自包含。
- 面板序号约定：panel 1 = 全部，市场 i → `nth-of-type(i+2)`。

### 执行方排行 SVG 宽度自适应
- `tca_report_html.py::_svg_hbar`：`width` 从固定 `780` 改为 `100%` + `preserveAspectRatio`
  （与分布与走势图 `_svg_wrap` 一致），排行图不再溢出面板。
- 验证：CLI 生成报告 5 张 SVG 全部 `width="100%"`，无固定宽度残留。

## 验证命令

```bash
# 后端
python -m pytest CostView/tests/test_monitoring.py -q
# 前端
cd frontend && npm test -- ../CostView/module/
# CLI 真实生成
python scripts/reports/generate_tca_report.py --last day
# 端点直测
curl "<API_BASE_URL>/api/tca/monitoring/export-html?last=day" -o report.html   # 默认 http://localhost:3000
# 边界
python -m pytest backend/api/tests/boundaries/ -q
```
