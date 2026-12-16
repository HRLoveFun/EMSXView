# Route Speed 实时数据可得性与覆盖率（232）

> L3 | 权威：`Ivl Fill%` / `Ivl Vol` / `Vol Cap` / `Ivl VWAP` 的实时来源、实测覆盖率、临时库复用情况与 `raw_bdib` 边界 | 不权威：面板列口径（见 [`ExecutionView/README.md`](../ExecutionView/README.md) §Views）、管道实现（见 [`EMSXDataPipeline-TECHNICAL_GUIDE.md`](EMSXDataPipeline-TECHNICAL_GUIDE.md)）

> **结论有效范围**：实测时刻与终端/环境绑定，行情通道恢复或切换后必须复测（§8）。本文只回答「数据从哪来、今天能不能拿到、拿不到时面板怎么披露」，不改面板公式。

## 1. 结论摘要（2026-12-11 实测）

1. **面板的「不猜数」行为已生效**：17 条活跃 VWAP 路由全部 `unavailable`，不可得字段均为 `null`，`Data` 列给出原因；没有任何插值或用 T-1 数据冒充当日实时值。
2. **恢复前第一阻塞是行情通道，不是公式**：16:14 HKT 调 `/api/execution/route-speed`，`quote=no_quote` 17/17、`baseline=none` 17/17；16:34 HKT 调 `/api/market-state/snapshot`（同一批 ticker + `AAPL US Equity`）返回 `tickers: []`。运行配置 `.env` 为 `EMSXVIEW_GATEWAY_MODE=on`，而网关 `:8101` 未监听（`000`）；`on` 模式按设计不启动直连 mktdata 事件泵（[`data-domain.md`](spec/data-domain.md)「实时通道」），因此订阅缓存冻结/为空。**17:07 HKT 已启动网关并复测通过（见 §10）**：同一批路由 `quote=ok` 15/15、`Ivl Vol` 15/15、`Ivl VWAP` 15/15。
3. **`Vol Cap` 覆盖率独立地低**：实时 17 条 VWAP 路由中 5 条有 `strategyPartRate2`（29.4%）；12/10 盘中库 `route_params_snapshot` 752 条路由中，`strategyPartRate1` 非空 10 条、`strategyPartRate2` 非空 78 条（任一非空 88/752 = 11.7%）。12/11 该表仅 4 行为空值。
4. **`Plan` / `Speed×` / `Ahead pp` 当前普遍不可得**：实时 17/17 缺 `strategyStartTime` / `strategyEndTime`；12/10 `route_params_snapshot` 752 条中策略窗口字段均为空串。`Elapsed` 有 11/17 可由 `routeCreateTime` 得到。
5. **`raw_bdib` 保持 T-1**：最新 `order_as_of_date=20261210`，当日 3,257,298 行；`bdib_daily_summary` 最新 `trade_date=20261210`。今日（20261211）无正式库数据。
6. **盘中 bar 已存在但按写入日分片**：`intraday_20261211.db` 含 20261210 的 1,198,426 行（822 只）与 20261211 的 638,339 行（377 只）；`intraday_20261210.db` 含 20261210 的 253,763 行（240 只）。同一交易日的 bar 被拆到两个文件，ticker 交集为 0；按 `trade_date` 单文件读取的消费者会看到半天。
7. **临时库存在重复与空转**：12/10 的成交在 `intraday_20261210.db` 与 `intraday_20261211.db` 之间有 93 个 `(OrderId, RouteId, FillId)` 重复键（来源 run 不同）；`intraday_raw_fills`（0 行）、`blotter_snapshots`（0 行）、`route_params_snapshot`（本仓无消费方）、`intraday_fills`（本仓无读取口）等表当前消费不足。

## 2. 指标 → 数据源 → 覆盖率

| 指标 | 数据源 | 采样方式 | 实测覆盖率 | 不可得原因 |
| --- | --- | --- | --- | --- |
| `Ivl Vol` | mktdata `VOLUME`（当日累计成交量） | 进程内逐票样本，5s 轮询；`EMSXVIEW_INTRADAY_STATE_ENABLED` 默认开启；网关 `on` 模式依赖 `:8101` | 16:14 HKT：0/17（网关未运行，订阅缓存无该批 ticker） | `no_quote` / `stale` / 无基线 / ΔVOL ≤ 0 |
| `Ivl Fill%` | 路由 `filled` 增量 ÷ `Ivl Vol` | 同上 | 0/17（分母不可得） | 同 `Ivl Vol`；另需路由基线 |
| `Ivl VWAP` | mktdata `VWAP`（累计 VWAP） | 同上；由累计值差分还原区间 VWAP | 0/17；字段矩阵历史实测 20/33 触及、8 个市场有真值（[实时字段记录](report-marketview-live-fields.md) §2） | 无 `VWAP`、`VWAP=0` 占位、行情过期 |
| `Vol Cap` | 路由 `strategyPartRate1` / `strategyPartRate2`；缺失时用下单时持久化的 `strategyParams` 快照提取 | EMSX 路由订阅字段；下单/改单时写运营库 `route_strategy_params` | 实时 5/17（29.4%，均为 `PartRate2`）；盘中库 12/10 88/752（11.7%）；新单可由下单快照兜底（§11） | 券商未推送且下单未提交可识别字段 |
| `Plan` / `Speed×` / `Ahead pp` | 路由 `strategyStartTime` / `strategyEndTime` + 数量；缺失时用下单快照的 `StartTime` / `EndTime` | 路由订阅字段；下单/改单快照 | 实时 0/17；盘中库 12/10 0/752；新单可由下单快照兜底（§11） | 券商未推送、字段为空串且下单未提交窗口 |
| `Elapsed` | `routeCreateTime`（与 `strategyStartTime` 取较晚者） | 路由订阅字段 + 交易所时区 | 实时 11/17 | 起始时间缺失或跨日 |
| 基线 | 进程内 6h 滚动样本 | 首次观测建基线；起始前有样本则回查 | 16:14 HKT：0/17 | 行情不可得；进程重启清零 |

