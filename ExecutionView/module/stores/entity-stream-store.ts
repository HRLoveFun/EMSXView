/**
 * 通用实体流 store：把 WebSocket delta 事件应用到本地实体 map。
 * 处理 cursor 去重、版本检查、patch 合并；Order / Route 共用同一实现。
 */

import type { DeltaEvent } from '@shared/services/realtime';

export interface EntityStreamStore<T> {
  /** Apply a delta event. Returns true if the store was modified. */
  apply(event: DeltaEvent): boolean;
  /** Get current snapshot as array (same shape as REST response). */
  snapshot(): T[];
  /** Replace all entities (used for initial REST snapshot). */
  reset(items: T[]): void;
  /** Clear per-entity cursor dedupe state (e.g. after backend cursor epoch reset). */
  resetCursors(): void;
  /** Seed only entities not already present (keeps streaming state). */
  seed(items: T[]): void;
  /** Number of tracked entities. */
  readonly size: number;
}

export function createEntityStreamStore<T extends { id: string }>(
  keyOf: (item: T) => string = (item) => item.id,
): EntityStreamStore<T> {
  const map = new Map<string, T>();
  const lastCursor = new Map<string, number>();

  return {
    apply(event: DeltaEvent): boolean {
      const key = event.key;
      const cursor = event.cursor;
      const previous = lastCursor.get(key);
      if (typeof cursor === 'number' && previous !== undefined && cursor <= previous) {
        return false;
      }
      if (event.type === 'delete') {
        if (typeof cursor === 'number') lastCursor.set(key, cursor);
        return map.delete(key);
      }
      const existing = map.get(key);
      const incoming = event.data as unknown as T;
      if (existing && event.type === 'update') {
        // Merge: incoming fields overwrite existing, keep fields not in incoming
        map.set(key, { ...existing, ...incoming });
      } else {
        map.set(key, incoming);
      }
      if (typeof cursor === 'number') lastCursor.set(key, cursor);
      return true;
    },

    snapshot(): T[] {
      return Array.from(map.values());
    },

    reset(items: T[]): void {
      map.clear();
      lastCursor.clear();
      for (const item of items) {
        map.set(keyOf(item), item);
      }
    },

    resetCursors(): void {
      lastCursor.clear();
    },

    seed(items: T[]): void {
      for (const item of items) {
        if (!map.has(keyOf(item))) map.set(keyOf(item), item);
      }
    },

    get size() {
      return map.size;
    },
  };
}
