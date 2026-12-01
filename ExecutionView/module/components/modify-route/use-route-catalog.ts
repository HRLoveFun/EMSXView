import { useCallback, useEffect, useState } from 'react';
import { cachedApiService } from '@execution/services/execution-api';
import { useStrategyFields } from '@execution/components/broker-strategy-fields';

interface RouteCatalogInput {
  open: boolean;
  ticker: string | null | undefined;
  broker: string;
  strategy: string;
}

/** Strategy catalog + asset class + strategy field state for Modify Route. */
export function useRouteCatalog({ open, ticker, broker, strategy }: RouteCatalogInput) {
  const [strategies, setStrategies] = useState<string[]>([]);
  const [isLoadingStrategies, setIsLoadingStrategies] = useState(false);
  const [assetClass, setAssetClass] = useState('EQTY');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const strategyFieldsState = useStrategyFields(broker, strategy, assetClass);

  useEffect(() => {
    let cancelled = false;
    // 无 ticker 时保持默认资产类别（初值 'EQTY'，由调用方 key 重挂载保证重置）
    if (!open || !ticker) return;
    cachedApiService.resolveAssetClass(ticker, 'EQTY')
      .then(ac => { if (!cancelled) setAssetClass(ac || 'EQTY'); })
      .catch(() => { if (!cancelled) setAssetClass('EQTY'); });
    return () => { cancelled = true; };
  }, [open, ticker]);

  const fetchStrategies = useCallback(async (brokerCode: string, force = false) => {
    if (!brokerCode) { setStrategies([]); return; }
    setIsLoadingStrategies(true);
    try {
      const res = await cachedApiService.getBrokerStrategies(brokerCode, assetClass, force);
      setStrategies(res.success && res.data ? res.data.strategies : []);
    } finally {
      setIsLoadingStrategies(false);
    }
  }, [assetClass]);

  useEffect(() => {
    if (!open) return;
    // 豁免理由：broker 变化时拉取策略列表，属「与外部系统同步」的必要副作用；
    // fetchStrategies 同步置 loading/清空态用于立刻反馈，无法改写成派生值（数据源不在 React 内）。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (broker) void fetchStrategies(broker);
  }, [open, broker, fetchStrategies]);

  const refresh = useCallback(async () => {
    if (!broker) return;
    setIsRefreshing(true);
    try {
      await fetchStrategies(broker, true);
      if (strategy) await strategyFieldsState.refresh();
    } finally { setIsRefreshing(false); }
  }, [broker, strategy, fetchStrategies, strategyFieldsState]);

  return {
    strategies,
    isLoadingStrategies,
    isRefreshing,
    refresh,
    strategyFieldsState,
  };
}
