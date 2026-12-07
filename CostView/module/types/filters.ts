import type { Granularity, LastPreset } from './common';
import type { ScorecardCohort } from './scorecard';
import type { TraderCompletionBucket, TraderQualityFilter, TraderSortKey } from './trader';

/** 期间预设：Brief 额外支持 today / prev；custom 表示显式起止日期。 */
export type FilterPeriodPreset = LastPreset | 'today' | 'prev' | 'custom';

/**
 * 模块级统一筛选态（整个 CostView 共用一块面板）。
 *
 * 维度字段一律用数组承载：多值子模块（Brief / Trader / Report）整组下发，
 * 单值子模块（Analysis / Scorecard / Evaluation，后端 `algo = ?` 语义）
 * 由适配器取首项，并在面板上显式披露「仅首项生效」——不做静默丢弃。
 */
export interface CostViewUnifiedFilters {
  // ── 时间范围 ──
  preset: FilterPeriodPreset;
  /** YYYY-MM-DD（仅 preset === 'custom' 时可编辑） */
  startDate: string;
  endDate: string;
  // ── 维度筛选 ──
  exchanges: string[];
  traders: string[];
  tickers: string[];
  sides: string[];
  strategyTypes: string[];
  algos: string[];
  brokers: string[];
  /** 订单号（逗号/换行分隔文本） */
  orderIds: string;
  // ── 口径与规模 ──
  granularity: Granularity;
  /** Analysis 每页条数 */
  limit: number;
  /** Brief 重点订单条数 */
  topN: number;
  /** Analysis 客户端「仅看异常」 */
  warningOnly: boolean;
  /** Monitoring 指标勾选 */
  metrics: string[];
  // ── 子模块专属 ──
  completionBucket: TraderCompletionBucket | '';
  quality: TraderQualityFilter;
  sort: TraderSortKey;
  sortDir: 'asc' | 'desc';
  cohort: ScorecardCohort;
  minSampleSize: number;
  maxOrders: number;
}

export type FilterFieldKey = keyof CostViewUnifiedFilters;

/** 面板下拉选项集合（维度选项来自 /api/tca/trader/filter-options 与报告选项端点）。 */
export interface FilterOptionSet {
  exchanges: string[];
  traders: string[];
  tickers: string[];
  strategyTypes: string[];
  algos: string[];
  brokers: string[];
}
