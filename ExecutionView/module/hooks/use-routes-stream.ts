/**
 * useRoutesStream — stream-backed route state hook.
 * Thin wrapper over generic `useEntityStream` (shared with orders).
 */

import type { Route } from '@execution/types';
import type { RealtimeClient, DeltaEvent } from '@shared/services/realtime';
import { useEntityStream } from './use-entity-stream';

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
  const { items, applyDelta, resetFromSnapshot } = useEntityStream<Route>({
    client,
    entity: 'route',
    initialItems: initialRoutes,
    enabled,
    resetToken,
  });

  return { routes: items, applyDelta, resetFromSnapshot };
}
