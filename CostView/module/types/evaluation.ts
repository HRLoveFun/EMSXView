import type { Granularity, TcaFilterPayload } from './common';
import type { ScorecardCohort } from './scorecard';

/** 基准 —— **全部并列呈现，不由用户选择**（决策基准 + 市场时间基准 + 收盘 + IS） */
type EvaluationBenchmark = 'arrival' | 'vwap' | 'close' | 'is';

type EvaluationConfidence = 'low' | 'medium' | 'high';

export interface EvaluationReportRequest {
  filters: TcaFilterPayload;
  granularity?: Granularity;
}

/** 分组取值的水平描述（多基准并列时每个基准一份） */
interface EvaluationValueStats {
  n: number;
  mean: number | null;
  median: number | null;
  p95: number | null;
  cvar: number | null;
  stddev: number | null;
}

/** 分层内比较结果（控制维度共同层内、按层样本量加权合并） */
interface EvaluationStratified {
  /** 层加权合并的均值差（该组 − 其余） */
  difference: number | null;
  /** false 表示层数不足、已退化为整体比较（结论仍给出，原因见 reason） */
  stratified: boolean;
  reason: string;
  strata_used: number;
  strata_skipped: number;
  /** 纳入层的样本量占比（低于阈值置信度降档） */
  coverage: number;
  /** 层效应极差（结论是否依赖某一层） */
  heterogeneity: number;
  confidence: EvaluationConfidence;
  n_left: number;
  n_right: number;
}

interface EvaluationTest {
  method: string;
  statistic: number;
  p_value: number;
  /** 多重比较校正后的 p 值（与未校正值**同时**呈现，不掩盖校正代价） */
  p_value_adjusted?: number;
  n_left: number;
  n_right: number;
  difference: number | null;
  alpha: number;
  note: string;
}

export interface EvaluationGroupRow {
  label: string;
  sample_size: number;
  undersized: boolean;
  benchmarks: Record<string, EvaluationValueStats>;
  vs_others: EvaluationStratified;
  ci: [number | null, number | null];
  tests: Record<string, EvaluationTest>;
}

export interface EvaluationDimensionBlock {
  dimension: ScorecardCohort;
  primary_benchmark: string;
  primary_metric: string;
  group_count: number;
  groups_reported: number;
  truncated: boolean;
  rows: EvaluationGroupRow[];
  stratification: {
    dimensions: string[];
    group_sizes: Record<string, number>;
    /** 各控制维度的最差两两总变差距离（**描述性提示**，不阻断结论） */
    imbalance: Record<string, number>;
    cross_strata: { count: number; largest: number };
    alerts: string[];
  };
  highlights: {
    best?: { label: string; difference: number };
    worst?: { label: string; difference: number };
    minimum_detectable_effect?: number;
    alerts: string[];
  };
}

interface EvaluationTrendPoint extends EvaluationValueStats {
  period: string;
}

interface EvaluationPairingCoverage {
  total_orders: number;
  candidate_orders: number;
  candidate_pct: number | null;
  groups: number;
  grouped_routes: number;
  relative_cost_routes: number;
  brokers: number;
}

interface EvaluationPairTest {
  broker_a: string;
  broker_b: string;
  pairs: number;
  median_diff_bps: number;
  wilcoxon?: { n?: number; statistic?: number | null; p_value?: number | null; note?: string };
  sign?: { n?: number; positive?: number; negative?: number; p_value?: number | null };
}

interface EvaluationFixedEffects {
  available?: boolean;
  reference_broker?: string;
  share_coefficient_bps_per_share?: number | null;
  effects?: Array<{ broker: string; coefficient_bps: number | null; std_error: number | null }>;
}

export interface EvaluationPairingSection {
  rule?: Record<string, unknown>;
  coverage?: EvaluationPairingCoverage;
  excluded?: Record<string, number>;
  relative_cost?: Record<string, number | null>;
  broker_pair_tests?: EvaluationPairTest[];
  fixed_effects?: EvaluationFixedEffects | null;
  sample_rows?: unknown[];
}

interface EvaluationRankingUnit {
  broker: string;
  n: number;
  days?: number;
  mean?: number | null;
  se?: number | null;
  ci_low?: number | null;
  ci_high?: number | null;
  low_sample?: boolean;
  cluster_robust?: boolean;
  posterior_mean?: number | null;
  posterior_sd?: number | null;
  posterior_ci_low?: number | null;
  posterior_ci_high?: number | null;
  p_top_k?: number | null;
}

export interface EvaluationRankingSection {
  available?: boolean;
  method?: string;
  metric?: string;
  top_k?: number;
  simulations?: number;
  alpha?: number;
  seed?: number;
  coverage?: { routes?: number; excluded_non_formal?: number; brokers?: number; days?: number };
  pooled?: { mean?: number | null; tau2?: number | null; k?: number };
  units?: EvaluationRankingUnit[];
  indistinguishable?: string[];
}

interface EvaluationScoreComponent {
  name: string;
  value: number | null;
  unit: string;
  sample_size: number;
  available: boolean;
  note?: string;
}

export interface EvaluationBrokerScoreSnapshot {
  broker: string;
  as_of: string;
  window_start: string;
  window_end: string;
  spec_version: string;
  components: EvaluationScoreComponent[];
  weights?: Record<string, number>;
  composite?: number | null;
  cusum?: Record<string, unknown>;
  misaligned_samples?: number;
  low_sample?: boolean;
}

export interface EvaluationBrokerScoresSection {
  available?: boolean;
  as_of?: string;
  window_start?: string;
  window_end?: string;
  benchmark?: string;
  schema_version?: string;
  spec_version?: string;
  coverage?: { routes?: number; brokers?: number; misaligned_samples?: number };
  components?: string[];
  snapshots?: EvaluationBrokerScoreSnapshot[];
}

export interface EvaluationReport {
  /** 门控位：false 表示未启用（sections 为空**不代表**无数据） */
  enabled: boolean;
  period: { start_date: string; end_date: string; granularity: string };
  benchmarks: EvaluationBenchmark[];
  primary_benchmark: EvaluationBenchmark;
  dimensions_covered: ScorecardCohort[];
  sections: {
    credibility: Record<string, unknown>;
    dimensions: EvaluationDimensionBlock[];
    trend: {
      granularity: string;
      periods: number;
      series: EvaluationTrendPoint[];
      stability: Record<string, unknown>;
    };
    risk: Record<string, EvaluationValueStats & { tail_share: number | null }>;
    market: {
      primary_benchmark: string;
      rows: Array<{ exchange: string; sample_size: number } & EvaluationValueStats>;
    };
    /** DL-20/213：订单内配对 D1（覆盖率必须随结论披露） */
    pairing?: EvaluationPairingSection;
    /** DL-23/216：聚类稳健 + 收缩排名 v2（读 posterior_ci_*，不是 ci_*） */
    ranking?: EvaluationRankingSection;
    /** DL-24/217：券商分项得分快照（不合成综合评分） */
    broker_scores?: EvaluationBrokerScoresSection;
  } | null;
  governance?: Record<string, unknown>;
  filters?: Record<string, unknown>;
  total_routes_considered?: number;
  total_routes_capped?: boolean;
  data_source_warning?: string | null;
}

// ── Monitoring / Report contracts（对应 /api/tca/monitoring/* 响应）──────────
