/**
 * 232：路由级实时执行速度取数。
 *
 * 5s 轮询（页面隐藏时由 useAutoRefresh 自动跳过）；数据保留到下次成功为止，
 * 因此 `isLoading` 只在首次取数时为 true，避免每 5s 闪烁骨架屏。
 */

import { useMemo } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { useAutoRefresh } from '@shared/hooks/use-auto-refresh';
import { countFlagged } from '../lib/route-speed';
import { routeSpeedApi } from '../services/route-speed-api';
import type { RouteSpeedSnapshot } from '../types/route-speed';

const POLL_INTERVAL_MS = 5_000;

async function loadSnapshot(): Promise<RouteSpeedSnapshot> {
  const response = await routeSpeedApi.getSnapshot();
  if (!response.success || !response.data) {
    throw new Error(response.message || 'route speed snapshot unavailable');
  }
  return response.data;
}

export function useRouteSpeed({ enabled }: { enabled: boolean }) {
  const { data, error, isLoading, reload } = useAsyncData<RouteSpeedSnapshot>(
    enabled ? 'route-speed' : null,
    loadSnapshot,
  );
  useAutoRefresh({ intervalMs: POLL_INTERVAL_MS, enabled, onTick: reload });

  const flagged = useMemo(() => (data ? countFlagged(data.routes) : 0), [data]);

  return {
    snapshot: data,
    error,
    isLoading: data === undefined && isLoading,
    flagged,
    reload,
  };
}
