/**
 * useRoutesStream — stream-backed route state hook.
 * Loads initial snapshot via REST, then applies deltas from WebSocket.
 * Falls back to polling when stream is disconnected.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import type { Route } from '@execution/types'
import type { RealtimeClient, DeltaEvent } from '@shared/services/realtime';
import { createRouteStreamStore } from '@execution/stores/route-stream-store';

interface UseRoutesStreamOptions {
  /** Realtime client instance */
  client: RealtimeClient | null;
  /** Initial routes from REST snapshot */
  initialRoutes: Route[];
  /** Whether the stream is enabled */
  enabled: boolean;
  /** Explicit snapshot epoch: changes on initial load / mutation / manual refresh (not reconcile). */
  resetToken?: number;
}

interface UseRoutesStreamResult {
  routes: Route[];
  applyDelta: (event: DeltaEvent) => void;
  resetFromSnapshot: (routes: Route[]) => void;
}

export function useRoutesStream({
  client,
  initialRoutes,
  enabled,
  resetToken = 0,
}: UseRoutesStreamOptions): UseRoutesStreamResult {
  const storeRef = useRef(createRouteStreamStore());
  const [routes, setRoutes] = useState<Route[]>(initialRoutes);
  const seededRef = useRef(false);
  const prevEnabledRef = useRef(enabled);
  const prevTokenRef = useRef(resetToken);
  const resetPendingRef = useRef(false);

  useEffect(() => {
    const reconnected = !prevEnabledRef.current && enabled;
    const epochChanged = resetToken !== prevTokenRef.current;
    const pendingReset = resetPendingRef.current;
    prevEnabledRef.current = enabled;
    prevTokenRef.current = resetToken;

    if (!enabled) {
      storeRef.current.reset(initialRoutes);
      seededRef.current = true;
      resetPendingRef.current = false;
      setRoutes(storeRef.current.snapshot());
      return;
    }
    if (!seededRef.current) {
      if (storeRef.current.size === 0) {
        storeRef.current.reset(initialRoutes);
      } else {
        storeRef.current.seed(initialRoutes);
      }
      seededRef.current = true;
      resetPendingRef.current = false;
      setRoutes(storeRef.current.snapshot());
      return;
    }
    if (reconnected || epochChanged || pendingReset) {
      storeRef.current.reset(initialRoutes);
      resetPendingRef.current = false;
      setRoutes(storeRef.current.snapshot());
    }
  }, [initialRoutes, enabled, resetToken]);

  const applyDelta = useCallback((event: DeltaEvent) => {
    if (storeRef.current.apply(event)) {
      seededRef.current = true;
      setRoutes(storeRef.current.snapshot());
    }
  }, []);

  const resetFromSnapshot = useCallback((newRoutes: Route[]) => {
    storeRef.current.reset(newRoutes);
    seededRef.current = true;
    setRoutes(storeRef.current.snapshot());
  }, []);

  // Subscribe to realtime client
  useEffect(() => {
    if (!client || !enabled) return;
    const unsub = client.on('route', applyDelta);
    const unsubReset = client.onReset(() => {
      storeRef.current.resetCursors();
      resetPendingRef.current = true;
    });
    return () => {
      unsub();
      unsubReset();
    };
  }, [client, enabled, applyDelta]);

  return { routes, applyDelta, resetFromSnapshot };
}