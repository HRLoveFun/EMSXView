import { useEffect, useState } from 'react';
import { apiService } from '@execution/services/execution-api';

/** Markets & brokers options for RoutePlanDialog, from the Market Broker Mapping API. */
export function useMarketBrokers(open: boolean, matchMarket: string) {
  const [marketOptions, setMarketOptions] = useState<string[]>([]);
  const [availableBrokers, setAvailableBrokers] = useState<string[]>([]);

  // Fetch markets & brokers from Market Broker Mapping API
  useEffect(() => {
    if (!open) return;
    apiService.getMarketBrokerMapping().then(result => {
      if (!result.success || !result.data) return;
      const { rosters } = result.data;
      setMarketOptions(Object.keys(rosters || {}).sort());
      if (matchMarket) {
        setAvailableBrokers(rosters?.[matchMarket] || []);
      }
    }).catch(() => { /* silently ignore */ });
  }, [open, matchMarket]);

  useEffect(() => {
    if (!matchMarket) return;   // 空市场：选项由 brokerOptions 读侧派生为空
    // Re-fetch brokers when market changes (the promise above may not have settled yet)
    apiService.getMarketBrokerMapping().then(result => {
      if (result.success && result.data) {
        setAvailableBrokers(result.data.rosters?.[matchMarket] || []);
      }
    }).catch(() => setAvailableBrokers([]));
  }, [matchMarket]);

  // 未选市场时券商选项视为空（读侧派生，取代原先在 effect 内同步 setState 清空）
  const brokerOptions = matchMarket ? availableBrokers : [];

  return { marketOptions, brokerOptions };
}