> 说明：`route-speed` 的 5s 采样是**进程内**的，不写在任何库；因此「重启后基线清零」是设计取舍，不是数据缺陷。页面隐藏时 `useAutoRefresh` 跳过采样，恢复可见时立即补一次。

## 3. `raw_bdib` 能否提供实时区间成交量

**不能按「当日实时」口径使用。** 事实与理由：

1. `raw_bdib` 最新 `order_as_of_date=20261210`（实测 2026-12-11 16:20 HKT），20261210 有 3,257,298 行；**没有 20261211 的行**。
2. `raw_bdib` 是 1 分钟 bar 的正式历史库，不是逐笔/秒级实时流；即使有当日行，也无法直接还原 5s 粒度的区间量。
3. 唯一写入方是独立仓库 `EMSXDataPipeline`；本仓库以 `mode=ro` 只读（[`docs/spec/data-domain.md`](spec/data-domain.md)「Read-only access channel」）。在 EMSXView 里为实时量新增写入会直接破坏唯一写入方与读写分层。
4. 让管道在盘中写 `raw_bdib` 会把「正式库 = T-1 日更」改成「正式库盘中可变」：与 100GB 单写者、索引/分区、盘后再跑重算的现有模型冲突，也会让排名/对外结论所依赖的「正式数据」失去稳定快照语义。
5. 用 20261210 的数据填 20261211 的 `Ivl Vol` 属于「用 T-1 冒充当日实时」，直接违反本项的不猜数约束。

**「不动 raw_bdib」的完整做法**：

- 面板只读 `intraday_quotes` / `mkt_vwap` / `get_cached_routes()`，不新增库写入、不改 `raw_bdib` schema、不新增当日行；
- `raw_bdib` 继续服务**已收盘**区间的量价（例如 `interval_series` 在盘中库缺数时的回落）与盘后 TCA；
- 若未来要做真正的实时 bar，另立设计，读 `bars_10s_t0`（盘中库）而不是 `raw_bdib`，并单独解决跨文件、final 语义与新鲜度（§4）。

## 4. 盘中 bar 通道：现状与大工程量判断

`intraday_YYYYMMDD.db` 的 `bars_10s_t0` **确实在写**，但当前不具备「按交易日元数据可读」的条件：

| 文件 | 交易日期 | 行数 | ticker 数 | 备注 |
| --- | --- | ---: | ---: | --- |
| `intraday_20261210.db` | 20261209 | 1,155,700 | — | 前一交易日 |
| `intraday_20261210.db` | 20261210 | 253,763 | 240 | 亚洲时段 |
| `intraday_20261211.db` | 20261210 | 1,198,426 | 822 | 美/欧时段，写入日已是 12/11 |
| `intraday_20261211.db` | 20261211 | 638,339 | 377 | 当日亚洲时段 |

- 同一交易日 `20261210` 的两部分 **ticker 交集为 0**：240 只亚洲标的在 12/10 文件，822 只美/欧标的在 12/11 文件。`IntradayStoreReader(trade_date)` 只打开一个文件，因此按 `trade_date=20261210` 读取会漏掉美/欧半天。
- bar 仅 `bar_state='final'` 可用；10s 粒度 + final 语义与面板 5s 轮询不同步。
- 若把 `Ivl Vol` 切到 bar 通道，需要同时设计：跨文件/滚动窗口解析、按 ticker+时间的索引前导列查询、final 前后状态、新鲜度/延迟披露、以及临时库到正式库的 promote 边界。这是**独立设计**，不夹带在 232 的修复里；232 继续使用订阅缓存样本，缺数时显式留空。
- **独立设计已成稿**：[`specs/241-realtime-bar-channel/plan.md`](../specs/241-realtime-bar-channel/plan.md)（未实施）。推荐「订阅采样为主 + bar 对照/兜底」的分阶段路径（`off → compare → fallback`），默认关闭；不改管道写侧、正式库与 `raw_bdib`。

## 5. 临时库复用与浪费评估

### 5.1 消费方盘点（本仓库）

