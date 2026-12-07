import { TRADER_PAGE_SIZE } from './trader-filters';
import type {
  CostViewUnifiedFilters,
  FilterOptionSet,
  FilterPeriodPreset,
  ScorecardRequestPayload,
  TcaFilterPayload,
} from '../types';
import type { ExecutionBriefQuery, TraderListQuery } from '../services/api';
import type { MonitoringQuery } from '../services/api/client';

/** 统一筛选态默认值：与各子模块既有默认口径一致（Brief/Report/Monitoring 默认最近数据日）。 */
export const DEFAULT_UNIFIED_FILTERS: CostViewUnifiedFilters = {
  preset: 'day',
  startDate: '',
  endDate: '',
  exchanges: [],
  traders: [],
  tickers: [],
  sides: [],
  strategyTypes: [],
  algos: [],
  brokers: [],
  orderIds: '',
  granularity: 'day',
  limit: 50,
  topN: 10,
  warningOnly: false,
  metrics: [],
  completionBucket: '',
  quality: 'all',
  sort: 'date',
  sortDir: 'desc',
  cohort: 'broker_strategy',
  minSampleSize: 10,
  maxOrders: 2000,
};

export const EMPTY_FILTER_OPTIONS: FilterOptionSet = {
  exchanges: [],
  traders: [],
  tickers: [],
  strategyTypes: [],
  algos: [],
  brokers: [],
};

/** 订单号文本 → 数组（逗号/换行分隔，去空）。 */
export function parseOrderIds(value: string): string[] {
  return value
    .split(/[\n,]+/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function nonEmpty(values: readonly string[]): string[] | undefined {
  return values.length ? [...values] : undefined;
}

function toCompactDate(value: string): string | undefined {
  return value ? value.replace(/-/g, '') : undefined;
}

/**
 * 统一筛选态 → TCA 契约（Analysis / Scorecard / Evaluation 共用）。
 *
 * 维度一律多值下发：后端 TcaFilters 已统一为 IN 语义，
 * 与 Report / Trader / Brief 侧同一字段口径一致。
 */
export function toTcaPayload(filters: CostViewUnifiedFilters): TcaFilterPayload {
  const payload: TcaFilterPayload = {};
  const orderIds = parseOrderIds(filters.orderIds);
  if (orderIds.length) payload.order_ids = orderIds;
  const algo = nonEmpty(filters.algos);
  if (algo) payload.algo = algo;
  const startDate = toCompactDate(filters.startDate);
  if (startDate) payload.start_date = startDate;
  const endDate = toCompactDate(filters.endDate);
  if (endDate) payload.end_date = endDate;
  const broker = nonEmpty(filters.brokers);
  if (broker) payload.broker = broker;
  const symbol = nonEmpty(filters.tickers);
  if (symbol) payload.symbol = symbol;
  return payload;
}

/** 统一筛选态 → Trader 列表查询（page 为 0-based 页码）。 */
export function toTraderQuery(
  filters: CostViewUnifiedFilters,
  page = 0,
): TraderListQuery {
  return {
    startDate: toCompactDate(filters.startDate),
    endDate: toCompactDate(filters.endDate),
    trader: nonEmpty(filters.traders),
    ticker: nonEmpty(filters.tickers),
    exchange: nonEmpty(filters.exchanges),
    side: nonEmpty(filters.sides),
    strategyType: nonEmpty(filters.strategyTypes),
    algo: nonEmpty(filters.algos),
    broker: nonEmpty(filters.brokers),
    completionBucket: filters.completionBucket || undefined,
    quality: filters.quality,
    sort: filters.sort,
    sortDir: filters.sortDir,
    limit: TRADER_PAGE_SIZE,
    offset: page * TRADER_PAGE_SIZE,
  };
}

/** 统一筛选态 → Brief 查询（预设走 last，自定义走显式区间）。 */
export function toBriefQuery(
  filters: CostViewUnifiedFilters,
): Pick<
  ExecutionBriefQuery,
  | 'preset' | 'startDate' | 'endDate' | 'topN'
  | 'trader' | 'ticker' | 'exchange' | 'side' | 'strategyType' | 'algo' | 'broker'
> {
  const isCustom = filters.preset === 'custom';
  return {
    preset: filters.preset as ExecutionBriefQuery['preset'],
    startDate: isCustom ? filters.startDate || undefined : undefined,
    endDate: isCustom ? filters.endDate || undefined : undefined,
    topN: filters.topN,
    trader: filters.traders,
    ticker: filters.tickers,
    exchange: filters.exchanges,
    side: filters.sides,
    strategyType: filters.strategyTypes,
    algo: filters.algos,
    broker: filters.brokers,
  };
}

/** Report / Monitoring 侧合法预设（today / prev / custom 不被后端接受）。 */
const REPORT_PRESETS: readonly FilterPeriodPreset[] = ['day', 'week', 'month', 'quarter', 'year'];

function resolveReportPreset(preset: FilterPeriodPreset): string {
  return REPORT_PRESETS.includes(preset) ? preset : 'day';
}

/** 统一筛选态 → Report 聚合查询（多值维度 + 粒度）。 */
export function toReportQuery(filters: CostViewUnifiedFilters): {
  last?: string;
  startDate?: string;
  endDate?: string;
  broker?: string[];
  algo?: string[];
  symbol?: string[];
  exchange?: string[];
  granularity: CostViewUnifiedFilters['granularity'];
} {
  const isCustom = filters.preset === 'custom';
  const startDate = toCompactDate(filters.startDate);
  const endDate = toCompactDate(filters.endDate);
  const hasRange = isCustom && Boolean(startDate && endDate);
  return {
    ...(hasRange
      ? { startDate, endDate }
      : { last: resolveReportPreset(filters.preset) }),
    broker: nonEmpty(filters.brokers),
    algo: nonEmpty(filters.algos),
    symbol: nonEmpty(filters.tickers),
    exchange: nonEmpty(filters.exchanges),
    granularity: filters.granularity,
  };
}

/** 统一筛选态 → Monitoring 查询（仅预设；非法预设回退 day，避免 422）。 */
export function toMonitoringQuery(filters: CostViewUnifiedFilters): MonitoringQuery {
  return { last: resolveReportPreset(filters.preset) };
}

/** 统一筛选态 → Scorecard 请求（专属参数 + 统一维度）。 */
export function toScorecardPayload(
  filters: CostViewUnifiedFilters,
): ScorecardRequestPayload {
  return {
    cohort: filters.cohort,
    filters: toTcaPayload(filters),
    min_sample_size: filters.minSampleSize,
    max_orders: filters.maxOrders,
  };
}
