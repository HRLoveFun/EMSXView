export type CostViewModuleTab = 'analysis' | 'scorecard' | 'evaluation' | 'report' | 'monitoring' | 'trader' | 'brief' | 'configure';

export type ExportFormat = 'csv' | 'excel' | 'pdf';
export type ExportScope = 'current-page' | 'all-filtered' | 'selected-order';
/** above-strict：严格大于（边界值不算越界，供数据质量探针使用） */
type ThresholdMode = 'absolute-above' | 'above' | 'above-strict' | 'below';
export type AlertSeverity = 'none' | 'normal' | 'warning' | 'critical';

export type CostViewMetricKey =
  | 'pnl_vwap_bps'
  | 'fill_pct'
  | 'volume_pct_adv20'
  | 'volume_pct_interval'
  | 'intraday_volatility'
  | 'price_movement_pct'
  | 'overfill_pct';

export interface ThresholdRule {
  key: CostViewMetricKey;
  label: string;
  mode: ThresholdMode;
  /** Warning 档：越过即进入异常清单（入清单覆盖范围与单档时期一致） */
  warning: number;
  /** Critical 档：仅用于分级标注；below 模式下更严格（数值更小） */
  critical: number;
  enabled: boolean;
  decimals: number;
  unit: 'bps' | 'percent';
  description: string;
}

export interface ExportDefaults {
  format: ExportFormat;
  scope: ExportScope;
  pdfIncludeCharts: boolean;
}

export interface CostViewConfig {
  rules: Record<CostViewMetricKey, ThresholdRule>;
  exportDefaults: ExportDefaults;
  /** Report 页签默认包含的交易所清单；空数组表示包含全部市场 */
  reportExchanges: string[];
  /** 异常路由填充笔数下限（仅对 algo<>close 生效，默认 10） */
  minFillCount: number;
  /** 异常路由成交金额(USD)下限（对全部路由生效，默认 10000） */
  minNotionalUsd: number;
  updatedAt: string;
  /** 阈值规则 schema 版本（storage.RULE_SCHEMA_VERSION）：版本变更触发一次性存量迁移 */
  ruleSchemaVersion?: number;
}

export interface CostViewFilterFormState {
  orderIds: string;
  algo: string;
  startDate: string;
  endDate: string;
  broker: string;
  symbol: string;
  warningOnly: boolean;
  limit: number;
}

export interface CostViewViewState {
  activeTab: CostViewModuleTab;
}

export interface CostViewExportState {
  lastExportAt: string | null;
  lastExportFormat: ExportFormat | null;
  lastExportScope: ExportScope | null;
}

export interface TcaFilterPayload {
  order_ids?: string[];
  algo?: string;
  start_date?: string;
  end_date?: string;
  broker?: string;
  symbol?: string;
}

export interface TcaAnalyzeRequest {
  filters: TcaFilterPayload;
  aggregation?: 'per_order' | 'aggregated';
  limit?: number;
  offset?: number;
}

export interface TcaTimeSeriesPoint {
  ts: string;
  close: number | null;
  fill_px: number | null;
  fill_volume: number | null;
  volume: number | null;
  cum_volume_pct: number | null;
  cum_fill_vwap: number | null;
  cum_vwap: number | null;
  cum_tracking_error: number | null;
}


export type LastPreset = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** 026: 聚合粒度（与后端 report_measure.GRANULARITIES 同契约；day 为默认，与既有按日口径一致） */
export type Granularity = 'day' | 'week' | 'month';