| 表 | 本仓消费方 | 12/11 行数 | 判断 |
| --- | --- | ---: | --- |
| `bars_10s_t0` | `interval_series.py`（final 过滤，DL-30） | 1,836,765 | 已消费；存在跨文件半天问题 |
| `intraday_order_snapshots` | `CostView/src/execution_brief.py` | 6 | 已消费；今日写入偏少 |
| `order_intent` | `MarketView/routers/pretrade.py` | 0 | 已接线，今日空 |
| `snapshot_t0` | `MarketView/routers/pretrade.py` 仅做存在性判断 | 1,199 | 值未消费 |
| `intraday_fills` | 本仓无读取口 | 3,322 | 仅管道内部/promote 使用 |
| `intraday_raw_fills` | `IntradayStoreReader.read_raw_fills()` 存在但无调用方 | 0 | v3 J1 载荷今日未写入 |
| `route_params_snapshot` | 本仓无消费方 | 4 | 与实时 `Vol Cap` 最相关，但未接线 |
| `blotter_snapshots` | 本仓无消费方 | 0 | 空转 |

### 5.2 重复与浪费

- **成交重复**：交易日期 `20261210` 的 `intraday_fills` 在 12/10 文件 914 行、12/11 文件 1,497 行；按 `(OrderId, RouteId, FillId)` 连接有 **93 个重复键**，两侧 `source_run_id` 不同（例如 `intraday-20261210T155720` 与 `intraday-20261210T160029`）。说明增量拉取窗口重叠，临时库未按业务键去重。
- **bar 非重复、是拆分**：按 `(equ_ticker, order_as_of_date, mkt_timestamp)` 连接，12/10 与 12/11 文件的 20261210 行重复数为 **0**；问题是同一交易日被写入日分片到两个文件。
- **空转**：`intraday_raw_fills`、`blotter_snapshots`、`route_params_snapshot` 在本仓无消费方；12/11 的 `intraday_order_snapshots` 只有 6 行（12/10 为 1,101 行），需要确认采集作业是否按预期运行。

### 5.3 为什么成交与行情的实时写入影响不同

| 维度 | 成交（fills） | 行情（bars） |
| --- | --- | --- |
| 产生方式 | 事件驱动，只在有成交时产生 | 连续时间序列，交易时段持续产生 |
| 体量 | 数千行/日（12/10 两个文件合计约 2,400 行） | 百万行/日（12/10 合计约 145 万行 10s bar） |
| 幂等性 | 可按 `(OrderId, RouteId, FillId)` 去重，重复可容忍 | 需按 `(ticker, timestamp, source)` 唯一，写入放大明显 |
| 实时写入代价 | 低；下游 promote/正式入库再做双层哈希去重 | 高；会与唯一写入方、T-1 分区和索引维护冲突 |
| 当前落点 | 盘中临时库（`intraday_fills` / v3 `intraday_raw_fills`） | 盘中临时库 `bars_10s_t0`；正式库仍 T-1 |
| 面板消费 | 路由 `filled` 来自 EMSX 订阅，不读临时库 | `Ivl Vol` 来自 mktdata 订阅，不读临时库 |

结论：成交可以「先写、后去重」，行情不宜在盘中写入正式库；面板的实时量应继续走订阅缓存，临时 bar 只作为已收盘/可接受 10s 延迟场景的候选通道。

## 6. 待决事项（需用户裁决，本文不替用户定）

1. **`Vol Cap` 覆盖率提升**：已按建议实施——下单/改单时把 `strategyParams` 原样载荷与保守提取的 `part_rate1/2`、`start/end_time` 写入运营库 `route_strategy_params`；route-speed 在券商实时字段缺失时兜底，并以 `persisted_part_rate1/2` 标注来源。券商实时值始终优先；识别不了的字段仍显式 `no cap` / `no schedule`。实现与限制见 §11。
2. **临时库复用不足的收口**：已按建议实施读侧方案——`IntradayStoreReader` 按交易日合并 D/D+1 文件、按业务键去重，并补齐各表消费方归属（§12）。管道写侧的「单文件按交易日落盘」不在本次范围；若后续采用，需与 `EMSXDataPipeline` 协同。
3. **行情通道恢复方式**：已按路径①启动上游 `emsx-gateway`（17:07 HKT，`on` 模式自动重连），复测见 §10。若网关再次不可用，路径②仍作为回滚方案：改 `EMSXVIEW_GATEWAY_MODE=off` 并重启后端（直连，文档给出的回滚窗口 ≤10s）。恢复后每次按 §8 复测 `quote` / `VWAP` / `VOLUME` 覆盖率，再确认面板告警阈值是否需要按真实覆盖调整。
4. **盘中实时 bar 通道**：已按 §4 另立设计，见 [`specs/241-realtime-bar-channel/plan.md`](../specs/241-realtime-bar-channel/plan.md)；本次不实现取数。

## 7. 对面板口径的影响

- 面板已按「不可得留空 + Data 列说明」实现；本次补充了 `since first sample (partial window)` 与 `no interval volume` 两个显式原因，避免把「首次采样后的局部窗口」误读为完整执行区间。
- `Vol Cap` 与 `Plan` 的低覆盖不是公式问题；在数据补齐前，`Cap×` / `Speed×` / `Ahead pp` 会长期显示 `—` 并标注 `no cap` / `no schedule`，这是诚实口径。
- 任何「用日累计参与率下界」的兜底只用于已经确定超 cap 的告警（`PARTICIPATION_OVER_CAP_LB`），不用于展示实时参与率。

## 8. 复测方法与触发条件

