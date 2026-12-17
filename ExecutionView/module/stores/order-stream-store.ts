/**
 * Order stream store — generic entity store specialized to Order.
 * Logic lives in `entity-stream-store.ts` (shared with route stream).
 */

import type { Order } from '@execution/types';
import { createEntityStreamStore, type EntityStreamStore } from './entity-stream-store';

export type OrderStreamStore = EntityStreamStore<Order>;

export function createOrderStreamStore(): OrderStreamStore {
  return createEntityStreamStore<Order>();
}
