export type TraderSortKey =
  | 'date'
  | 'completion'
  | 'arrival_bps'
  | 'opp_cost'
  | 'notional'
  | 'route_count';
type TraderSortDir = 'asc' | 'desc';
export type TraderCompletionBucket = 'lt50' | '50to80' | '80to100' | 'eq100' | 'gt100';
export type TraderQualityFilter =
  | 'all' | 'clean' | 'overfill' | 'cost_missing' | 'par_suspect' | 'single_fill';

/** 列表行质量徽章：level ∈ clean/info/warn/bad；flags 为徽章 id 列表 */
export interface TraderQuality {
  level: string;
  flags: string[];
}

/** 订单列表行（210 §3.4.1；null = 不可得，显示「—」，禁止按 0 解读） */
export interface TraderOrderRow {
  order_id: string;
  order_as_of_date: string;
  trader_name: string | null;
  equ_ticker: string | null;
  exchange: string | null;
  side: string | null;
  strategy_type: string | null;
  algo: string | null;
  broker: string | null;
  route_count: number;
  fill_count: number | null;
  route_shares: number | null;
  fill: number | null;
  completion: number | null;
  vwap: number | null;
  arrival_cost_bps: number | null;
  opportunity_cost: number | null;
  order_duration_sec: number | null;
  /** 当前页逐笔补列（PR-2；单笔成交为 null） */
  fill_span_sec: number | null;
  speed_shares_per_min: number | null;
  passive_ratio: number | null;
  mixed: boolean;
  quality: TraderQuality;
}

/** KPI 卡（210 §4.13）：value null = 不可得；n/denominator/scope 供副标题 */
interface TraderKpiCard {
  value: number | null;
  n?: number | null;
  denominator?: number | null;
  unknown_share?: number | null;
  critical?: number | null;
  warning?: number | null;
  scope?: string;
  note?: string | null;
}

/** 全局可信度横幅单条检查（210 §4.12；checked=false 显式「未检查」） */
export interface TraderProbeCheck {
  id: string;
  checked: boolean;
  triggered: number | null;
  affected_kpis: string[];
  note: string | null;
}

/** 异常命中项（订单级评估，210 §4.11） */
interface TraderAnomalyReason {
  key: string;
  label: string;
  severity: 'critical' | 'warning' | string;
  value: number;
  unit: string;
}

/** 按规则计数（只列命中 > 0 的规则） */
interface TraderAnomalyRuleCount {
  key: string;
  label: string;
  count: number;
  critical: number;
}

/** 异常订单 Top N（按严重度、命中项数排序） */
interface TraderAnomalyOrder {
  order_id: string;
  order_as_of_date: string;
  ticker: string | null;
  side: string | null;
  severity: 'critical' | 'warning' | string;
  reasons: TraderAnomalyReason[];
}

/** 订单级异常摘要（210 §4.11；orders_total 为规则命中 ∪ overfill ∪ cost_missing 的并集） */
export interface TraderAnomalySummary {
  orders_total: number;
  critical: number;
  warning: number;
  /** 命中阈值规则的订单数（与 quality_orders 可能重叠，并集见 orders_total） */
  rule_orders: number;
  quality_orders: number;
  by_rule: TraderAnomalyRuleCount[];
  top_orders: TraderAnomalyOrder[];
  scope: string;
  note: string;
}

/** GET /api/tca/trader/orders 响应 data（210 §3.4.1） */
export interface TraderListPayload {
  filters: { start_date: string; end_date: string; [key: string]: unknown };
  generated_at: string;
  total_orders: number;
  offset: number;
  limit: number;
  kpi: Record<string, TraderKpiCard>;
  probes: { checks: TraderProbeCheck[]; spec_version: string };
  /** 订单级异常摘要（PR-5；缺失时组件按无数据处理，不伪造 0） */
  anomaly_summary?: TraderAnomalySummary;
  orders: TraderOrderRow[];
}

/** GET /api/tca/trader/filter-options 响应 data（210 §3.4.5） */
export interface TraderFilterOptions {
  traders: string[];
  strategy_types: string[];
  symbols?: string[];
  brokers?: string[];
  algos?: string[];
  exchanges?: string[];
}

