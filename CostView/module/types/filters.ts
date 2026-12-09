import type { Granularity, LastPreset } from './common';

/** 期间预设：Brief 额外支持 today / prev；custom 表示显式起止日期。 */
export type FilterPeriodPreset = LastPreset | 'today' | 'prev' | 'custom';

/** Trader 列表排序键（方向并入同一控件，不再单独成字段）。 */
export type FilterSortKey =
  | 'date'
  | 'completion'
  | 'arrival_bps'
  | 'opp_cost'
  | 'notional'
  | 'route_count';

/**
 * 模块级统一筛选态（整个 CostView 共用一块面板）。
 *
 * 只保留**跨子模块通用**的筛选字段：单子模块专属的筛选/视图配置已从共用面板
 * 移除（能力矩阵新增字段时必须同步在面板渲染控件，见 UnifiedFilterPanel）。
 *
 * 维度字段一律用数组承载，跨子模块语义统一（后端 TCA 侧已改为多值 IN）。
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
  // ── 口径 ──
  granularity: Granularity;
  /** Trader 列表排序（含方向，如 `date:desc`） */
  sort: string;
}

export type FilterFieldKey = keyof CostViewUnifiedFilters;

/** 面板下拉选项集合（维度选项统一取自 /api/tca/trader/filter-options）。 */
export interface FilterOptionSet {
  exchanges: string[];
  traders: string[];
  tickers: string[];
  strategyTypes: string[];
  algos: string[];
  brokers: string[];
}
