import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Route } from '@execution/types';
import { STABLE_ROUTE_STATUSES } from './helpers';

/**
 * Optimistic "replacing" set — marked immediately after a modify is submitted so the
 * UI does not appear silently disabled during the brief window before Bloomberg pushes
 * the CXLRPRQ/CXLREP transition. Entries are cleared automatically once the route
 * reaches a stable status, or after a 6s safety timeout.
 */
export function useRouteReplaceTracking(routes: Route[], onRefresh?: () => Promise<void>) {
  const [rawReplacingRouteIds, setReplacingRouteIds] = useState<Set<string>>(new Set());
  const pollTimersRef = useRef<Map<string, number[]>>(new Map());

  const cancelPollsFor = useCallback((routeId: string) => {
    const timers = pollTimersRef.current.get(routeId);
    if (timers) {
      timers.forEach(id => window.clearTimeout(id));
      pollTimersRef.current.delete(routeId);
    }
  }, []);

  const markReplacing = useCallback((routeId: string) => {
    setReplacingRouteIds(prev => {
      const next = new Set(prev);
      next.add(routeId);
      return next;
    });
    // Cancel any in-flight polls from a prior modify for the same route.
    cancelPollsFor(routeId);
    // Active polling — Bloomberg completes CxlRprQ -> CxlRep -> WORKING in ~200ms.
    // Schedule staged REST refreshes so the post-replace status appears within one
    // second. Each timer is tracked so we can stop the remaining polls the moment
    // the route reaches a stable status.
    const timers: number[] = [];
    [300, 900, 2000, 4000].forEach((delay) => {
      const id = window.setTimeout(() => {
        if (onRefresh) void onRefresh();
      }, delay);
      timers.push(id);
    });
    // Safety: drop the optimistic flag after 6s even if nothing cleared it.
    const safetyId = window.setTimeout(() => {
      setReplacingRouteIds(prev => {
        if (!prev.has(routeId)) return prev;
        const next = new Set(prev);
        next.delete(routeId);
        return next;
      });
      pollTimersRef.current.delete(routeId);
    }, 6000);
    timers.push(safetyId);
    pollTimersRef.current.set(routeId, timers);
  }, [onRefresh, cancelPollsFor]);

  // 「已收敛」的乐观标记在读侧派生（route 达到稳定态即视为清除），
  // 取代原先在 effect 内同步 setState 修剪 —— 避免级联渲染，语义等价
  const replacingRouteIds = useMemo(
    () => new Set([...rawReplacingRouteIds].filter((id) => {
      const r = routes.find((x) => x.id === id);
      return !r || !STABLE_ROUTE_STATUSES.has(r.status);
    })),
    [rawReplacingRouteIds, routes],
  );

  // Auto-clear the optimistic flag once a route reaches a stable status, AND cancel
  // any remaining polls for that route. 本 effect 只做「定时器清理」这类外部副作用。
  useEffect(() => {
    if (replacingRouteIds.size === 0) return;
    const toClear: string[] = [];
    for (const r of routes) {
      if (replacingRouteIds.has(r.id) && STABLE_ROUTE_STATUSES.has(r.status)) toClear.push(r.id);
    }
    if (toClear.length === 0) return;
    toClear.forEach(id => cancelPollsFor(id));
  }, [routes, replacingRouteIds, cancelPollsFor]);

  // Cleanup timers on unmount to avoid leaks
  useEffect(() => {
    const pending = pollTimersRef.current;
    return () => {
      pending.forEach(timers => timers.forEach(id => window.clearTimeout(id)));
      pending.clear();
    };
  }, []);

  return { replacingRouteIds, markReplacing };
}
