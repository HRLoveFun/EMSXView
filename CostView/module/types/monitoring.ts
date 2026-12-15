import type { Granularity, LastPreset } from './common';
import type { EvaluationReport } from './evaluation';

export type BdibHealthStatus = 'ok' | 'partial' | 'missing' | 'unrecoverable';

export interface BdibHealthDateEntry {
  date: string;
  fill_tickers: number;
  bdib_tickers: number;
  coverage_pct: number;
  missing_ticker_count: number;
  missing_tickers: string[];
  /** 缺口影响面：受影响 route 数 / 缺口成交金额（优先 USD，缺汇率时为本币） */
  missing_route_count?: number;
  missing_notional?: number;
  sqlite_rows: number;
  parquet_rows: number;
  status: BdibHealthStatus;
  retention_days_left: number;
}

interface BdibHealthSummary {
  total_dates: number;
  ok_dates: number;
  partial_dates: number;
  missing_dates: number;
  unrecoverable_dates: number;
  recoverable_gap_dates: number;
  total_missing_tickers: number;
  total_missing_routes?: number;
  total_missing_notional?: number;
  latest_gap_date: string | null;
}

export interface BdibHealthReport {
  start_date: string;
  end_date: string;
  /** ok = 已扫描；skipped = 超时/异常降级（与「无缺口」显式区分） */
  status?: 'ok' | 'skipped';
  reason?: 'timeout' | 'error';
  retention_days: number;
  dates: BdibHealthDateEntry[];
  summary: BdibHealthSummary;
  data_source_warning?: string;
}

export interface MetricCoverageRow {
  date: string;
  exchange: string | null;
  total_routes: number;
  coverage: Record<string, number | null>;
  /** SLA 口径覆盖率（剔除结构内必然 NULL），与后端 sla_coverage 对齐 */
  sla_coverage?: Record<string, number | null>;
  null_counts: Record<string, number>;
  /** 每项指标为 NULL 的结构性原因（与后端 null_reasons 对齐） */
  null_reasons?: Record<string, string>;
}

export interface MetricCoverageReport {
  start_date: string;
  end_date: string;
  metrics: string[];
  bdib_dependent_metrics: string[];
  /** 期望内 NULL 指标集合（SLA 豁免） */
  expected_null_metrics?: string[];
  /** 全区间整体覆盖率（原始 / SLA） */
  overall?: { coverage: number | null; sla_coverage: number | null };
  group_by_exchange: boolean;
  /** 026: 聚合粒度（缺省视为 day） */
  granularity?: Granularity;
  /** 统计范围（与报告主体同一作用域） */
  scope?: TcaReportScope;
  rows: MetricCoverageRow[];
  data_source_warning?: string;
}

interface TcaReportKpi {
  route_count: number;
  total_route_shares: number;
  weighted_pnl_vwap: number | null;
  avg_par_rate: number | null;
  avg_rpm: number | null;
  // 007: 总成交金额（本币 / USD 换算 / fx_rate 覆盖率）
  notional: number | null;
  notional_usd: number | null;
  /** USD 换算成功率（含 USD 路由与 fill_bdib 回填汇率） */
  fx_coverage: number | null;
  /** 无法换算 USD 而被排除的成交金额（本币口径） */
  notional_usd_excluded?: number | null;
}

interface TcaDailySeriesPoint {
  date: string;
  route_count: number;
  weighted_pnl_vwap: number | null;
  avg_par_rate: number | null;
  /** 按方向拆分的加权走势（B/BUY=买，S/SELL=卖；旧 payload 无此字段） */
  weighted_pnl_vwap_buy?: number | null;
  weighted_pnl_vwap_sell?: number | null;
  avg_par_rate_buy?: number | null;
  avg_par_rate_sell?: number | null;
}

export interface TcaRankingRow {
  name: string;
  route_count: number;
  /** 纳入加权统计的路由数（pnl_vwap 非 NULL 且有成交额权重） */
  n_used?: number;
  weighted_pnl_vwap: number | null;
  avg_par_rate: number | null;
  /** 买卖方向拆分加权 pnl_vwap（旧 payload 无此字段） */
  weighted_pnl_vwap_buy?: number | null;
  weighted_pnl_vwap_sell?: number | null;
}

interface TcaHistogramBucket {
  lower: number;
  upper: number;
  count: number;
  /** 按方向拆分的桶内路由数（旧 payload 无此字段） */
  buy_count?: number;
  sell_count?: number;
  other_count?: number;
}

/** pnl_vwap 分布（附样本量披露：分布仅覆盖 pnl_vwap 非 NULL 的路由） */
interface TcaPnlHistogram {
  buckets: TcaHistogramBucket[];
  n_used: number;
  n_total: number;
}

interface TcaPwpPoint {
  rate: number;
  avg_pwp: number | null;
  /** 按方向拆分的加权 PWP（旧 payload 无此字段） */
  avg_pwp_buy?: number | null;
  avg_pwp_sell?: number | null;
}

