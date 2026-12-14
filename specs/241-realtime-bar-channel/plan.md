# 241 — 盘中实时 bar 通道（独立设计）

> L3 | 父计划：无（232 后续独立项）｜状态：**设计稿，P2 基线回填已局部实施（2026-12-14）**｜前置：232 的 Route Speed 面板与数据可得性实测（`docs/report-route-speed-data-availability.md`）
>
> **2026-12-14 局部实施例外**：仅实现「订阅基线为 `since_first_sample` 时用 `bars_10s_t0` final bar 回填路由起点」；`ROUTE_SPEED_BAR_SOURCE` 取 `fallback`（默认）/`off`（回滚），未实现 `compare` 阶段与全量 bar 源切换；`ROUTE_SPEED_BAR_MAX_AGE_SECONDS` 默认 300s。原因：网关中断后 PW 面板 `Ivl Vol` 只覆盖 20 分钟局部窗口，用户要求修正。详见报告 §14。

## 1. 问题

232 的 `Ivl Vol` / `Ivl Fill%` / `Ivl VWAP` 目前来自**进程内 mktdata 累计量/VWAP 采样**（5s 轮询、页面隐藏不采样、重启清零）。这条路径的优点是低延迟、无额外库 IO；缺点是：

- 行情通道/订阅异常时整列不可得（2026-12-11 网关未运行导致 17/17 `no_quote`）；
- 没有逐笔/区间成交明细，只能做累计量差分；
- 基线只能从路由起始或首次采样起算，跨进程无法回放。

盘中库 `bars_10s_t0` 已经由管道 J3 持续写入（2026-12-11 实测当日文件 63.8 万行、前一交易日 119.8 万行），理论上可以提供**同源、可 promote 到正式库**的 10 秒 bar。但直接把面板切到 bar 通道被判定为大工程：涉及跨文件、final 语义、新鲜度、索引与两条数据源的口径对齐。本设计把这个工程独立出来，不夹带在 232 的常规修复里。

## 2. 目标与非目标

**目标**

1. 为 Route Speed 提供可选的「bar 源」：区间量 = Σbar.volume，区间 VWAP = Σbar.value ÷ Σbar.volume（或按 bar 收盘价加权），均按 `[start, end)` 聚合。
2. 不可得/不新鲜时显式留空并给出原因，不插值、不用 T-1 数据。
3. 与现有订阅采样路径可对照、可回滚；默认关闭。
4. 只读：不新增 Bloomberg 连接、不写盘中库/正式库。

**非目标**

- 不改管道写入方式（D/D+1 分片、final 语义仍由管道决定）；
- 不把当日数据写入 `raw_bdib`（正式库保持 T-1）；
- 不做 tick/逐笔订阅，不新建 WebSocket；
- 不改变盘后 TCA/正式库 promote 口径。

## 3. 数据源与契约

| 项 | 值 |
| --- | --- |
| 库文件 | `${DATA_DIR}/intraday/intraday_YYYYMMDD.db`（按写入日；同一 trade_date 可能跨 D/D+1） |
| 表 | `bars_10s_t0` |
| 关键列 | `equ_ticker`, `order_as_of_date`, `mkt_timestamp`（交易所本地 `HH:MM:SS`）, `open/high/low/close`, `volume`, `num_trds`, `value`, `source`, `bar_state`, `as_of`, `watermark` |
| 可用状态 | 仅 `bar_state='final'`（forming 桶不参与；legacy NULL 按 final 兼容，见 232 读适配器） |
| 唯一键 | `(equ_ticker, order_as_of_date, mkt_timestamp, source)` |
| 读通道 | `data_access.IntradayStoreReader`（只读 `mode=ro`）；已实现 D/D+1 合并、按交易日过滤、同键去重（232） |

**聚合口径**

- 区间量：`Σ volume`，时间左闭右开；不把跨区间边界的 bar 按比例拆分（宁可少算，不猜）。
- 区间 VWAP：`Σ value ÷ Σ volume`（`value` 缺失时用 `Σ close×volume ÷ Σ volume`，并在 `Data` 标注 `bar_vwap_approx`）。
- 参与率：路由 `filled` 增量 ÷ 区间量；分母必须来自同一 `order_as_of_date` 与同一 `equ_ticker`。
- 基线：路由起始时刻之前的 bar 不需要；区间从 `max(route_start, first_final_bar)` 起算。若首个 final bar 晚于路由起始，标 `since_first_bar`，只覆盖 bar 可用窗口。