/** 前端筛选态（提交时序列化为查询参数；页面 0-based） */
export interface TraderFilterState {
  startDate: string;
  endDate: string;
  /** 市场（Exchange），如 US / LN / HK */
  exchanges: string[];
  traders: string[];
  tickers: string[];
  sides: string[];
  strategyTypes: string[];
  algos: string[];
  brokers: string[];
  completionBucket: TraderCompletionBucket | '';
  quality: TraderQualityFilter;
  sort: TraderSortKey;
  sortDir: TraderSortDir;
  page: number;
}

// ── 210 §3.4.2：订单详情契约（与 CostView/src/trader_service.py 的 _detail_payload 对齐）──

/** 详情卡头：列表行口径 + 限价 / 币种 */
interface TraderDetailOrder extends TraderOrderRow {
  limit_price: number | null;
  currency: string | null;
}

/** 路由子表（completion = fill / route_shares） */
interface TraderDetailRoute {
  route_id: string | null;
  broker: string | null;
  algo: string | null;
  route_shares: number | null;
  fill: number | null;
  completion: number | null;
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  // CCP-20261112：可空；null = 缺失，禁止按 0 展示
  adv_20d?: number | null;
  daily_volatility?: number | null;
}

/** 逐笔成交（processed_fills 为主表，raw_fills 按 (RouteId, FillId) 补 Liquidity） */
export interface TraderDetailFill {
  route_id: string | null;
  fill_id: string | null;
  ts_local: string | null;
  ts_sec: number | null;
  route_as_of_sec: number | null;
  price: number | null;
  shares: number | null;
  is_closing_auction: boolean;
  liquidity_raw: string | null;
  liquidity_class: string;
}

/** 时间线逐桶行（桶从首笔成交起按固定宽度切，空桶补 0） */
export interface TraderTimelineBucket {
  start: string | null;
  end: string | null;
  fill: number;
  fill_count: number;
  vwap: number | null;
  market_volume: number | null;
  participation: number | null;
  /** unavailable = 收盘竞价桶 / 无 bar（不画 0% 参与率） */
  participation_status: 'ok' | 'unavailable';
  cum_completion: number | null;
  speed_shares_per_min: number;
  accel: number | null;
}

/** 基准价（只画非空值） */
export interface TraderTimelineBenchmarks {
  p_decision: number | null;
  p_arrival: number | null;
  p_avg: number | null;
  p_close: number | null;
  limit_price: number | null;
}

/** 逐桶参与率与 tca_route_summary.par_rate 的对账（比值越界标「窗口/时区差异」） */
interface TraderParRateCheck {
  route_par_rate: number;
  window_participation: number;
  ratio: number;
  note: string | null;
}

export interface TraderTimeline {
  bucket_min: number;
  /** true = 桶数超 240 已自动加宽（需在 UI 披露） */
  auto_widened: boolean;
  buckets: TraderTimelineBucket[];
  benchmarks: TraderTimelineBenchmarks;
  par_rate_check: TraderParRateCheck | null;
}

/** 订单级 IS 成本分解（分母 D = RouteShares × p_decision；p_decision 缺失时 bps 全为 null） */
export interface TraderCostBreakdown {
  denominator: number | null;
  delay_bps: number | null;
  trading_bps: number | null;
  opportunity_bps: number | null;
  /** 货币成本原值（分母缺失时 UI 只能展示这三项，不做 bps 归一） */
  delay_cost: number | null;
  trading_cost: number | null;
  opportunity_cost: number | null;
  wagner_is_bps: number | null;
  /** 对账项：|residual| ≥ 0.5bps 时 residual_flag = '对账异常' */
  residual_bps: number | null;
  residual_flag: string | null;
  arrival_cost_bps: number | null;
  opportunity_dominant: boolean;
  opportunity_highlight: boolean;
  note: string | null;
}

/** 单次填充量分布（单笔成交不计算 CV / top3） */
export interface TraderFillStats {
  median: number | null;
  p90: number | null;
  cv: number | null;
  max_fill_ratio: number | null;
  top3_share: number | null;
  fills_per_min: number | null;
}

