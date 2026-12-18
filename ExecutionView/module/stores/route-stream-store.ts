/**
 * Route stream store — generic entity store specialized to Route.
 * Logic lives in `entity-stream-store.ts` (shared with order stream).
 */

import type { Route } from '@execution/types';
import { createEntityStreamStore, type EntityStreamStore } from './entity-stream-store';

export type RouteStreamStore = EntityStreamStore<Route>;

export function createRouteStreamStore(): RouteStreamStore {
  return createEntityStreamStore<Route>();
}
