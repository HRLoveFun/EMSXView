/**
 * useOrdersStream — stream-backed order state hook.
 * Thin wrapper over generic `useEntityStream` (shared with routes).
 */

import type { Order } from '@execution/types';
import type { RealtimeClient, DeltaEvent } from '@shared/services/realtime';
import { useEntityStream } from './use-entity-stream';

interface UseOrdersStreamOptions {
  /** Realtime client instance */
  client: RealtimeClient | null;
  /** Initial orders from REST snapshot */
  initialOrders: Order[];
  /** Whether the stream is enabled */
  enabled: boolean;
  /** Explicit snapshot epoch: changes on initial load / mutation / manual refresh (not reconcile). */
  resetToken?: number;
}

interface UseOrdersStreamResult {
  orders: Order[];
  applyDelta: (event: DeltaEvent) => void;
  resetFromSnapshot: (orders: Order[]) => void;
}

export function useOrdersStream({
  client,
  initialOrders,
  enabled,
  resetToken = 0,
}: UseOrdersStreamOptions): UseOrdersStreamResult {
  const { items, applyDelta, resetFromSnapshot } = useEntityStream<Order>({
    client,
    entity: 'order',
    initialItems: initialOrders,
    enabled,
    resetToken,
  });

  return { orders: items, applyDelta, resetFromSnapshot };
}