```bash
# 1) 面板端点（只读，不触发连接）
curl -s "http://127.0.0.1:3000/api/execution/route-speed?family=vwap&include_all=false"

# 2) 行情通道是否存在这些标的
curl -s "http://127.0.0.1:3000/api/market-state/snapshot?tickers=TLKM%20IJ%20Equity,AAPL%20US%20Equity"

# 3) 正式库最新交易日（不要对 raw_bdib 做 count(*)，100GB 全表扫描）
python -I - <<'PY'
import sqlite3
con = sqlite3.connect(r"file:D:\db\raw_bdib.db?mode=ro", uri=True)
print(con.execute("select max(order_as_of_date) from raw_bdib").fetchone())
con.close()
PY

# 4) 盘中库按交易日分布（文件路径按 ${EMSXVIEW_DATA_DIR}）
python -I - <<'PY'
import sqlite3
p = r"D:\db\intraday\intraday_20261211.db"
con = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
print(con.execute(
    "select order_as_of_date, source, bar_state, count(*) "
    "from bars_10s_t0 group by 1,2,3 order by 1"
).fetchall())
con.close()
PY
```

必须复测的触发条件：行情通道恢复/切换（网关或直连）、券商字段变更、盘中库文件命名或 promote 规则变更、交易时段变化（美股开盘 21:30 HKT / 欧股开盘 15:00 HKT）。

## 9. 证据清单

- 端点实测：2026-12-11 16:14 HKT，`summary={routes:17, evaluated:17, flagged:0, unavailable:17}`；`quote=no_quote` 17/17；`cap=route_part_rate2` 5/17；`schedule=missing` 17/17。
- 市场状态实测：2026-12-11 16:34 HKT，同一批 ticker 返回 `tickers: []`。
- 行情通道：`.env` 含 `EMSXVIEW_GATEWAY_MODE=on`；`curl :8101/health` 返回 `000`（未监听）；`on` 模式不启动直连 mktdata 泵。
- 正式库：`raw_bdib` / `bdib_daily_summary` 最新均为 `20261210`；`raw_bdib` 20261210 计 3,257,298 行。
- 盘中库：`intraday_20261211.db` 437.2 MB；`intraday_20261210.db` 4,578.1 MB；bar 分布见 §4。
- 策略字段：12/10 `route_params_snapshot` 752 行，`PartRate1` 10、`PartRate2` 78、策略窗口非空 0；12/11 4 行且 cap/窗口为空。
- 重复成交：20261210 在 12/10/12/11 两文件间 93 个 `(OrderId, RouteId, FillId)` 重复键。

## 10. 2026-12-11 17:07 HKT 行情通道恢复复测

**操作**：在 `C:\Users\hrchen\Documents\EMSXDataPipeline` 运行 `scripts/ops/gateway_restart.ps1`。日志显示 `no gateway listening on 8101; starting fresh` → `watchdog exit=0`；`GET :8101/api/gw/v1/health` 返回 `mktdata_session=up`、`connected=true`、`subscriptions=245`。

**复测结果**（后端仍为 `on` 模式，网关恢复后自动重连；未改 `.env`、未重启后端）：

| 检查 | 结果 |
| --- | --- |
| `/api/market-state/snapshot` | 路由标的（SP/PW）全部有 `last/bid/ask/volume`；15 秒内 `VOLUME` 增量 4–3,397，确认行情在跳 |
| `/api/execution/route-speed?include_all=true` | 15 条活跃 PW 路由：`quote=ok` 15/15、`window=ok` 15/15、`baseline=since_first_sample` 15/15 |
| `Ivl Vol` / `Ivl Fill%` / `Ivl VWAP` | 15/15、15/15、15/15（区间量 4–14,607；区间 VWAP 15.62–31,071.73） |
| `Dev bps` | 1/15 有值（`ZAB PW` −12.24 bps，方向为有利，未触发告警）；其余 14 条 `QUEUED` 无成交均价 |
| `Vol Cap` / `Plan` | 0/15、0/15（PW 路由券商未推送 `PartRate` 与策略窗口） |

**口径确认**：

- 区间量/VWAP 差分与参与率公式在真实盘口数据上产出预期值，`interval_volume > 0` 且 `interval_vwap` 落在当日价格区间附近。
- 本次基线均为 `since_first_sample`（服务在网关恢复前已启动，且这批路由起始早于首个样本）；Data 列已显示 `since first sample (partial window)`，不冒充完整执行区间。
- 恢复后 `quote` 全绿，证明 16:14 的 `no_quote` 是通道问题而非端点/公式问题。
- `Vol Cap` 与 `Plan` 仍为 0/15，与 §2 的字段覆盖率结论一致；这两项要靠下单时持久化（§6 待决 1）解决，不是行情恢复能补的。

**后续复测建议**：在 US 开盘（22:30 HKT）或欧股盘中再跑一次，确认跨市场 `VWAP` 覆盖与 `interval_vwap`；网关每日 06:50 例行重启后按 §8 重跑一次。

## 11. 下单时持久化 Vol Cap 与策略窗口（已实施）

### 11.1 写入

- 运营库新表 `route_strategy_params`（`backend/api/models/execution_state.py`），按 `(order_id, route_id)` 唯一：
  - `param_json`：下单/改单实际提交的 `strategyParams` 原样载荷；
  - `part_rate1` / `part_rate2` / `start_time` / `end_time`：保守提取值（可空）；
  - `broker` / `strategy_name` / `strategy_type` / `source` / `created_at` / `updated_at`。