## 4. 方案比较

| 方案 | 做法 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A. 纯 bar 源 | Route Speed 全部改读 `bars_10s_t0` | 与正式库同源；可回放 | final 延迟约 10–20s；每次 5s 轮询要读盘；跨文件/新鲜度复杂；订阅通道正常时反而更慢 | 不作为默认 |
| B. 混合（推荐） | 订阅采样为主；bar 仅在订阅缺失/过期时兜底，或作为「对照值」展示 | 保留低延迟；异常时有第二来源；可逐单对照 | 两套口径需对齐；新鲜度不同 | **推荐，分阶段** |
| C. 管道推送 | 管道/网关把 final bar 推给后端 | 延迟最低 | 跨仓改造、WS/队列、运维成本高 | 另立项目，不在本设计 |

**推荐路径**：B。先做 `compare`（只读 bar、与订阅采样逐路由对照，不改变面板值），再在验收通过后允许 `bar_fallback`（订阅缺失时用 bar），最后才评估是否纯 bar。

## 5. 开关与配置（配置即契约，ADR-0012）

新增环境变量（默认关闭，随响应/日志披露）：

| 变量 | 取值 | 语义 |
| --- | --- | --- |
| `ROUTE_SPEED_BAR_SOURCE` | `off`（默认） / `compare` / `fallback` | off = 行为不变；compare = 计算 bar 值但只写对照日志/字段；fallback = 订阅缺失时用 bar 值 |
| `ROUTE_SPEED_BAR_MAX_AGE_SECONDS` | 默认 `60` | bar `as_of`/`watermark` 超过该秒数视为 stale，不参与 |
| `ROUTE_SPEED_BAR_MIN_BARS` | 默认 `1` | 区间内至少几根 final bar 才计算；不足标 `insufficient_bars` |
| `ROUTE_SPEED_BAR_COMPARE_TOLERANCE` | 默认 `0.05` | compare 模式下 volume/VWAP 差异告警阈值（相对） |

开关关闭时不得读盘中库（避免无谓 IO）；`compare`/`fallback` 只允许读，不触发任何写入或订阅。

## 6. 读路径设计

```
route_speed_service.compute_snapshot()
  ├─ 现有：订阅采样 → interval_volume / interval_vwap
  └─ 新增（开关开启）：
       bar_source = IntradayBarSource(trade_date, ticker, start, end)
         ├─ IntradayStoreReader.read_bars_window(ticker, start, end)
         ├─ 过滤 final + order_as_of_date == trade_date
         ├─ 新鲜度：max(as_of, watermark) 距 now ≤ ROUTE_SPEED_BAR_MAX_AGE_SECONDS
         ├─ 聚合：Σvolume / Σvalue
         └─ 输出 (volume, vwap, status, as_of, bar_count)
```

- **每轮只读活跃路由的 ticker**，按 `(trade_date, ticker)` 去重；同一 ticker 的多条路由复用一次查询。
- 时间窗按路由起始/当前时刻计算，限制最大窗口（例如 6h），避免误传全天导致大表扫描。
- 查询必须命中 `(equ_ticker, order_as_of_date, mkt_timestamp, source)` 索引前导列；禁止 `SELECT *` 全表扫描。
- 结果可在进程内按 `(trade_date, ticker, start, end, watermark)` 做短 TTL 缓存（≤5s），避免同轮多路由重复读盘；缓存过期后重新读。
- 不合并不同 `source` 的 bar；同一 ticker/时间若出现多个 source，按 `source` 分组，优先 `intraday-j3`（待与管道确认），否则显式 `multiple_bar_sources`，不猜。

## 7. 去重与跨文件

