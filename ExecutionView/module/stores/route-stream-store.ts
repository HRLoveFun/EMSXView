/**
 * Route stream store — applies delta events to a local entity map.
 * Handles parent-child synchronization and deduplication.
 */

import type { Route } from '@execution/types'
import type { DeltaEvent } from '@shared/services/realtime';

interface RouteStreamStore {
  /** Apply a delta event. Returns true if the store was modified. */
  apply(event: DeltaEvent): boolean;
  /** Get current snapshot as array (same shape as REST response). */
  snapshot(): Route[];
  /** Replace all routes (used for initial REST snapshot). */
  reset(routes: Route[]): void;
  /** Clear per-entity cursor dedupe state (e.g. after backend cursor epoch reset). */
  resetCursors(): void;
  /** Seed only entities not already present (keeps streaming state). */
  seed(routes: Route[]): void;
  /** Number of tracked routes. */
  readonly size: number;
}

export function createRouteStreamStore(): RouteStreamStore {
  const map = new Map<string, Route>();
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
      const incoming = event.data as unknown as Route;
      if (existing && event.type === 'update') {
        map.set(key, { ...existing, ...incoming });
      } else {
        map.set(key, incoming);
      }
      if (typeof cursor === 'number') lastCursor.set(key, cursor);
      return true;
    },

    snapshot(): Route[] {
      return Array.from(map.values());
    },

    reset(routes: Route[]): void {
      map.clear();
      lastCursor.clear();
      for (const r of routes) {
        map.set(r.id, r);
      }
    },

    resetCursors(): void {
      lastCursor.clear();
    },

    seed(routes: Route[]): void {
      for (const r of routes) {
        if (!map.has(r.id)) map.set(r.id, r);
      }
    },

    get size() {
      return map.size;
    },
  };
}