- 写入点（全部**失败不阻断交易**）：
  - 单笔下路由 `POST /api/orders/route`；
  - 批量路由 `POST /api/orders/batch-route`；
  - 单笔改路由 `POST /api/routes/modify`；
  - 批量改路由 `POST /api/routes/batch-modify`。
- 改单提交新 `strategyParams` 时覆盖同一 `(order_id, route_id)` 行，不新增。

### 11.2 提取规则（保守，不猜）

`backend/api/services/strategy_params.py`：

- 显式 `Rate1` / `Rate2` / `PartRate1` / `PartRate2` 优先；
- 通用 cap：字段名含 `max` 且含 `vol`/`part`，或 `particp rate` / `volume limit` / `participation rate` 等；
- 窗口：`StartTime` / `Start` / `EndTime` / `End` 等；
- 明确排除 `min` / `target` / `tgt` / `would` / `floor` / `dark`；
- 没有 `fieldName` 的位置字段不映射（原始载荷仍完整保存，供人工复核）。

### 11.3 读取与优先级

- `route-speed` 端点加载 `route_strategy_params`，按 `(sequence, routeId)` 匹配；
- 券商实时 `strategyPartRate1/2` 任一有效 → 用实时值，忽略快照；
- 实时缺失 → 用快照，`data_status.cap` 标 `persisted_part_rate1/2`，不冒充 `route_part_*`；
- 实时策略窗口为空 → 用快照窗口，`data_status.schedule=ok`；
- DB 不可用/未启用 → 空映射，行为与实施前一致（显式 `no cap` / `no schedule`）。

### 11.4 覆盖边界

- **只覆盖实施后的新单/改单**：历史路由没有下单快照，仍按券商实时字段；因此 `Vol Cap` 覆盖率不会追溯提升。
- **提取是保守映射**：券商字段语义未完全标准化（`Max % Volume` / `AuctPartRate` / `Rate1` 等），无法识别的字段保持缺失；原始 `param_json` 可供后续人工/规则补充。
- **不改变券商实时值优先级**：快照只填空，不会覆盖实时 cap/窗口。
- **持久化不影响交易**：写入失败只记 warning，路由提交结果不变。

### 11.5 测试

- `pytest tests/test_strategy_param_extract.py`：字段名归一化、显式/通用 cap、窗口、禁用/空值、排除项、无 fieldName 不猜。
- `pytest tests/test_route_speed.py`：快照 cap/窗口兜底、实时值优先、service 层 `persisted_params` 注入。
- `pytest tests/test_route_strategy_params_repo.py`：`(order_id, route_id)` upsert 覆盖、按 order 读取。

## 12. 盘中库跨文件读取与去重（已实施）

### 12.1 读侧改动

`data_access/storage/intraday_store_reader.py`：

- `db_paths()` 同时返回 `intraday_D.db` 与 `intraday_D+1.db`；`available()` 任一存在即可用。
- `_query()` 在存在的文件中执行同一 SQL 后合并结果；所有带交易日语义的读取都显式过滤：
  - `bars_10s_t0` / `intraday_fills` / `intraday_raw_fills` → `order_as_of_date = trade_date`；
  - `snapshot_t0` / `intraday_order_snapshots` → `trade_date = trade_date`；
  - `order_intent` 无交易日期列，按 `(order_key, valid_from, export_ts)` 去重保留版本。
- `dataset_status()` 跨文件统计：任一文件有该交易日的行即 `ok`；所有存在文件都有表但无该日行才是 `empty`。

### 12.2 去重键

| 表 | 去重键 | 保留 |
| --- | --- | --- |
| `bars_10s_t0` | 读侧按 `(equ_ticker, order_as_of_date, mkt_timestamp)` 去重（同时间戳多来源 J3 优先于 J2，不删除 J3 未覆盖时段的 J2 行）；`final` 优先，其次较晚 `as_of` / `watermark` |
| `intraday_fills` | `(OrderId, RouteId, FillId, order_as_of_date)` | 最新 `ingested_at` |
| `intraday_raw_fills` | `(OrderId, RouteId, FillId, order_as_of_date)` | 最新 `ingested_at` / `fetched_at` |
| `snapshot_t0` | `(equ_ticker, trade_date)` | 最晚 `last_bar_time`，其次更大 `volume` |
| `intraday_order_snapshots` | `(sequence, trade_date)` | 最新 `updated_at` / `collected_at` |
| `order_intent` | `(order_key, valid_from, export_ts)` | 保留各版本，只去完全相同重复 |

### 12.3 修复的影响

- 同一交易日 D 的美/欧 bar 现在能通过 `IntradayStoreReader(D)` 读到（从 D+1 文件合并），不再「只看到亚洲半天」。
- `read_bars_window` 新增 `order_as_of_date` 过滤，避免 D+1 文件里混入 D+1 同时段 bar。
- `read_intraday_fills()` 新增，跨文件按 Fill 键去重；实测 93 个重复键会收敛为一条（保留较新 run）。
- 读侧仍只读；管道写入方式未改，D/D+1 分片继续存在，但读侧已透明处理。
- **真实数据复验（2026-12-11 17:35 HKT，`${DATA_DIR}=D:\db`）**：`IntradayStoreReader("20261210")` 现在列出 D/D+1 两个文件；`AAPL US Equity` 09:30–09:31 读到 **6 根 bar**（此前 D 文件单读为 0）；`read_intraday_fills()` 从 914+1,497=2,411 行收敛为 **2,318 个唯一 Fill 键**（去重 93 行，与 §5.2 一致）；`snapshot_t0` 合并后 **1,062 只**（240 亚洲 + 822 美/欧）。

