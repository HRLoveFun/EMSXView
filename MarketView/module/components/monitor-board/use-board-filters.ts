import { useMemo, useState } from 'react';

import type { MonitorBoardPayload } from '../../types';
import {
  FILTER_COLUMNS,
  compareRows,
  effectiveSelection,
  isNotable,
  marketOf,
  rowValues,
  uniqueValues,
  type FilterKey,
  type FilterState,
} from './filters';

/** 大池默认只显示「有信号」的行；小池（≤20）保持全量，避免空视图。 */
export const AUTO_ALERT_POOL_SIZE = 20;
/** 默认最多渲染 100 行；搜索/筛选后可手动展开全部。 */
export const DEFAULT_ROW_LIMIT = 100;

export type DisplayMode = 'auto' | 'alerts' | 'all';

/** 监控台的市场标签（跨高亮模块共享）与表格筛选/显示状态。 */
export function useBoardFilters(
  rows: MonitorBoardPayload['rows'],
  highlights: MonitorBoardPayload['highlights'] | undefined,
  names?: Map<string, string>,
) {
  // 市场标签所有模块共享（多选）；null = 默认全选所有市场
  const [selectedMarkets, setSelectedMarkets] = useState<ReadonlySet<string> | null>(null);
  const [filters, setFilters] = useState<FilterState>({});
  const [openFilter, setOpenFilter] = useState<FilterKey | null>(null);
  const [displayMode, setDisplayMode] = useState<DisplayMode>('auto');
  const [search, setSearch] = useState('');
  const [rowLimit, setRowLimit] = useState(DEFAULT_ROW_LIMIT);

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

  const alertRows = useMemo(() => rows.filter(isNotable), [rows]);
  const effectiveMode: Exclude<DisplayMode, 'auto'> =
    displayMode === 'auto'
      ? rows.length > AUTO_ALERT_POOL_SIZE
        ? 'alerts'
        : 'all'
      : displayMode;

  const matchedRows = useMemo(() => {
    const base = effectiveMode === 'alerts' ? alertRows : rows;
    const needle = search.trim().toLowerCase();
    return base
      .filter((row) =>
        FILTER_COLUMNS.every((column) => {
          const selection = filters[column];
          if (!selection) return true;
          return rowValues(row, column).some((value) => selection.includes(value));
        }),
      )
      .filter((row) => {
        if (!needle) return true;
        const name = names?.get(row.equ_ticker) ?? '';
        return (
          row.equ_ticker.toLowerCase().includes(needle) ||
          name.toLowerCase().includes(needle)
        );
      })
      .sort(compareRows);
  }, [alertRows, effectiveMode, filters, names, rows, search]);

  const visibleRows = useMemo(
    () => matchedRows.slice(0, rowLimit),
    [matchedRows, rowLimit],
  );
  const isCapped = matchedRows.length > visibleRows.length;

  const toggleFilterValue = (column: FilterKey, value: string): void => {
    const options = filterOptions[column];
    setFilters((current) => {
      const selection = effectiveSelection(current, column, options);
      const next = selection.includes(value)
        ? selection.filter((item) => item !== value)
        : [...selection, value];
      return { ...current, [column]: next.length === options.length ? undefined : next };
    });
    setRowLimit(DEFAULT_ROW_LIMIT);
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
    // Display controls
    displayMode,
    setDisplayMode: (mode: DisplayMode) => {
      setDisplayMode(mode);
      setRowLimit(DEFAULT_ROW_LIMIT);
    },
    effectiveMode,
    totalCount: rows.length,
    alertCount: alertRows.length,
    matchedCount: matchedRows.length,
    search,
    setSearch,
    rowLimit,
    setRowLimit,
    isCapped,
  };
}