/** 报告层方向桶聚合块（side_summary.* / KPI 对照卡共用） */
export interface TcaReportSideBlock {
  route_count: number;
  order_count: number;
  notional: number;
  notional_usd: number | null;
  weighted_pnl_vwap: number | null;
  avg_par_rate: number | null;
  avg_rpm: number | null;
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  avg_fill: number | null;
  anomaly_count: number;
}

/** 买卖方向拆分汇总（买 / 卖 / 其他 / 合计） */
export interface TcaReportSideSummary {
  buy: TcaReportSideBlock;
  sell: TcaReportSideBlock;
  other: TcaReportSideBlock;
  total: TcaReportSideBlock;
}

interface TcaReportSummaryFilters {
  start_date: string;
  end_date: string;
  broker: string | null;
  algo: string | null;
  symbol: string | null;
  exchange: string | null;
  metrics: string[];
  /** 报告作用域（全报告小节统一口径；未给 exchange 时为 BDIB 白名单口径） */
  scope?: TcaReportScope;
  /** 报告期语义：数据截至日 / 预设，供报告头自证（014） */
  as_of_date?: string | null;
  preset?: string | null;
  /** 026: 聚合粒度（走势与分市场金额趋势的横轴语义；缺省视为 day） */
  granularity?: Granularity;
}

/** 报告统计范围：默认 BDIB 白名单内全量；用户指定 exchange 时为用户口径 */
export interface TcaReportScope {
  mode: 'bdib_whitelist' | 'user_exchange_filter';
  exchanges: string[];
  /** 用户口径下被选中、但不在白名单内的市场（报告头告警依据） */
  out_of_scope: string[];
  /** 后端生成的作用域文案（如「BDIB 白名单内 26 个市场」） */
  label: string;
}

/** 单个加权指标的样本量与权重覆盖率（条数覆盖 ≠ 权重覆盖） */
export interface TcaWeightCoverageEntry {
  n_used: number;
  n_total: number;
  /** 样本（条数）覆盖率，已是百分数 0-100 */
  sample_pct: number | null;
  used_weight: number;
  total_weight: number;
  /** 权重（成交额）覆盖率，已是百分数 0-100 */
  weight_pct: number | null;
  /** 样本或权重覆盖低于阈值 → 该均值为子样本口径，结论仅供参考 */
  insufficient: boolean;
}

/** 加权 KPI 的覆盖披露（report.weight_coverage） */
interface TcaWeightCoverage {
  metrics: Record<string, TcaWeightCoverageEntry>;
  /** 覆盖不足判定阈值（百分数） */
  threshold_pct: number;
  n_total: number;
  total_weight: number;
}

/** 可选市场清单（市场概览表使用） */
interface TcaReportMarket {
  exchange: string;
  route_count: number;
  notional: number | null;
  notional_usd: number | null;
}

/** 额外 KPI（006 增补）：决策基准 / 实现短缺 / 风险 / 完成率 / 零成交 */
export interface TcaReportExtraKpis {
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  cost_stddev: number | null;
  cost_cvar: number | null;
  cost_p95: number | null;
  /** 组合级完成率 Σfill / ΣRouteShares（对大额未成交敏感） */
  avg_fill: number | null;
  /** 未成交金额缺口（USD 口径；价格走回退链 p_avg→p_arrival→p_decision→p_close） */
  unfilled_notional_usd?: number | null;
  /** 因价格回退链全空而无法计入缺口的路由数（缺口低估规模可见） */
  unfilled_notional_unpriced_routes?: number | null;
  /** 零成交路由数（fill 为 0/NULL 且有委托股数） */
  zero_fill_routes?: number;
  /** 零成交路由的委托金额（USD；完全未执行的机会成本规模） */
  zero_fill_notional_usd?: number | null;
}

/** 市场冲击分解（B2-2）：暂时冲击 5/10/30min + 永久冲击 + 收盘价成本 */
export interface TcaImpactSideBreakdown {
  temp_impact_5min_bps: number | null;
  temp_impact_10min_bps: number | null;
  temp_impact_30min_bps: number | null;
  perm_impact_bps: number | null;
  close_cost_bps: number | null;
}

export interface TcaImpactBreakdown {
  temp_impact_5min_bps: number | null;
  temp_impact_10min_bps: number | null;
  temp_impact_30min_bps: number | null;
  perm_impact_bps: number | null;
  close_cost_bps: number | null;
  /** 按买卖方向拆分的冲击加权均值（旧 payload 无此字段） */
  sides?: { buy: TcaImpactSideBreakdown; sell: TcaImpactSideBreakdown } | null;
  /** 因恢复窗口越界使用次日收盘价的路由数与占比 */
  recovery_truncated_count?: number | null;
  recovery_truncated_share?: number | null;
}

