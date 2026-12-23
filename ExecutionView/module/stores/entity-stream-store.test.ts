import { describe, it, expect } from 'vitest';
import { createEntityStreamStore } from './entity-stream-store';
import type { DeltaEvent } from '@shared/services/realtime';

interface Entity {
  id: string;
  status: string;
  working: number;
  dollarValueUsd: number | null;
  pctChange: number | null;
}

const makeEvent = (
  type: DeltaEvent['type'],
  cursor: number,
  data: Record<string, unknown>,
): DeltaEvent => ({
  entity: 'order',
  type,
  key: '1',
  version: null,
  ts: cursor,
  cursor,
  data,
});

describe('createEntityStreamStore', () => {
  it('流更新不会用 null 覆盖已有行情字段（避免重连瞬断误报 Data Incomplete）', () => {
    const store = createEntityStreamStore<Entity>();
    store.apply(makeEvent('snapshot', 1, {
      id: '1',
      status: 'WORKING',
      working: 100,
      dollarValueUsd: 12345,
      pctChange: 1.2,
    }));

    store.apply(makeEvent('update', 2, {
      id: '1',
      status: 'WORKING',
      working: 100,
      dollarValueUsd: null,
      pctChange: null,
    }));

    expect(store.snapshot()).toEqual([
      { id: '1', status: 'WORKING', working: 100, dollarValueUsd: 12345, pctChange: 1.2 },
    ]);
  });

  it('已有 null 字段在收到有效值后正常补齐', () => {
    const store = createEntityStreamStore<Entity>();
    store.apply(makeEvent('snapshot', 1, {
      id: '1',
      status: 'WORKING',
      working: 0,
      dollarValueUsd: null,
      pctChange: null,
    }));
    store.apply(makeEvent('update', 2, {
      id: '1',
      status: 'WORKING',
      working: 100,
      dollarValueUsd: 50000,
      pctChange: 0.5,
    }));
    expect(store.snapshot()[0]).toEqual({
      id: '1',
      status: 'WORKING',
      working: 100,
      dollarValueUsd: 50000,
      pctChange: 0.5,
    });
  });
});
