# 232 — Route 级实时执行速度监控（VWAP 重点）

> 父计划：无（独立优化项）｜分支：`232-route-speed-monitor`｜依赖：DL-15 行情订阅缓存、DL-04 算法族映射、DL-30 区间口径

## 1. 问题

ExecutionView 只有订单级监控（$Value / %Chg / Qty/ADV），路由级只有静态字段，盘中无法回答：

1. VWAP 路由的实时参与率是否已超过下单时设定的 vol cap？
2. 成交速度是否明显快于计划（会提前打完、失去 VWAP 跟踪）？
3. 成交均价与执行区间市场 VWAP 偏离是否过大？

盘后 `CostView/src/trader_metrics.py::bucket_fills` 依赖 `processed_fills` + `raw_bdib`，只覆盖已收盘交易日；盘中 `bars_10s_t0` 为空、`IntradayStoreReader` 无 fills 读口。因此不能复用盘后链路。

## 2. 方案（P2 三栏）

| 理论依据 | 技术方案 | 检验方法 |
| --- | --- | --- |
| 累计量差可还原区间量；累计 VWAP 差可还原区间 VWAP（`Σpx·q` 差分） | `route_speed_calc.derive_interval_market(base, now)`：`volume = Δcum_volume`，`vwap = (VWAP_n·VOL_n − VWAP_b·VOL_b)/ΔVOL` | 单测：正常/ΔVOL=0/VWAP 缺失三态 |
| 参与率 = 路由成交增量 ÷ 区间市场量 | `build_route_speed_row`：`interval_participation = Δfilled / interval_volume` | 单测：与手算值一致 |
| 日累计参与率是区间参与率的下界（分母更大） | `day_participation_lb = dayFill / cum_volume`；仅当它已超 cap 才告警 | 单测：下界超 cap → critical；未超 → 不告警 |
| 计划速度 = 数量 ÷ 策略窗口时长 | `planned_minutes`（`strategyStartTime`→`strategyEndTime`）；`speed_ratio`、`ahead_pp` | 单测：窗口缺失 → 不出 flag |
| 价格偏离按方向取不利符号 | `vwap_dev_bps = (avgPx − intervalVwap)/intervalVwap·1e4·sideSign` | 单测：BUY 正偏离不利、SELL 反向 |
| 实时订阅无逐笔成交，基线必须由进程内采样提供 | `route_speed_service`：按 ticker 6h 滚动样本 + 按路由起始时刻回查；无起始样本 → `since_first_sample` + `warming_up` | 服务单测：基线回查/降级/过期 |
| 只读监控不得触发 connect / INIT_PAINT 等待 | adapter 新增 `get_cached_routes()`（无副作用）与 `mkt_vwap` 属性 | 路由测试：mock facade，断言不调用 connect |
| 模块级轮询保证切页签不断基线 | `ExecutionModule` 调 `useRouteSpeed`（5s，`useAutoRefresh`）；面板只消费 | 前端单测：纯函数排序/过滤；手工验收 |

阈值（`route-speed-v1`，服务端常量）：参与率超 cap `>1.0` warning / `>1.25` critical；速度 `>2×` warning / `>3×` critical；进度超前 `>20pp` warning / `>35pp` critical；VWAP 不利偏离 `>10bps` warning / `>25bps` critical；`elapsed < 1min` 为 `warming_up`。

## 3. 范围锁

**新增**

- `backend/api/services/route_speed_calc.py`
- `backend/api/services/route_speed_service.py`
- `backend/api/routers/route_speed.py`
- `backend/api/tests/test_route_speed.py`
- `ExecutionView/module/types/route-speed.ts`
- `ExecutionView/module/services/route-speed-api.ts`
- `ExecutionView/module/hooks/use-route-speed.ts`
- `ExecutionView/module/lib/route-speed.ts`（+ `.test.ts`）
- `ExecutionView/module/views/RouteSpeedBoard.tsx`

**修改**

- `backend/api/services/bloomberg/adapter.py`（`_cached_routes` / `get_cached_routes` / `mkt_vwap`）
- `backend/api/main.py`（注册路由）
- `ExecutionView/module/views/ExecutionViewTabs.tsx`（`speed` 页签）
- `ExecutionView/module/hooks/use-execution-state.ts`（tab 联合类型）
- `ExecutionView/module/ExecutionModule.tsx`（模块级轮询与传参）
- `docs/api-contracts.md`（端点）
- `.gitignore`（`.metrics/`、`target/`）

**不做**：逐笔成交明细、历史回放/持久化、外部告警、新 WebSocket、盘后 TCA 口径变更。

## 4. 验收（P4）

- `cd backend/api && python -m pytest tests/test_route_speed.py -q` 全绿；`python -m pytest tests/ -q` 全绿。
- `cd frontend && npm run typecheck && npm run lint && npm run lint:modules && npm test` 全绿。
- `python scripts/doc_check.py` 退出码 0。
- 三道门禁：crapper 最差函数 CRAP < 10；dryer 无 ≥0.8 重复；mutator 存活体 = 0（工具不可用则标「未运行」）。
- 手工：Speed 页签列出活跃 VWAP 路由；`Filled`/`Avg Px` 与 Trade 页签一致；关闭行情开关时 `Data=no_quote` 且不告警；徽章数 = warning/critical 行数。

## 5. 已知限制

1. Bloomberg `VWAP` 覆盖 partial（20/33 touched，8 市场真实推送）→ 部分市场 `vwap_dev_bps` 长期 n/a。
2. 参与率依赖基线：进程启动前已工作的路由只能 `since_first_sample`；页面隐藏期间不采样。
3. 无逐笔成交：速度是 `filled` 差 / 时间，丢更新会短暂失真。
4. `strategyPartRate1` 可能缺失 → cap 检查不评估，仅保留日下界。
5. v1 无持久化：重启后基线清零。
