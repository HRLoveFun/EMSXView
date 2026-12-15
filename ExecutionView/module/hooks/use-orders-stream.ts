/**
 * useOrdersStream — stream-backed order state hook.
 * Loads initial snapshot via REST, then applies deltas from WebSocket.
 * Falls back to polling when stream is disconnected.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import type { Order } from '@execution/types'
import type { RealtimeClient, DeltaEvent } from '@shared/services/realtime';
import { createOrderStreamStore } from '@execution/stores/order-stream-store';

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
  const storeRef = useRef(createOrderStreamStore());
  const [orders, setOrders] = useState<Order[]>(initialOrders);
  const seededRef = useRef(false);
  const prevEnabledRef = useRef(enabled);
  const prevTokenRef = useRef(resetToken);
  const resetPendingRef = useRef(false);

  // Sync initial orders into store:
  // - 首次/重连/显式 snapshotEpoch（初始加载、mutation、手动刷新）→ reset 全量
  // - 流连接期间的周期 reconcile（仅 initialOrders 变化）→ 忽略，避免旧 REST 覆盖新 delta
  // - 首轮 REST 晚于 WS open：store 非空时只补缺失实体；空 store 仍 reset
  useEffect(() => {
    const reconnected = !prevEnabledRef.current && enabled;
    const epochChanged = resetToken !== prevTokenRef.current;
    const pendingReset = resetPendingRef.current;
    prevEnabledRef.current = enabled;
    prevTokenRef.current = resetToken;

    if (!enabled) {
      storeRef.current.reset(initialOrders);
      seededRef.current = true;
      resetPendingRef.current = false;
      setOrders(storeRef.current.snapshot());
      return;
    }
    if (!seededRef.current) {
      if (storeRef.current.size === 0) {
        storeRef.current.reset(initialOrders);
      } else {
        storeRef.current.seed(initialOrders);
      }
      seededRef.current = true;
      resetPendingRef.current = false;
      setOrders(storeRef.current.snapshot());
      return;
    }
    if (reconnected || epochChanged || pendingReset) {
      storeRef.current.reset(initialOrders);
      resetPendingRef.current = false;
      setOrders(storeRef.current.snapshot());
    }
  }, [initialOrders, enabled, resetToken]);

  const applyDelta = useCallback((event: DeltaEvent) => {
    if (storeRef.current.apply(event)) {
      seededRef.current = true;
      setOrders(storeRef.current.snapshot());
    }
  }, []);

  const resetFromSnapshot = useCallback((newOrders: Order[]) => {
    storeRef.current.reset(newOrders);
    seededRef.current = true;
    setOrders(storeRef.current.snapshot());
  }, []);

  // Subscribe to realtime client
  useEffect(() => {
    if (!client || !enabled) return;
    const unsub = client.on('order', applyDelta);
    const unsubReset = client.onReset(() => {
      storeRef.current.resetCursors();
      resetPendingRef.current = true;
    });
    return () => {
      unsub();
      unsubReset();
    };
  }, [client, enabled, applyDelta]);

  return { orders, applyDelta, resetFromSnapshot };
}