- 复用 232 已实现的 `IntradayStoreReader`：D/D+1 合并、`trade_date` 过滤、同键去重（final 优先、较晚 `as_of`/`watermark`）。
- 聚合前再次按键 `(ticker, trade_date, mkt_timestamp, source)` 去重，避免 reader 之外的重复。
- 跨文件只影响「读取位置」，不改变交易日期；禁止把 D+1 文件中 `order_as_of_date=D+1` 的 bar 计入 D。
- 若 D+1 文件缺失但 D 文件有部分 bar，仍可用；`Data` 标 `partial_cross_file`（仅在确实缺文件时）。

## 8. 新鲜度与不可得原因

新增/复用 `data_status` 维度：

| 字段 | 取值 | 含义 |
| --- | --- | --- |
| `bar_source` | `off` / `ok` / `stale` / `missing` / `insufficient` / `partial` | bar 通道状态 |
| `bar_as_of` | ISO 或空 | 最新 final bar 的 `as_of`/`watermark` |
| `bar_count` | 整数 | 区间内 final bar 数 |

不可得时：`Ivl Vol` / `Ivl Fill%` / `Ivl VWAP` 保持 `null`，`Data` 列追加 `no bars` / `stale bars` / `insufficient bars` / `partial bars`；不插值、不用 T-1。

## 9. 与订阅采样的对照（compare 模式）

- 同一路由同时计算 `subscription` 与 `bar` 两套 `interval_volume` / `interval_vwap`；
- 只在 `compare` 模式写结构化日志：`route_key, ticker, window_start, window_end, sub_volume, bar_volume, sub_vwap, bar_vwap, diff_ratio, bar_status`；
- 差异超过 `ROUTE_SPEED_BAR_COMPARE_TOLERANCE` 时告警，但不改变面板值；
- 验收要求：连续一个完整交易日、目标市场覆盖率 ≥ 90%、volume 差异中位数 ≤ 5%、VWAP 差异中位数 ≤ 5bps（具体阈值在实施前复核）；
- 对照结论登记到 `docs/report-route-speed-data-availability.md`，不得用 compare 数据改写正式结论。

## 10. 降级与边界

- 盘中库缺失/不可读/表缺失 → `bar_source=missing`，回落到订阅采样（若开关为 fallback）；off/compare 下不影响现有值。
- bar stale / final 不足 → 不参与；fallback 模式下若订阅也不可用，指标留空。
- 不因 bar 读取触发 Bloomberg 连接、不等待 INIT_PAINT、不写库。
- 进程重启后订阅采样基线清零；bar 源可从盘中库回看，但只用于当前区间，不用于历史回放。
- 多 source / 多文件 / 时区不一致时显式标注，不静默合并。

## 11. 性能与容量

- 活跃路由通常 < 100；按 ticker 去重后每轮查询 ≤ 100 次，索引点查。
- 每轮读取上限：`ROUTE_SPEED_BAR_MAX_WINDOW_MINUTES`（建议 360）；超过则截断并标 `window_truncated`。
- 禁止在请求路径做全表 `COUNT(*)`；只按 ticker+时间窗读。
- 5s 轮询下，单轮 bar 读取预算 < 200ms（开发机实测后写回本设计）；超时降级为 `missing`，不阻塞面板。

## 12. 测试与验收

**单元/集成**

- 聚合：正常窗口、空窗口、只有 forming、final+forming 混合、跨 D/D+1、重复键、缺 `value`、零成交量；
- 新鲜度：stale、未来时间、`as_of` 损坏、watermark 缺失；
- 对照：subscription vs bar 的 volume/VWAP 差异计算与告警；
- 开关：off 不读库、compare 不改值、fallback 仅在订阅缺失时生效；
- 索引：`EXPLAIN QUERY PLAN` 断言命中唯一索引，无全表扫描。

**实盘验收（一个完整交易日）**

- 目标市场（JP/IJ/AU/US/EU）活跃 VWAP 路由 bar 覆盖率 ≥ 90%；
- `Ivl Vol` 与订阅采样差异中位数 ≤ 5%，`Ivl VWAP` ≤ 5bps；
- 跨文件：美/欧路由在 D+1 文件可见（232 已验证）；
- stale/缺失时 `Data` 原因正确，面板无插值；
- 5s 轮询无超时堆积，P95 读取 < 200ms；
- 关闭开关后行为与 232 完全一致。

## 13. 实施顺序（建议）

