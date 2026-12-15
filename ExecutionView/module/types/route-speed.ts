/**
 * 232：路由级实时执行速度快照（只读；全部活跃且 filled>0 路由，不限算法族）。
 *
 * 字段与后端 `route_speed_calc.build_route_speed_row` 的 snake_case 输出一一对应；
 * 不可得字段为 null，原因在 `data_status` 中显式标注（不插值、不猜数）。
 */

export type RouteSpeedSeverity = 'critical' | 'warning' | 'info' | 'healthy';

export interface RouteSpeedFlag {
  code: string;
  severity: Exclude<RouteSpeedSeverity, 'healthy'>;
  evidence: string;
}

export interface RouteSpeedDataStatus {
  /**
   * since_route_start = 起始前已有行情样本（锚点样本）；since_route_start_bar = 由 J3 10s
   * bar 回填到路由起点（优先口径）；since_first_sample = 首次观测起算；none = 无基线
   */
  baseline: 'since_route_start' | 'since_route_start_bar' | 'since_first_sample' | 'none';
  quote: 'ok' | 'no_quote' | 'stale';
  vwap: 'ok' | 'missing' | 'stale';
  volume: 'ok' | 'missing' | 'stale';
  cap:
    | 'route_part_rate1'
    | 'route_part_rate2'
    | 'persisted_part_rate1'
    | 'persisted_part_rate2'
    | 'missing';
  schedule: 'ok' | 'missing';
  window: 'ok' | 'warming_up' | 'no_baseline';
  /** ok = Avg Px 与 Ivl VWAP 同窗口（含 since_route_start_bar）；partial = since_first_sample，仅展示不告警 */
  deviation: 'ok' | 'partial' | 'missing';
}

export interface RouteSpeedRow {
  route_key: string;
  sequence: number | null;
  route_id: number | null;
  ticker: string;
  side: string;
  broker: string;
  algo_family: string;
  strategy_type: string;
  status: string;
  currency: string;
  exchange: string;
  amount: number;
  filled: number;
  day_fill: number;
  avg_price: number | null;
  last_shares: number;
  fill_pct: number | null;
  last_fill_ratio: number | null;
  interval_participation: number | null;
  day_participation_lb: number | null;
  speed_shares_per_min: number | null;
  planned_speed_shares_per_min: number | null;
  speed_ratio: number | null;
  ahead_pp: number | null;
  route_elapsed_min: number | null;
  observed_min: number | null;
  baseline_at: string | null;
  baseline_volume: number | null;
  baseline_vwap: number | null;
  baseline_filled: number | null;
  interval_volume: number | null;
  interval_vwap: number | null;
  /** 名义偏离：(Avg Px − Ivl VWAP) × sign × Filled；sign: BUY=-1、SELL=+1（正=有利、负=不利） */
  vwap_dev: number | null;
  vwap_dev_bps: number | null;
  vol_cap: number | null;
  cap_ratio: number | null;
  /** 交易所当日收市时刻（ISO UTC，含半日市覆盖）；Remaining 由它倒计时 */
  market_close_at: string | null;
  planned_minutes: number | null;
  data_status: RouteSpeedDataStatus;
  flags: RouteSpeedFlag[];
  severity: RouteSpeedSeverity;
}

export interface RouteSpeedThresholds {
  version: string;
  participation_warn_ratio: number;
  participation_critical_ratio: number;
  speed_warn_ratio: number;
  speed_critical_ratio: number;
  ahead_warn_pp: number;
  ahead_critical_pp: number;
  vwap_dev_warn_bps: number;
  vwap_dev_critical_bps: number;
  min_elapsed_minutes: number;
  cap_missing_review_ratio: number;
}

export interface RouteSpeedSummary {
  routes: number;
  evaluated: number;
  flagged: number;
  critical: number;
  warning: number;
  unavailable: number;
}

export interface RouteSpeedSnapshot {
  as_of: string;
  family: string;
  include_all: boolean;
  thresholds: RouteSpeedThresholds;
  summary: RouteSpeedSummary;
  routes: RouteSpeedRow[];
}