### 12.4 表归属

已登记到 [`docs/spec/data-domain.md`](spec/data-domain.md)「盘中库读写归属与消费方」：明确 `intraday_raw_fills` / `blotter_snapshots` / `route_params_snapshot` / `intraday_fills` / `snapshot_t0` 当前在本仓无消费方或仅做存在性判断，避免后续重复接线；Route Speed 的 cap/窗口兜底使用执行侧 `route_strategy_params`，不依赖 `route_params_snapshot`。

### 12.5 测试

- `pytest tests/test_intraday_store_cross_file.py`：D/D+1 合并、交易日过滤、bar/fill/raw fill/snapshot/order snapshot 去重、`dataset_status` 跨文件、仅 D+1 文件可用。
- `pytest tests/test_intraday_store_reader.py`：既有降级/契约/新鲜度行为保持不变。

## 13. 路由时间解析修正与基线透明化（2026-12-11 复核）

### 13.1 发现：`EMSX_ROUTE_CREATE_TIME` 是当日秒数，不是 HHMMSS

以 `ZAB PW Equity`（order `5078653`，route `1`）为例：

| 字段 | 原始值 | 旧解析 | 实际 |
| --- | --- | --- | --- |
| `routeCreateTime` | `60617` | `06:06:17` | **60,617 秒 = 16:50:17（服务器本地 HKT）** |
| `routeLastUpdateTime` | `75584` | `07:55:84`（非法） | **75,584 秒 = 20:59:44**，与订单 `updatedAt=20:59:44` 完全一致 |
| 订单 `createdAt` | — | — | `2026-12-11T16:42:58`（route 创建 +7m19s） |

进一步核对当日 723 条路由：`44113` = 12:15:13（对应订单 `createdAt 12:07:37`）、`39017` = 10:50:17（订单 10:46:01）。**全部符合「当日秒数」**，旧 HHMMSS 解析系统性偏早约 7–11 小时。

修正后：

- `routeCreateTime` 按 **服务器本地当日秒数** 解析（4 位仍兼容 HHMM；≥86,400 的 5/6 位回退 HHMMSS）；
- `routeCreateDate` 按服务器本地日期；
- `strategyStartTime/EndTime` 仍按 **交易所本地** 时刻，先换算 epoch 再与 route 创建时刻比较；
- ZAB 修正后 `Elapsed` 由 471.7 min 降为 **264.6 min**（21:14 HKT），与 `16:50:17 → 21:14:53` 一致。

### 13.2 基线成交量：当前网关量正确，首次采样基线不是 route 起点

- **当前累计量正确**：2026-12-11 21:05 HKT 后端 `day_fill/day_participation_lb` = 330,532，网关 `/quote` = 330,532；21:04:19 直连 Bloomberg 探针 `VOLUME` = 330,532。三者一致。
- **首次采样基线 281,604 是 ~18:20 的累计量**（后端 18:12 重启后的首个样本），不是 16:50:17 的 route 起点量。因此 `Ivl Vol = 330,532 − 281,604 = 48,928` 覆盖的是 **18:20→21:05**，不是 route 的 **16:50→21:05**。
- 这不是网关错误，也不是公式错误，而是**进程重启导致基线只能在首次采样时建立**。PW 不在 `bars_10s_t0` 覆盖范围内（20261211 的 617 只中没有 PW），也没有历史 quote 快照，无法在不猜数的前提下还原 16:50 的市场累计量。
- 面板已用 `since_first_sample` 标注；本次新增 `baseline_at` / `baseline_volume` / `baseline_vwap` / `baseline_filled` 到 API，调用方可直接看到区间实际起点，避免把 18:20 的基线误读为 route 起点。

### 13.3 对 ZAB 数值的影响

- `Ivl Fill%` 20.46%、`Ivl Vol` 48,928、`Ivl VWAP` 31.7025 仍是 **18:20→21:05** 的区间值，内部计算精确；不是 route 全区间值。
- `Avg Px` 31.6551 是 route 全生命周期累计均价；`Dev bps` +15.0 是「全 route 均价 vs 后 2h45m 市场 VWAP」，窗口不对齐的问题仍然存在。
- `Vol Cap` / `Cap×` 仍为 null：券商未推送 `PartRate`，且该 route 无下单快照/盘中 `route_params_snapshot`。

### 13.4 测试

- `pytest tests/test_route_speed.py`：新增 `60617 = 16:50:17 HKT`、`75584` 秒数、6 位旧 HHMMSS 回退、跨时区策略时间等回归；全部通过。
- 真实数据：`parse_route_start_epoch` 对 ZAB 返回 `2026-12-11 16:50:17+08:00`，`Elapsed` 264.6 min。

### 13.5 后续处理（已实施）

