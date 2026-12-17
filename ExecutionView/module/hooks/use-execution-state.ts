// Execution Domain State — tab, filters, monitor conditions
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@shared/services/http-client';
import { applyServerThresholds, hasSavedConditions, loadConditions, saveConditions, type MonitorConditions } from '@execution/lib/monitor-conditions';
import { partitionMonitorOrders } from '@execution/lib/monitor-alerts';
import type { Order, OrderFilters, Route } from '@execution/types';

export type ExecutionViewTab = 'monitor' | 'speed' | 'trade' | 'route-engine' | 'settings';

const EMPTY_ROUTES: Route[] = [];

interface UseExecutionStateParams {
  effectiveOrders: Order[];
  effectiveRoutes?: Route[];
}

export function useExecutionState({ effectiveOrders, effectiveRoutes = EMPTY_ROUTES }: UseExecutionStateParams) {
  const [activeTab, setActiveTab] = useState<ExecutionViewTab>('monitor');
  const [currentFilters, setCurrentFilters] = useState<OrderFilters>({});
  const [monitorConditions, setMonitorConditionsState] = useState<MonitorConditions>(loadConditions);

  // 仅用户显式修改才落 localStorage；默认值/服务端下发不写入，
  // 避免首次挂载就制造出「已自定义」标记而屏蔽服务端阈值。
  const setMonitorConditions = useCallback((next: MonitorConditions) => {
    setMonitorConditionsState(next);
    saveConditions(next);
  }, []);

  useEffect(() => {
    // DL-15：阈值由服务端统一下发（版本化）；用户已自定义时以本地为准
    if (hasSavedConditions()) return;
    let cancelled = false;
    apiFetch('/api/market-state/thresholds')
      .then((resp) => {
        if (cancelled || !resp.success || !resp.data) return;
        const data = resp.data as { version?: string; monitor?: Record<string, number> };
        if (!data.version) return;
        setMonitorConditionsState((prev) => applyServerThresholds(prev, data));
      })
      .catch(() => {
        /* 阈值服务不可用 → 保留本地默认 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredOrders = useMemo(() => {
    let result = effectiveOrders;
    const filters = currentFilters;

    if (filters.symbol) {
      const symbol = filters.symbol.toUpperCase();
      result = result.filter((order) => order.symbol.toUpperCase().includes(symbol));
    }
    if (filters.side) {
      result = result.filter((order) => order.side === filters.side);
    }
    if (filters.statusMulti?.length) {
      result = result.filter((order) => filters.statusMulti!.includes(order.status));
    }
    else if (filters.status) {
      result = result.filter((order) => order.status === filters.status);
    }
    if (filters.orderTypeMulti?.length) {
      result = result.filter((order) => filters.orderTypeMulti!.includes(order.orderType));
    }
    else if (filters.orderType) {
      result = result.filter((order) => order.orderType === filters.orderType);
    }
    if (filters.portfolio) {
      const portfolio = filters.portfolio.toUpperCase();
      result = result.filter((order) => order.portfolio.toUpperCase().includes(portfolio));
    }
    if (filters.traderMulti?.length) {
      result = result.filter((order) => filters.traderMulti!.includes(order.trader));
    }
    else if (filters.trader) {
      const trader = filters.trader.toUpperCase();
      result = result.filter((order) => order.trader.toUpperCase().includes(trader));
    }
    if (filters.exchange) {
      const exchange = filters.exchange.toUpperCase();
      result = result.filter((order) => (order.exchange || '').toUpperCase().includes(exchange));
    }
    if (filters.currency) {
      const currency = filters.currency.toUpperCase();
      result = result.filter((order) => order.currency.toUpperCase().includes(currency));
    }

    return result;
  }, [effectiveOrders, currentFilters]);

  const monitorCount = useMemo(
    () => partitionMonitorOrders(effectiveOrders, effectiveRoutes, monitorConditions).alertCount,
    [effectiveOrders, effectiveRoutes, monitorConditions],
  );

  const handleFilterChange = useCallback((filters: OrderFilters) => {
    setCurrentFilters(filters);
  }, []);

  return {
    activeTab,
    setActiveTab,
    currentFilters,
    monitorConditions,
    setMonitorConditions,
    filteredOrders,
    monitorCount,
    handleFilterChange,
  };
}