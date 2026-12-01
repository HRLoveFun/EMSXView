import type { TcaFilterPayload } from './common';

export type ScorecardCohort =
  | 'broker'
  | 'strategy'
  | 'broker_strategy'
  | 'asset_class'
  /** 后端 SCORECARD_COHORTS 含该维度；因 TcaRouteSummary 暂无 intent 字段，
   *  当前实际恒为 UNKNOWN|family，Scorecard 选择器暂不暴露，Evaluation 仍会返回。 */
  | 'intent_family'
  | 'time_of_day'
  | 'liquidity_adv20'
  | 'volatility';

export interface ScorecardRequestPayload {
  cohort: ScorecardCohort;
  filters: TcaFilterPayload;
  min_sample_size?: number;
  max_orders?: number;
}

export interface ScorecardCohortMetrics {
  cohort_key: string;
  cohort_label: string;
  sample_size: number;
  order_count: number;
  avg_tracking_error_bps: number | null;
  median_tracking_error_bps: number | null;
  p95_tracking_error_bps: number | null;
  stddev_tracking_error_bps: number | null;
  avg_fill_pct: number | null;
  avg_volume_pct_interval: number | null;
  avg_volume_pct_adv20: number | null;
  avg_daily_volatility: number | null;
  /** 真实日内波动率列不可得，显式 null；代理量见 avg_abs_pnl_vwap_continuous_bps */
  avg_intraday_volatility: number | null;
  /** cohort 内 |pnl_vwap_continuous| 均值（bps，代理量，不是波动率） */
  avg_abs_pnl_vwap_continuous_bps?: number | null;
  avg_price_movement_pct: number | null;
  /** 每指标样本覆盖：{metric: {n_used, n_total, pct}} */
  metric_coverage?: Record<string, { n_used: number; n_total: number; pct: number | null }>;
  data_quality_ratio: number;
  sample_size_warning: boolean;
  anomaly_flags: string[];
}

/** 026 阶段二：环境变量可得率（仅环境 cohort 由后端返回） */
interface ScorecardEnvCoverage {
  total_routes: number;
  /** 每维度可用路由数（键为 time_of_day / liquidity_adv20 / volatility） */
  usable: Record<string, number>;
  /** 每维度可得率（%；键同上） */
  pct: Record<string, number | null>;
}

export interface ScorecardReport {
  filters: {
    cohort: ScorecardCohort;
    order_ids: string[] | null;
    algo: string | null;
    start_date: string | null;
    end_date: string | null;
    broker: string | null;
    symbol: string | null;
    min_sample_size: number;
    max_orders: number;
    /** 026 阶段二：环境变量可得率（仅环境 cohort 返回；不可得是可见事实，非静默降级） */
    env_coverage?: ScorecardEnvCoverage;
  };
  cohort: ScorecardCohort;
  min_sample_size: number;
  total_orders_considered: number;
  total_orders_capped: boolean;
  cohorts: ScorecardCohortMetrics[];
  generated_at: string;
  data_source_warning: string | null;
}

export interface ScorecardFormState {
  cohort: ScorecardCohort;
  minSampleSize: number;
  maxOrders: number;
}

// ── 027：综合评估报告契约（POST /api/tca/evaluation/report）──────────────────

/** 请求：**只有时间范围与作用域**（维度 / 基准 / 方法均不由调用方选择） */
