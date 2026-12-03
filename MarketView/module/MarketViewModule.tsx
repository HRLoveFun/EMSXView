import { useCallback, useMemo, useState } from 'react';

import { useAsyncData } from '@shared/hooks/use-async-data';

import { ModuleIntro } from './components/module-intro';
import { MonitorBoardPanel } from './components/monitor-board-panel';
import { PoolSelector } from './components/pool-selector';
import { TickerDetailDrawer } from './components/ticker-detail-drawer';
import { buildLiveQuotes } from './lib/workspace';
import { useMarketStateStream } from './hooks/use-market-state-stream';
import { useSecurityNames } from './hooks/use-security-names';
import { fetchMonitorPools } from './services/api';
import type { MonitorPoolSummary } from './types';

const DEFAULT_POOL_ID = 'SPX';

const pickPoolId = (pools: MonitorPoolSummary[]): string =>
  pools.find((pool) => pool.pool_id === DEFAULT_POOL_ID)?.pool_id
  ?? pools[0]?.pool_id
  ?? DEFAULT_POOL_ID;

/**
 * MarketView 交易前监控台（057 节点一重定义）。
 *
 * 页面：指数池选择器 + 高亮信息面板（Liquidity / Volatility / Risk notes）+
 * 监控表；点击任意行弹出三联图详情。切换池会重置实时订阅、名称缓存与行详情，
 * 后端按 `pool_id` 返回对应指数成员。
 */
export default function MarketViewModule() {
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null);
  const [universe, setUniverse] = useState<string[]>([]);
  const [poolId, setPoolId] = useState<string>(DEFAULT_POOL_ID);

  const {
    data: pools = [],
    isLoading: poolsLoading,
    error: poolsError,
  } = useAsyncData('monitor-pools', fetchMonitorPools, (data) => {
    setPoolId((current) =>
      data.some((pool) => pool.pool_id === current) ? current : pickPoolId(data),
    );
  });

  const handlePoolChange = useCallback((nextPoolId: string) => {
    setPoolId(nextPoolId);
    setUniverse([]);
    setSelectedTicker(null);
  }, []);

  // 池成员登记：面板刷新时把行清单上报，供 WS 订阅与 refdata 取名共用。
  // poolId 由选择器持有；切换池时先清空 universe，避免用旧池成员重订。
  const handleUniverseChange = useCallback((tickers: string[]) => {
    setUniverse((current) => {
      const unchanged =
        current.length === tickers.length && current.every((ticker, index) => ticker === tickers[index]);
      return unchanged ? current : tickers;
    });
  }, []);

  const securityNames = useSecurityNames(universe);
  const liveState = useMarketStateStream(universe, poolId);
  const live = useMemo(
    () => buildLiveQuotes(liveState.snapshot, liveState.status),
    [liveState.snapshot, liveState.status],
  );

  return (
    <section className="space-y-6 rounded-2xl border bg-card p-6 shadow-sm">
      <ModuleIntro />

      <PoolSelector
        pools={pools}
        value={poolId}
        onChange={handlePoolChange}
        loading={poolsLoading}
        error={poolsError?.message ?? null}
      />

      <MonitorBoardPanel
        poolId={poolId}
        live={live}
        names={securityNames}
        selectedTicker={selectedTicker}
        onSelectTicker={setSelectedTicker}
        onUniverseChange={handleUniverseChange}
      />

      {selectedTicker ? (
        <TickerDetailDrawer ticker={selectedTicker} onClose={() => setSelectedTicker(null)} />
      ) : null}
    </section>
  );
}