/** 主动 / 被动 / 竞价 / 未知拆分（四项股数和 = 总成交股数） */
export interface TraderLiquiditySplit {
  passive_share_strict: number | null;
  aggressive_share_strict: number | null;
  auction_share: number | null;
  unknown_share: number | null;
  passive_cost_bps: number | null;
  aggressive_cost_bps: number | null;
  recognized_share: number | null;
  total_shares: number;
  mapping: string;
}

/** 延迟三段（收盘 / 竞价单 scheduled = true） */
export interface TraderLatency {
  order_to_route_sec: number | null;
  route_to_first_fill_sec: number | null;
  order_to_first_fill_sec: number | null;
  first_continuous_fill_sec: number | null;
  scheduled: boolean;
  latency_anomaly: boolean;
}

/** 详情质量徽章条目（与列表 quality.flags 的字符串数组不同：此处带 severity 与说明） */
export interface TraderQualityEntry {
  id: string;
  severity: 'info' | 'warn' | 'bad' | string;
  detail: string | null;
}

interface TraderDetailQuality {
  level: string;
  flags: TraderQualityEntry[];
}

// ── 210 §4.7：同类 peer 分位（GET /orders/{id}/peer）────────────────────────

/** peer 分组口径：exact = 同标的+方向+算法；wide = 同市场+方向+算法；insufficient = 样本不足 */
type TraderPeerKind = 'exact' | 'wide' | 'insufficient';

interface TraderPeerGroup {
  definition: string;
  kind: TraderPeerKind;
  window_days: number;
  ticker: string | null;
  exchange: string | null;
  side: string | null;
  algo: string | null;
  order_as_of_date: string;
  note: string;
  /** 分母口径：peer 样本不含本单自身 */
  excludes_self: boolean;
}

/** 单维分位：available=false 表示该维度不可算（note 说明原因） */
export interface TraderPeerMetric {
  key: string;
  label: string;
  direction: 'higher_better' | 'lower_better' | string;
  value: number | null;
  median: number | null;
  percentile: number | null;
  /** 分位点（规则引擎与四分位标注用；不可得时为 null） */
  p25?: number | null;
  p75?: number | null;
  p90?: number | null;
  n: number;
  available: boolean;
  note: string | null;
}

/** 改进提示（§4.8）：任一字段缺失后端即不产出该条 */
export interface TraderHint {
  rule_id: string;
  title: string;
  evidence: Record<string, number | null>;
  peer_n: number;
  confidence: 'high' | 'medium' | 'low' | 'self' | string;
  action: string;
}

/** 散点用 peer 点（selected = 本单，用于高亮） */
export interface TraderPeerPoint {
  order_id: string;
  arrival_cost_bps: number | null;
  opportunity_cost_bps: number | null;
  completion: number | null;
  is_self: boolean;
}

export interface TraderPeerStats {
  group: TraderPeerGroup;
  n: number;
  metrics: TraderPeerMetric[];
  /** 改进提示（H1/H4/H7 已评估；H2/H5/H6 未落地，原因见 degraded） */
  hints: TraderHint[];
  latency: { p90_sec: number | null; n: number };
  points: TraderPeerPoint[];
  points_truncated: number;
  sample_insufficient: boolean;
  deviation_count: number;
  degraded: string[];
  generated_at: string;
}

/** GET /api/tca/trader/orders/{order_id} 响应 data（210 §3.4.2；daily 属 P2，当前恒为 null） */
export interface TraderOrderDetail {
  order: TraderDetailOrder;
  routes: TraderDetailRoute[];
  fills: TraderDetailFill[];
  timeline: TraderTimeline;
  cost: TraderCostBreakdown;
  fill_stats: TraderFillStats;
  liquidity: TraderLiquiditySplit;
  latency: TraderLatency;
  daily: null;
  quality: TraderDetailQuality;
}

// ── 230：执行简报（GET /api/tca/brief；与 CostView/src/execution_brief.py 对齐）──

/** 执行简报期间预设：相对区间 + 自定义显式区间 */
