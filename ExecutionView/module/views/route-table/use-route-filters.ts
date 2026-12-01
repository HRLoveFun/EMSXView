import { useCallback, useMemo, useState } from 'react';
import type { Route } from '@execution/types';
import { filterRoutes } from './helpers';

export type FilterMode = 'include' | 'exclude';

export interface RouteFilterState {
  status: string[];
  statusMode: FilterMode;
  broker: string[];
  brokerMode: FilterMode;
  trader: string[];
  traderMode: FilterMode;
  ticker: string;
}

const EMPTY_FILTERS: RouteFilterState = {
  status: [],
  statusMode: 'include',
  broker: [],
  brokerMode: 'include',
  trader: [],
  traderMode: 'include',
  ticker: '',
};

export function useRouteFilters(routes: Route[]) {
  const [filters, setFilters] = useState<RouteFilterState>(EMPTY_FILTERS);

  const setStatus = useCallback((status: string[]) => setFilters(prev => ({ ...prev, status })), []);
  const setStatusMode = useCallback((statusMode: FilterMode) => setFilters(prev => ({ ...prev, statusMode })), []);
  const setBroker = useCallback((broker: string[]) => setFilters(prev => ({ ...prev, broker })), []);
  const setBrokerMode = useCallback((brokerMode: FilterMode) => setFilters(prev => ({ ...prev, brokerMode })), []);
  const setTrader = useCallback((trader: string[]) => setFilters(prev => ({ ...prev, trader })), []);
  const setTraderMode = useCallback((traderMode: FilterMode) => setFilters(prev => ({ ...prev, traderMode })), []);
  const setTicker = useCallback((ticker: string) => setFilters(prev => ({ ...prev, ticker })), []);
  const clearFilters = useCallback(() => setFilters(prev => ({
    ...EMPTY_FILTERS,
    statusMode: prev.statusMode,
    brokerMode: prev.brokerMode,
    traderMode: prev.traderMode,
  })), []);

  const filteredRoutes = useMemo(
    () => filterRoutes(routes, {
      status: filters.status,
      statusMode: filters.statusMode,
      broker: filters.broker,
      brokerMode: filters.brokerMode,
      trader: filters.trader,
      traderMode: filters.traderMode,
      ticker: filters.ticker,
    }),
    [routes, filters],
  );

  const availableStatuses = useMemo(() => {
    const statuses = new Set(routes.map(r => r.status).filter(Boolean));
    return Array.from(statuses).sort();
  }, [routes]);
  const availableBrokers = useMemo(() => {
    const brokers = new Set(routes.map(r => r.broker).filter(Boolean));
    return Array.from(brokers).sort();
  }, [routes]);
  const availableTraders = useMemo(() => {
    const traders = new Set(routes.map(r => r.trader).filter(Boolean));
    return Array.from(traders).sort();
  }, [routes]);

  const hasActiveFilters =
    filters.status.length > 0 || filters.broker.length > 0 ||
    filters.trader.length > 0 || !!filters.ticker;

  return {
    filters, setFilters,
    setStatus, setStatusMode, setBroker, setBrokerMode, setTrader, setTraderMode, setTicker,
    clearFilters, filteredRoutes, availableStatuses, availableBrokers, availableTraders, hasActiveFilters,
  };
}
