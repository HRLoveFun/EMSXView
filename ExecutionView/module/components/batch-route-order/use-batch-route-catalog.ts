/**
 * useBatchRouteCatalog — broker catalog + market allow-list for the dialog.
 *
 * 拆分自 use-batch-route-state.ts（OE-07 债务清理）：0 个 useState。
 * 仅组合券商算法目录、市场-券商映射与参数字段注册表。
 */

import { useCallback, useMemo } from 'react';
import type { Order } from '@execution/types';
import { useBrokerAlgorithms } from '@execution/hooks/use-broker-algorithms';
import {
  useMarketBrokerMapping,
  applyMappingFilter,
  deriveMarketKey,
} from '@execution/hooks/use-market-broker-mapping';
import { useBrokerParamFields } from '@execution/hooks/use-broker-param-fields';

export function useBatchRouteCatalog(orders: Order[]) {
  const { configs } = useBrokerAlgorithms();
  const { allowedFor: allowedBrokersFor } = useMarketBrokerMapping();
  // 字段名注册表（DL-16/220）：未就绪时时间/volume cap 自动填充显式降级。
  const { registry: paramFields, error: paramFieldsError } = useBrokerParamFields();

  const allBrokers = useMemo(
    () => configs.map(c => c.broker).filter((b, i, a) => a.indexOf(b) === i).sort(),
    [configs],
  );
  const strategiesFor = useCallback(
    (b: string): string[] => {
      if (!b) return [];
      return configs
        .filter(c => c.broker === b)
        .flatMap(c => c.strategies?.map(s => s.name) ?? [])
        .filter((s, i, a) => a.indexOf(s) === i)
        .sort();
    },
    [configs],
  );

  const visibleBrokers = useMemo(() => {
    if (allBrokers.length === 0) return [];
    const markets = Array.from(new Set(
      orders.map(o => deriveMarketKey(o.exchange, o.currency)).filter(Boolean) as string[],
    ));
    if (markets.length === 0) return allBrokers;
    const unionAllowed = new Set<string>();
    let anyUnconfigured = false;
    for (const m of markets) {
      const allowed = allowedBrokersFor(m);
      if (allowed === null) { anyUnconfigured = true; break; }
      for (const b of allowed) unionAllowed.add(b);
    }
    if (anyUnconfigured) return allBrokers;
    const filtered = allBrokers.filter(b => unionAllowed.has(b));
    return filtered.length > 0 ? filtered : allBrokers;
  }, [allBrokers, allowedBrokersFor, orders]);

  const isBrokerAllowedFor = useCallback(
    (broker: string, o: Order): boolean => {
      const market = deriveMarketKey(o.exchange, o.currency);
      const filtered = applyMappingFilter([broker], allowedBrokersFor(market));
      return filtered.includes(broker);
    },
    [allowedBrokersFor],
  );

  return {
    allBrokers,
    visibleBrokers,
    strategiesFor,
    isBrokerAllowedFor,
    paramFields,
    paramFieldsError,
  };
}
