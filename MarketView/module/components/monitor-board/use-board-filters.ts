import { useMemo, useState } from 'react';

import type { MonitorBoardPayload } from '../../types';
import {
  FILTER_COLUMNS,
  effectiveSelection,
  marketOf,
  rowValues,
  uniqueValues,
  type FilterKey,
  type FilterState,
} from './filters';

/** 监控台的市场标签（跨高亮模块共享）与表格五列筛选状态。 */
export function useBoardFilters(
  rows: MonitorBoardPayload['rows'],
  highlights: MonitorBoardPayload['highlights'] | undefined,
) {
  // 市场标签所有模块共享（多选）；null = 默认全选所有市场
  const [selectedMarkets, setSelectedMarkets] = useState<ReadonlySet<string> | null>(null);
  const [filters, setFilters] = useState<FilterState>({});
  const [openFilter, setOpenFilter] = useState<FilterKey | null>(null);

  // 市场标签：跨三个模块取并集，计数为去重后的信号股票数
  const marketBuckets = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const all = [
      ...(highlights?.liquidity ?? []),
      ...(highlights?.volatility ?? []),
      ...(highlights?.risk_notes ?? []),
    ];
    for (const item of all) {
      const market = marketOf(item.equ_ticker);
      const set = map.get(market) ?? new Set<string>();
      set.add(item.equ_ticker);
      map.set(market, set);
    }
    return Array.from(map.entries())
      .map(([market, tickers]) => ({ market, count: tickers.size }))
      .sort((a, b) => a.market.localeCompare(b.market));
  }, [highlights]);

  const allMarkets = useMemo(
    () => new Set(marketBuckets.map((bucket) => bucket.market)),
    [marketBuckets],
  );
  // null 表示「默认全选」，用户一旦操作即转为显式集合
  const effectiveSelectedMarkets = selectedMarkets ?? allMarkets;

  const toggleMarket = (market: string): void => {
    setSelectedMarkets((current) => {
      const next = new Set(current ?? allMarkets);
      if (next.has(market)) {
        next.delete(market);
      } else {
        next.add(market);
      }
      return next;
    });
  };
  const selectAllMarkets = (): void => setSelectedMarkets(null);
  const invertMarkets = (): void =>
    setSelectedMarkets((current) => {
      const base = current ?? allMarkets;
      return new Set([...allMarkets].filter((market) => !base.has(market)));
    });

  // 列筛选：选项来自当前行集合；选择为空表示不筛选
  const filterOptions = useMemo(() => {
    const result = {} as Record<FilterKey, string[]>;
    for (const column of FILTER_COLUMNS) {
      result[column] = uniqueValues(rows, column);
    }
    return result;
  }, [rows]);

  const visibleRows = useMemo(
    () =>
      rows.filter((row) =>
        FILTER_COLUMNS.every((column) => {
          const selection = filters[column];
          if (!selection) return true;
          return rowValues(row, column).some((value) => selection.includes(value));
        }),
      ),
    [rows, filters],
  );

  const toggleFilterValue = (column: FilterKey, value: string): void => {
    const options = filterOptions[column];
    setFilters((current) => {
      const selection = effectiveSelection(current, column, options);
      const next = selection.includes(value)
        ? selection.filter((item) => item !== value)
        : [...selection, value];
      return { ...current, [column]: next.length === options.length ? undefined : next };
    });
  };
  const selectAllValues = (column: FilterKey): void =>
    setFilters((current) => ({ ...current, [column]: undefined }));
  const invertValues = (column: FilterKey): void => {
    const options = filterOptions[column];
    setFilters((current) => {
      const selection = effectiveSelection(current, column, options);
      const next = options.filter((value) => !selection.includes(value));
      return { ...current, [column]: next.length === options.length ? undefined : next };
    });
  };

  const activeFilter = openFilter ? filters[openFilter] : undefined;
  const activeSelection = openFilter
    ? (activeFilter ?? filterOptions[openFilter])
    : [];

  return {
    marketBuckets,
    allMarkets,
    effectiveSelectedMarkets,
    toggleMarket,
    selectAllMarkets,
    invertMarkets,
    filters,
    filterOptions,
    visibleRows,
    toggleFilterValue,
    selectAllValues,
    invertValues,
    openFilter,
    setOpenFilter,
    activeSelection,
  };
}
