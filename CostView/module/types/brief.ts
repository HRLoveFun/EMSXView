import type { LastPreset } from './common';
import type { TraderAnomalySummary } from './trader';

/** 前端可选时间范围：单日预设（今天/上一交易日）与相对区间、自定义区间。 */
export type BriefPeriodPreset = LastPreset | 'today' | 'prev' | 'custom';

/** 后端解析后可能返回的预设（custom 单日会归一为 trade_date）。 */
export type BriefResolvedPreset = BriefPeriodPreset | 'trade_date';

export type BriefDataStatus = 'ok' | 'no_data' | 'no_trades' | 'not_ready';

interface ExecutionBriefPeriod {
  start_date: string;
  end_date: string;
  preset: BriefResolvedPreset;
  label: string;
  as_of_date: string | null;
  /** 相对时间范围的计算基准日（非「数据截至日」） */
  reference_date?: string | null;
  /** 时间范围内实际最新成交日；时间范围无数据时为 null */
  data_as_of?: string | null;
}

/** 请求时间范围与实际解析结果的差异说明（前端只展示，不参与计算）。 */
export interface BriefResolution {
  requested: {
    last: string | null;
    start_date: string | null;
    end_date: string | null;
    trade_date: string | null;
    source: 'formal' | 'auto' | 'intraday';
    markets: string[];
  };
  resolved: {
    preset: BriefResolvedPreset;
    label: string;
    start_date: string;
    end_date: string;
    trade_date: string | null;
  };
  source: 'formal' | 'intraday';
  /** formal_requested / formal_has_target_date / formal_missing_intraday / ... */
  reason: string;
  market_today: string;
  non_trading_day: boolean;
}

/** 一组订单的汇总块（概览 / 买卖 / 分组共用；null = 不可得，显示「—」） */
export interface ExecutionBriefBlock {
  orders: number;
  route_count: number;
  order_shares: number | null;
  fill_shares: number | null;
  /** 该组唯一币种；多币种 / 未知时 null（本币金额不可直接加总） */
  currency: string | null;
  order_notional_usd: number | null;
  fill_notional_usd: number | null;
  unfilled_notional_usd: number | null;
  /** 本币金额：仅组内币种一致时下发，否则 null */
  order_notional_local: number | null;
  fill_notional_local: number | null;
  unfilled_notional_local: number | null;
  completion: number | null;
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  pnl_vwap: number | null;
  opportunity_cost_usd: number | null;
  opportunity_cost_local: number | null;
  delay_cost_usd: number | null;
  trading_cost_usd: number | null;
}

interface ExecutionBriefCoverage {
  orders: number;
  symbols: number;
  traders: number;
  exchanges: string[];
  route_count: number;
  /** 本期出现的币种（去重升序）；多币种时本币合计为 null */
  currencies: string[];
  fill_notional_usd: number | null;
  order_notional_usd: number | null;
  fill_notional_local: number | null;
  order_notional_local: number | null;
  fx_missing_orders: number;
  order_notional_unpriced_orders: number;
  unpriced_routes: number;
}

interface ExecutionBriefOverview extends ExecutionBriefBlock {
  zero_fill_orders: number;
}

export interface ExecutionBriefSides {
  buy: ExecutionBriefBlock;
  sell: ExecutionBriefBlock;
  other: ExecutionBriefBlock;
  mixed_orders: number;
}

export interface ExecutionBriefCompletionBucket {
  key: 'complete' | 'overfill' | 'partial' | 'zero';
  label: string;
  orders: number;
  route_count: number;
  order_shares: number | null;
  fill_shares: number | null;
  currency: string | null;
  order_notional_usd: number | null;
  order_notional_local: number | null;
  completion: number | null;
  /** 订单占比（按去重订单数） */
  share_of_orders: number | null;
  /** Route 占比（按 route 数） */
  share_of_routes: number | null;
  share_of_notional: number | null;
}