1. **基线持久化**：运营库新增 `route_speed_baselines`，首次采样建立基线后批量 upsert（30s 节流）；后端重启后首个 route-speed 请求自动恢复，不再把基线重置为新的首次采样。运营库不可用时回退进程内基线并在重启后清零。
2. **Dev bps 告警降级**：`data_status.deviation` 新增 `ok | partial | missing`；只有 `ok`（区间起点=route 起点）才产出 `VWAP_DEVIATION`。`since_first_sample` 时保留 `Dev bps` 数值但置灰、不告警，避免「全 route 均价 vs 采样后 VWAP」的窗口错配误导。
3. **PW 的 bar 覆盖**：已联动上游落地（PR #77/#78/#79）——J3 universe 改为运营库全部活跃订单/路由 ticker（含 PW），`IntradayTickRequest` TRADE 聚合 10 秒 bar，GMT 转交易所本地。生产重启后池 **639**、PW **15** 只、J3 10 秒行 **2,442/493 ticker**、未响应 0；下游 `IntradayStoreReader` 已读到 `ACP PW Equity` 10 秒 bar。ZAB 在无成交窗口可能为空（无成交，不是覆盖缺失）。上游设计见 `docs/spec/019-j3-full-universe.md`，本仓 handoff 验收口径见 [`specs/241-realtime-bar-channel/plan.md`](../specs/241-realtime-bar-channel/plan.md) §16。
4. **J3 bar 量对账工具**：新增 `scripts/diagnose/reconcile_j3_bar_volume.py`，在同一短窗口内取网关 `VOLUME` 增量与 J3 final bar 量，输出 `ok / ok_no_trades / gateway_stale / bar_gt_gateway / bar_lt_gateway`；退出码 1 表示疑似字段停滞。ZAB 的 2026-12-11 案例（网关 `VOLUME` 停滞、J3 仍有成交）即由该口径发现。
5. **ZAB baseline 回填**：用 Bloomberg 历史 TRADE tick 取到 route 起点（16:50:17 HKT）前累计量 **83,560**、route 区间量 **347,149**，回填 `route_speed_baselines` 后 `Ivl Fill%` = 68,037 ÷ 343,824 ≈ **19.79%**（与用户核对值 19%+ 一致），`Ivl VWAP` 约 31.6748、`Dev bps` 约 **-5.6（有利）**，不再是之前的 44% / +13.8。
4. **历史 route 的 Vol Cap 回填**：仍不在本次范围；当前只覆盖实施后的新单/改单。

## 14. 2026-12-14 网关恢复后的 PW `Ivl Vol` 偏差与 J3 bar 基线回填（已实施）

### 14.1 现象与根因

- 2026-12-14 23:17 HKT 重启 `emsx-gateway` 后，PW 15 条活跃路由行情恢复，但 `Ivl Vol` 只有重启后 20 分钟的增量（PGE 约 29 万、ALE 约 34 万），而路由起点在华沙时间 12:16–13:09（HKT 19:16–20:09）。
- 根因：网关当日中断，进程无路由起点前样本，`baseline` 退化为 `since_first_sample`（23:20 HKT），所以 `Ivl Vol` / `Ivl Fill%` / `Ivl VWAP` 只覆盖局部窗口，不是完整路由区间；公式本身无错。
- 盘中库 `bars_10s_t0` 的 J3 final 10s bar 已覆盖 PW（最早 11:05 华沙时间，早于所有 PW 路由起点），可还原路由起点累计量/VWAP。

### 14.2 实现

- 新增 `backend/api/services/route_speed_bars.py`：只读 `IntradayStoreReader.read_bars_window` 取 `[route_start, now]` 的 final bar，要求 manifest `bars_10s_t0` 状态 `ok` 且 `as_of` 未过期（`ROUTE_SPEED_BAR_MAX_AGE_SECONDS`，默认 300s）、起点前已有本交易日 final bar（或起点即当日首根 bar）、单一 J3 source、`current.cum_volume ≥ Σbar.volume`；按 `Σvolume` 与 `Σvalue/Σvolume`（缺 value 用 close×volume；个别 bar 无 value 且无 close 时保留 volume、VWAP 留空）反推路由起点基线（`baseline_filled=0`），返回 `basis=since_route_start_bar`。
- `route_speed_service._interval_for` 仅在现有基线为 `since_first_sample`（或订阅覆盖不到起点）且行情非 `stale_volume` / `stale_vwap` 时尝试回填；订阅能正常建立 `since_route_start` 时路径不变。回填成功后基线进入既有持久化 `route_speed_baselines`，重启后可恢复。
- 配置/回滚：`ROUTE_SPEED_BAR_SOURCE`（`fallback` 默认 / `off` 关闭）与 `ROUTE_SPEED_BAR_MAX_AGE_SECONDS`；默认启用基线回填是相对 241 计划默认 `off` 的例外（2026-12-14 用户要求修正 PW `Ivl Vol`），仅做基线回填、不做全量 bar 源/compare；线上异常可设 `ROUTE_SPEED_BAR_SOURCE=off` 重启后端回滚。
- `data_status.baseline` 新增 `since_route_start_bar`；`deviation` 因此可取 `ok`（区间起点=路由起点），`VWAP_DEVIATION` 恢复按完整区间评估。回填失败仍保留 `since_first_sample` 的 partial 披露。
- 局限：跨交易所交易日、多 source、bar 覆盖不足、manifest 过期或累计量不自洽时不回填；只影响基线为 `since_first_sample` 的路由，不改变正常订阅路径与盘后口径；bar 数据源全量切换（241 P1–P3 compare/fallback）仍未实施。