1. **P0 只读适配**：`IntradayBarSource` + 聚合/新鲜度 + 单测；不接面板。
2. **P1 compare**：`ROUTE_SPEED_BAR_SOURCE=compare`，写对照日志；跑一个完整交易日。
3. **P2 fallback**：订阅缺失时用 bar；`Data` 标 `bar_fallback`；复测。
4. **P3 评估**：是否纯 bar / 是否替换订阅采样；另开 ADR。

每阶段独立 PR，不夹带；P2 之前不得改变面板现有数值。

## 14. 开放问题

1. `source` 取值（`intraday-j2` / `intraday-j3`）的优先级与是否可能同键多 source。
2. 拍卖/开收盘 bar 是否计入区间量（当前建议计入，按 `mkt_timestamp` 左闭右开）。
3. bar 的 `value` 是否在所有市场可靠；不可靠时的 VWAP 回退口径。
4. D+1 文件写入延迟的上限（决定 `ROUTE_SPEED_BAR_MAX_AGE_SECONDS` 与 fallback 时机）。
5. 是否需要把 bar 源结论回写到正式库/TCA 口径（当前明确不回写）。

## 15. 范围锁

**本设计不改代码**。实施时预计只改：

- `backend/api/services/intraday_bar_source.py`（新增，纯聚合/新鲜度）
- `backend/api/services/route_speed_service.py`（开关与 source 选择）
- `backend/api/config.py`（4 个 env 开关）
- `backend/api/tests/`（聚合/降级/对照）
- `docs/`（本设计、数据可得性报告、README）

不改：`data_access` 读适配器（232 已完成）、管道写侧、正式库、`raw_bdib`、下单路径。

## 16. 市场覆盖 handoff：PW（Warsaw）

> **状态（2026-12-11）**：已实施并生产验证。上游 PR #77（动态 universe：活跃订单/路由 → 全部 ticker）、#78（GMT → 交易所本地）、#79（`IntradayTickRequest` TRADE 聚合 10 秒 bar）。生产重启后池 **639** 只、PW **15** 只、J3 10 秒行 **2,442/493 ticker**、未响应 0；下游 `IntradayStoreReader` 已能读到 `ACP PW Equity` 的 10 秒 bar。ZAB 在无成交的窗口可能没有 bar，这是「无成交」而不是覆盖缺失。

2026-12-11 实测（handoff 前）：`bars_10s_t0` 当日覆盖 617 只标的，**不含任何 PW 标的**；同日的 ZAB PW 活跃路由无法从 bar 还原 16:50:17 的市场累计量，只能依赖订阅采样，而订阅采样在进程重启后基线会重置。以下请求保留为验收口径（已完成）：

**请求（EMSXDataPipeline，管道仓库实施）**

1. 把活跃路由涉及的 PW 标的纳入 J3 10 秒 bar 采集范围（至少包含 `ZAB PW Equity`、`KGH PW Equity`、`PGE PW Equity` 等当日活跃标的；以路由/订单订阅集合为准，不写死名单）。
2. 写入 `bars_10s_t0` 时保持 `order_as_of_date` 为**交易日期**，`mkt_timestamp` 为交易所本地 `HH:MM:SS`，窗口结束后置 `bar_state='final'`。
3. 保留期与现有盘中库一致（30 天整文件清理）；不写入正式库，不改变 T-1 promote 边界。

**验收**

- 同一交易日 PW 标的在 `bars_10s_t0` 有 final bar；
- `Σbar.volume`（按 ticker + `order_as_of_date` + 时间窗）与网关 `VOLUME` 增量对账，差异中位数 ≤ 5%（排除网关丢更新/时点差，逐条解释）；
- `Σbar.value ÷ Σbar.volume` 与订阅采样的区间 VWAP 差异 ≤ 5bps；
- 本仓 `IntradayStoreReader.read_bars_window` 能读到 PW（D/D+1 合并、final 过滤已就绪）。

**边界**

- 本仓不修改管道；handoff 完成前，PW 继续使用订阅采样，`Ivl Vol`/`Ivl Fill%` 在 `since_first_sample` 时按 232 的基线口径披露。
- 不因该 handoff 改变 232 的默认行为；bar 源仍按本设计 §5 的 `off → compare → fallback` 分阶段接入。