/** 维度分布行（策略 / 算法 / 券商 / 交易员共用） */
export interface ExecutionBriefDimensionRow {
  key: string;
  label: string;
  orders: number;
  route_count: number;
  currency: string | null;
  order_notional_usd: number | null;
  fill_notional_usd: number | null;
  order_notional_local: number | null;
  fill_notional_local: number | null;
  completion: number | null;
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  opportunity_cost_usd: number | null;
  opportunity_cost_local: number | null;
  share_of_orders: number | null;
  share_of_routes: number | null;
}

export interface ExecutionBriefOrderRow {
  order_id: string;
  order_as_of_date: string;
  ticker: string | null;
  exchange: string | null;
  side: string | null;
  strategy_type: string | null;
  algo: string | null;
  broker: string | null;
  trader_name: string | null;
  route_count: number | null;
  order_shares: number | null;
  fill_shares: number | null;
  completion: number | null;
  vwap: number | null;
  arrival_cost_bps: number | null;
  wagner_is_bps: number | null;
  pnl_vwap: number | null;
  currency: string | null;
  order_notional_usd: number | null;
  fill_notional_usd: number | null;
  order_notional_local: number | null;
  fill_notional_local: number | null;
  unfilled_shares: number | null;
  unfilled_notional_usd: number | null;
  unfilled_notional_local: number | null;
  opportunity_cost_usd: number | null;
  opportunity_cost_local: number | null;
}

export interface ExecutionBriefTopOrders {
  by_arrival: ExecutionBriefOrderRow[];
  by_unfilled: ExecutionBriefOrderRow[];
  by_opportunity: ExecutionBriefOrderRow[];
}

/** 右栏 Route 级对照统计（与左侧订单级面板一一对应）。 */
export interface ExecutionBriefRouteStats {
  available: boolean;
  reason?: string;
  overview?: ExecutionBriefBlock;
  sides?: ExecutionBriefSides;
  completion_buckets?: ExecutionBriefCompletionBucket[];
  algo_mix?: ExecutionBriefDimensionRow[];
  broker_mix?: ExecutionBriefDimensionRow[];
  top_traders?: ExecutionBriefDimensionRow[];
}

export interface ExecutionBriefDataAvailability {
  key: string;
  label: string;
  status: 'available' | 'partial' | 'unavailable';
  reason: string;
}

export interface ExecutionBriefPayload {
  spec_version: string;
  generated_at: string;
  /** 盘中临时简报标记；缺省即正式口径 */
  provisional?: boolean;
  source?: 'formal' | 'intraday';
  /** 盘中库 manifest 水位（临时口径的采集时间） */
  as_of?: string | null;
  period: ExecutionBriefPeriod;
  filters: Record<string, string[]>;
  coverage: ExecutionBriefCoverage;
  overview: ExecutionBriefOverview;
  sides: ExecutionBriefSides;
  completion_buckets: ExecutionBriefCompletionBucket[];
  /** 右栏 Route 级对照；盘中临时口径 unavailable */
  route_stats?: ExecutionBriefRouteStats;
  algo_mix: ExecutionBriefDimensionRow[];
  broker_mix: ExecutionBriefDimensionRow[];
  top_traders: ExecutionBriefDimensionRow[];
  top_orders: ExecutionBriefTopOrders;
  anomaly: TraderAnomalySummary;
  data_availability: ExecutionBriefDataAvailability[];
  notes: string[];
  /** 表/视图缺失等数据源提示（缺省 = 无） */
  data_source_warning?: string;
  /** 数据就绪状态：ok / no_data（时间范围无数据）/ no_trades（盘中确无订单）/ not_ready */
  data_status?: BriefDataStatus;
  /** 正式库可用区间，空结果时用于提示「最近可用日」 */
  available_range?: { start: string; end: string } | null;
  /** 临时口径快照滞后分钟数（无清单或解析失败时为 null） */
  stale_minutes?: number | null;
  /** 请求时间范围 → 实际时间范围 / 来源 / 原因 */
  resolution?: BriefResolution;
}
