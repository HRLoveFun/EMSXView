import type { TcaFilterPayload, TcaTimeSeriesPoint } from './common';

export interface TcaRouteSummary {
  // 源值（17）
  order_id: string;
  route_id: string;
  order_as_of_date: string;
  exchange: string | null;
  account: string | null;
  equ_ticker: string | null;
  currency: string | null;
  side: string | null;
  amount: number | null;
  route_shares: number | null;
  type: string | null;
  limit_price: number | null;
  stop_price: number | null;
  broker: string | null;
  strategy_type: string | null;
  algo: string | null;
  trader_name: string | null;
  // 计算指标（18）：fill_count 为该路由下 FillId 的去重计数
  fill_count: number | null;
  fill: number | null;
  fill_continuous: number | null;
  fill_close: number | null;
  par_rate: number | null;
  par_rate_continuous: number | null;
  par_rate_close: number | null;
  p_avg: number | null;
  p_avg_continuous: number | null;
  pnl_vwap: number | null;
  pnl_vwap_continuous: number | null;
  rpm: number | null;
  rpm_continuous: number | null;
  pwp_5: number | string | null;
  pwp_10: number | string | null;
  pwp_15: number | string | null;
  pwp_20: number | string | null;
  pwp_25: number | string | null;
  // 003-tca-core-benchmarks: Phase 0 核心基准（可选，S7 未跑或 BDIB 缺失时为 null）
  p_arrival?: number | null;
  p_close?: number | null;
  arrival_cost_bps?: number | null;
  close_cost_bps?: number | null;
  opportunity_cost?: number | null;
  // 003-tca-core-benchmarks: Phase 1 Wagner IS / 风险 / 冲击（可选）
  p_decision?: number | null;
  delay_cost?: number | null;
  trading_cost?: number | null;
  wagner_is?: number | null;
  wagner_is_bps?: number | null;
  cost_stddev?: number | null;
  cost_p95?: number | null;
  cost_cvar?: number | null;
  order_duration_sec?: number | null;
  exec_rate_shares_per_min?: number | null;
  temp_impact_5min_bps?: number | null;
  temp_impact_10min_bps?: number | null;
  temp_impact_30min_bps?: number | null;
  perm_impact_bps?: number | null;
  recovery_truncated?: number | null;
  // CCP-20261112-sqlite.tca_route_summary：路由级流动性 / 波动率（可空）
  // null 表示缺失（行情未就绪 / 旧 schema 无列），展示为「—」，禁止按 0 处理
  adv_20d?: number | null;
  daily_volatility?: number | null;
  // 007-costview-report-filters: USD 成交金额换算（fx_rate 缺失则 USD 不换算）
  fx_rate?: number | null;
  // 时序数据
  time_series: TcaTimeSeriesPoint[];
}

// 003-tca-core-benchmarks: Order 级 TCA 汇总（route 聚合）
export interface TcaOrderAggregate {
  order_id: string;
  order_as_of_date: string;
  equ_ticker: string | null;
  exchange: string | null;
  side: string | null;
  broker: string | null;
  algo: string | null;
  trader_name: string | null;
  route_count: number;
  fill_count: number | null;
  delay_cost: number | null;
  trading_cost: number | null;
  opportunity_cost: number | null;
  wagner_is: number | null;
  p_arrival: number | null;
  p_decision: number | null;
  p_close: number | null;
  arrival_cost_bps: number | null;
  close_cost_bps: number | null;
  wagner_is_bps: number | null;
  temp_impact_5min_bps: number | null;
  temp_impact_10min_bps: number | null;
  temp_impact_30min_bps: number | null;
  perm_impact_bps: number | null;
  fill: number | null;
  route_shares: number | null;
  /** 订单级完成率百分比（0-100）：Σfill / ΣRouteShares × 100 */
  fill_pct?: number | null;
  /** 订单级参与率（0-1）：组内最大路由 par_rate；多路由不可求和 */
  par_rate: number | null;
  cost_stddev: number | null;
  cost_p95: number | null;
  cost_cvar: number | null;
  order_duration_sec: number | null;
  exec_rate_shares_per_min: number | null;
  recovery_truncated: number | null;
}

export interface TcaReport {
  filters: TcaFilterPayload & { aggregation: string; limit: number; offset: number };
  total_orders: number;
  offset: number;
  limit: number;
  generated_at: string;
  orders: TcaRouteSummary[];
}

// ── Scorecard contracts ────────────────────────────────────────────────────
