/**
 * useEntityStream — stream-backed entity state hook (Order / Route 共用).
 * Loads initial snapshot via REST, then applies deltas from WebSocket.
 * Falls back to polling when stream is disconnected.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import type { RealtimeClient, DeltaEvent } from '@shared/services/realtime';
import {
  createEntityStreamStore,
  type EntityStreamStore,
} from '@execution/stores/entity-stream-store';

export interface UseEntityStreamOptions<T> {
  /** Realtime client instance */
  client: RealtimeClient | null;
  /** Delta channel entity type */
  entity: 'order' | 'route';
  /** Initial entities from REST snapshot */
  initialItems: T[];
  /** Whether the stream is enabled */
  enabled: boolean;
  /** Explicit snapshot epoch: changes on initial load / mutation / manual refresh (not reconcile). */
  resetToken?: number;
}

export interface UseEntityStreamResult<T> {
  items: T[];
  applyDelta: (event: DeltaEvent) => void;
  resetFromSnapshot: (items: T[]) => void;
}

export function useEntityStream<T extends { id: string }>({
  client,
  entity,
  initialItems,
  enabled,
  resetToken = 0,
}: UseEntityStreamOptions<T>): UseEntityStreamResult<T> {
  const storeRef = useRef<EntityStreamStore<T>>(createEntityStreamStore<T>());
  const [items, setItems] = useState<T[]>(initialItems);
  const seededRef = useRef(false);
  const prevEnabledRef = useRef(enabled);
  const prevTokenRef = useRef(resetToken);
  const resetPendingRef = useRef(false);

  // Sync initial snapshot into store:
  // - 首次/重连/显式 snapshotEpoch（初始加载、mutation、手动刷新）→ reset 全量
  // - 流连接期间的周期 reconcile（仅 initialItems 变化）→ 忽略，避免旧 REST 覆盖新 delta
  // - 首轮 REST 晚于 WS open：store 非空时只补缺失实体；空 store 仍 reset
  useEffect(() => {
    const reconnected = !prevEnabledRef.current && enabled;
    const epochChanged = resetToken !== prevTokenRef.current;
    const pendingReset = resetPendingRef.current;
    prevEnabledRef.current = enabled;
    prevTokenRef.current = resetToken;

    if (!enabled) {
      storeRef.current.reset(initialItems);
      seededRef.current = true;
      resetPendingRef.current = false;
      setItems(storeRef.current.snapshot());
      return;
    }
    if (!seededRef.current) {
      if (storeRef.current.size === 0) {
        storeRef.current.reset(initialItems);
      } else {
        storeRef.current.seed(initialItems);
      }
      seededRef.current = true;
      resetPendingRef.current = false;
      setItems(storeRef.current.snapshot());
      return;
    }
    if (reconnected || epochChanged || pendingReset) {
      storeRef.current.reset(initialItems);
      resetPendingRef.current = false;
      setItems(storeRef.current.snapshot());
      return;
    }
    // 周期 reconcile：仅补齐流数据缺失/为空的字段，避免较旧的 REST 快照覆盖较新的 delta
    if (storeRef.current.fillMissing(initialItems)) {
      setItems(storeRef.current.snapshot());
    }
  }, [initialItems, enabled, resetToken]);

  const applyDelta = useCallback((event: DeltaEvent) => {
    if (storeRef.current.apply(event)) {
      seededRef.current = true;
      setItems(storeRef.current.snapshot());
    }
  }, []);

  const resetFromSnapshot = useCallback((nextItems: T[]) => {
    storeRef.current.reset(nextItems);
    seededRef.current = true;
    setItems(storeRef.current.snapshot());
  }, []);

  // Subscribe to realtime client
  useEffect(() => {
    if (!client || !enabled) return;
    const unsub = client.on(entity, applyDelta);
    const unsubReset = client.onReset(() => {
      storeRef.current.resetCursors();
      resetPendingRef.current = true;
    });
    return () => {
      unsub();
      unsubReset();
    };
  }, [client, enabled, entity, applyDelta]);

  return { items, applyDelta, resetFromSnapshot };
}