### 14.3 实测（2026-12-14 23:50 HKT，PW 15 条）

| ticker | 旧 Ivl Vol（23:20 起） | 回填后 Ivl Vol（路由起点起） | 回填 Ivl VWAP | 回填 Ivl Fill% |
| --- | ---: | ---: | ---: | ---: |
| ZAB PW | 85,629 | 670,484 | 31.6290 | 12.64% |
| PGE PW | 434,105 | 1,802,037 | 15.9969 | 0.00% |
| KGH PW | 49,819 | 283,607 | 229.2919 | 0.00% |
| ALE PW | 509,293 | 2,331,916 | 70.1852 | 0.00% |
| DNP PW | 214,314 | 1,503,281 | 37.1028 | 2.35% |
| PKO PW | 338,409 | 1,143,837 | 107.3630 | 0.00% |

- 同一窗口内 `Σ J3 final bar.volume` 与订阅累计 `VOLUME` 差分逐票对账一致（差异仅来自采样/落盘时点与最后 10s bar）。
- 测试：`pytest tests/test_route_speed_bar_baseline.py`（回填、覆盖不足、多 source、累计量不自洽、跨日、manifest 过期、开盘首根 bar、缺 value 混合口径、服务升级基线、stale_vwap 跳过、不覆盖既有 `since_route_start`）与既有 `test_route_speed.py` 全部通过（91 passed）。

## 15. 2026-12-15 路由起点基线优先 / Speed 相对化 / Remaining 收市时间 / 全路由口径（已实施）

### 15.1 现场数据与 Plan 缺失调查（2026-12-15 19:42 HKT）

- 默认 `/api/execution/route-speed`（旧口径 VWAP）：82 条活跃路由，`planned_minutes` 非空 **0**，`speed` 有值 71；`include_all=true`：480 条活跃路由（其中 `filled > 0` 81 条），`schedule=missing` 480。
- `/api/routes`：733 条路由的 `strategyStartTime` / `strategyEndTime` 非空 **0 / 733**；`/api/orders`：1014 条订单非空 **0 / 1014**；盘中库 `route_params_snapshot` 原始路由 JSON 中窗口字段也是空串——实时来源本身无策略窗口。
- 下单快照兜底同时存在断点：`route_strategy_params` 表 0 行；前端 `toStrategyParams()` 输出的 `fields` 只有 `value/disabled`（无 `fieldName`），后端 `extract_strategy_params` 对无 `fieldName` 的字段直接跳过；`submission_service.submit_proposal_core()` 提交路径未调用 `persist_route_strategy`；提取器时间字段白名单未覆盖券商注册表中的 `ContStrtTime/ContEndTime`；券商策略元数据中 `Start Time/End Time` 默认值为空，需交易员填写。
- 基于该覆盖现状，用户决定面板移除 `Plan` / `Ahead pp`（连同重复的 `Speed×`）；上述下单快照断点本次不修，API 仍保留相关兼容字段。

### 15.2 本次改动

1. **`Ivl Vol` 起点对齐路由起点**：`route_speed_service._interval_for` 只要现有基线不是 `since_route_start_bar` 且能解析路由起始时间，就尝试用 `bars_10s_t0` final 10s bar 回填（包括已有 `since_route_start` 订阅锚点的情况，锚点样本可能早于路由起点）；回填成功即替换并进入既有持久化，bar 不可用时保留订阅样本基线。行指标新增 `market_close_at`（ISO UTC）。
2. **Speed 相对化**：面板 `Speed` 改名为 `Speed (%/min)`，口径 `Δfilled ÷ Qty ÷ observed_min × 100`（等价 `speed_shares_per_min ÷ amount × 100`）；移除 `Plan` / `Speed×` / `Ahead pp` 三列，后端 `planned_speed_shares_per_min` / `speed_ratio` / `ahead_pp` / `planned_minutes` 字段保留兼容。
3. **`Remaining` 改由收市时间决定**：`route_speed_calc.market_close_at()` 通过 `ExchangeSessionAdapter` 取交易所当日 `market_close`（半日市覆盖生效，交易所别名与 ticker 后缀兜底）；前端按 `market_close_at` 每秒倒计时，收盘后下限 0，交易所未知显示 `—`；不再依赖策略窗口。
4. **面板路由范围改为全部 `filled > 0`**：`compute_snapshot` 默认不再按算法族过滤，只返回活跃且 `filled > 0` 的路由；`family` 仍可显式过滤，`include_all=true` 包含 `filled=0` 的活跃路由。行情采样仍覆盖全部活跃路由的 ticker（含暂时未成交而被隐藏的），保证开始成交后可回查路由起点。

### 15.3 测试

- `pytest backend/api/tests/test_route_speed.py backend/api/tests/test_route_speed_bar_baseline.py`：93 passed（含默认全族 `filled>0`、`include_all` 含未成交、`since_route_start` 升级 `since_route_start_bar`、bar 不可用回退、常规/半日市 `market_close_at`、缺交易所返回 `null`）。
- `vitest`：`ExecutionView/module/lib/route-speed.test.ts` + `ExecutionView/module/views/RouteSpeedBoard.test.tsx` 10 passed（Speed%/min、收市倒计时、列顺序与移除三列）。
