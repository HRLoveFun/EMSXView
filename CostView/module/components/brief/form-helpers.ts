import type { ExecutionBriefQuery } from '../../services/api/brief';

export type OrderMetric = 'by_arrival' | 'by_unfilled' | 'by_opportunity';

export interface BriefFilterForm {
  traders: string[];
  tickers: string[];
  exchanges: string[];
  sides: string[];
  strategyTypes: string[];
  algos: string[];
  brokers: string[];
}

export const EMPTY_FILTERS: BriefFilterForm = {
  traders: [], tickers: [], exchanges: [], sides: [],
  strategyTypes: [], algos: [], brokers: [],
};

/** 维度筛选在「已选」摘要条中的展示名与取值格式化。 */
const SIDE_LABELS: Record<string, string> = { BUY: '买入', SELL: '卖出' };

export const DIMENSION_CHIPS: Array<{
  key: keyof BriefFilterForm;
  label: string;
  format?: (value: string) => string;
}> = [
  { key: 'traders', label: '交易员' },
  { key: 'tickers', label: '标的' },
  { key: 'exchanges', label: '市场' },
  { key: 'sides', label: '方向', format: (value) => SIDE_LABELS[value] ?? value },
  { key: 'strategyTypes', label: '策略类型' },
  { key: 'algos', label: 'Algo' },
  { key: 'brokers', label: 'Broker' },
];

/** 摘要条最多展示 2 个名称，其余折叠为 +N，避免长列表撑高筛选区。 */
export function summarizeValues(values: string[]): string {
  const names = values.slice(0, 2).join(', ');
  return values.length > 2 ? `${names} +${values.length - 2}` : names;
}

/** 两个筛选值集合是否等价（顺序无关）。 */
export function sameValues(left?: readonly string[], right?: readonly string[]): boolean {
  const a = [...(left ?? [])].sort();
  const b = [...(right ?? [])].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** 表单复数键 → 请求单数键：筛选序列化只保留这一份实现。 */
export function filtersToQuery(filters: BriefFilterForm): Pick<
  ExecutionBriefQuery,
  'trader' | 'ticker' | 'exchange' | 'side' | 'strategyType' | 'algo' | 'broker'
> {
  return {
    trader: filters.traders,
    ticker: filters.tickers,
    exchange: filters.exchanges,
    side: filters.sides,
    strategyType: filters.strategyTypes,
    algo: filters.algos,
    broker: filters.brokers,
  };
}