/** 异常路由命中规则 */
interface TcaAnomalyHit {
  key: string;
  label: string;
  value: number;
  unit: 'bps' | 'percent';
  /** 命中档位：warning 入清单 / critical 需分级处置 */
  severity: 'warning' | 'critical';
}

/** 异常路由明细行（S6） */
export interface TcaAnomalyRow {
  date: string;
  order_id: string;
  route_id: string;
  ticker: string;
  exchange: string | null;
  side: string | null;
  notional_local: number | null;
  currency: string | null;
  notional_usd: number | null;
  broker: string | null;
  algo: string | null;
  completion_rate: number | null;
  par_rate: number | null;
  order_par_rate: number | null;
  fill_count: number | null;
  route_shares: number | null;
  fill: number | null;
  pnl_vwap: number | null;
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  opportunity_cost: number | null;
  unfilled: number | null;
  cost_cvar: number | null;
  order_duration_sec: number | null;
  recovery_truncated: number | null;
  hits: TcaAnomalyHit[];
  /** 路由级最严重档（critical 优先） */
  severity: 'warning' | 'critical';
  /** 数据质量标记：成交超过委托（fill > RouteShares） */
  overfill: boolean;
  /** 订单参与率分组统计（F2）：组内路由数 / 组内最大路由参与率 */
  order_par_routes?: number | null;
  order_par_max?: number | null;
  /** 参与率疑似失真：单路由自身 >100%，或多路由组内最大路由参与率 >100% */
  par_suspect: boolean;
}

/** 异常路由明细（S6） */
export interface TcaAnomaly {
  count: number;
  rows: TcaAnomalyRow[];
  /** 因超出渲染上限被截断的条数（count 为全量命中数） */
  rows_truncated?: number;
  /** 全量明细 CSV 相对路径（HTML 报告导出时提供） */
  export_ref?: string | null;
}

/** 008: 按市场成交金额（美元）排名条目 */
export interface TcaMarketNotionalRankRow {
  exchange: string;
  name: string;
  route_count: number;
  /** 订单数：按 (OrderId, 日期) 去重，与交易员/异常订单口径一致 */
  order_count: number;
  notional: number | null;
  notional_usd: number | null;
  /** 按买卖方向拆分成交金额（本币 / USD；旧 payload 无此字段） */
  buy_notional?: number | null;
  sell_notional?: number | null;
  buy_notional_usd?: number | null;
  sell_notional_usd?: number | null;
  other_notional_usd?: number | null;
}

/** 008: 按市场成交金额（美元）每日趋势点 */
interface TcaMarketNotionalTrendPoint {
  date: string;
  exchange: string;
  name: string;
  notional_usd: number | null;
  /** 按方向拆分的期间成交金额（旧 payload 无此字段） */
  buy_notional_usd?: number | null;
  sell_notional_usd?: number | null;
  other_notional_usd?: number | null;
}

/** 多选筛选选项（007：distinct 值列表，供多选下拉使用） */
interface TcaReportFilterOptions {
  brokers: string[];
  algos: string[];
  symbols: string[];
  /** 市场（Exchange）选项：与时间范围解耦，且已按 BDIB 白名单裁剪（与报告统计范围一致） */
  exchanges?: string[];
}

export interface TcaReportSummary {
  /** 027：报告内嵌的评估章节（与独立评估视图消费**同一份 payload**） */
  evaluation?: EvaluationReport | null;
  filters: TcaReportSummaryFilters;
  markets: TcaReportMarket[];
  filter_options: TcaReportFilterOptions;
  market_notional_ranking: TcaMarketNotionalRankRow[];
  market_notional_trend: TcaMarketNotionalTrendPoint[];
  kpi: TcaReportKpi | null;
  side_summary?: TcaReportSideSummary | null;
  extra_kpis: TcaReportExtraKpis | null;
  impact_breakdown: TcaImpactBreakdown | null;
  /** 加权 KPI 的样本量与权重覆盖率（避免把覆盖子集均值读作全量水位） */
  weight_coverage?: TcaWeightCoverage | null;
  anomaly: TcaAnomaly | null;
  daily_series: TcaDailySeriesPoint[];
  rankings: { by_broker: TcaRankingRow[]; by_algo: TcaRankingRow[] };
  pnl_vwap_histogram: TcaPnlHistogram;
  pwp_curve: TcaPwpPoint[];
  metric_coverage: MetricCoverageReport | null;
  data_source_warning?: string;
}

/** 监控页持久化状态（时间范围预设 + 指标勾选 + 聚合粒度） */
export interface MonitoringViewState {
  lastPreset: LastPreset;
  selectedMetrics: string[];
  /** 026: 覆盖率聚合粒度（缺省视为 day；历史 localStorage 无该字段时由加载层回退） */
  granularity: Granularity;
}

// ── 210：交易员复盘台（PR-1/2/3；与 CostView/src/trader_models.py 一一对应）──
