import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  loadConditions,
  saveConditions,
  hasSavedConditions,
  applyServerThresholds,
  matchesAnyCondition,
  getOrderFlags,
  isMonitorVisibleOrder,
  DEFAULT_CONDITIONS,
  CONDITION_DEFS,
} from './monitor-conditions';
import type { MonitorConditions } from './monitor-conditions';
import type { Order } from '@execution/types';

function createOrder(overrides?: Partial<Order>): Order {
  return {
    id: '1',
    symbol: 'AAPL',
    side: 'BUY',
    status: 'WORKING',
    orderType: 'LIMIT',
    quantity: 1000,
    filledQuantity: 200,
    remainingQuantity: 800,
    price: 150,
    avgPrice: 149.5,
    dollarValueUsd: null,
    pctChange: null,
    adv5d: null,
    isOddLot: false,
    createdAt: '2024-01-01T10:00:00Z',
    updatedAt: '2024-01-01T10:00:00Z',
    account: 'ACC1',
    portfolio: 'PORT1',
    trader: 'TRADER1',
    exchange: 'US',
    currency: 'USD',
    timeInForce: 'DAY',
    percentFilled: 20,
    stopPrice: undefined,
    notes: '',
    customNote1: '',
    customNote2: '',
    customNote3: '',
    customNote4: '',
    customNote5: '',
    traderNotes: '',
    execInstruction: '',
    strategyType: '',
    strategyStyle: '',
    strategyPartRate: null,
    strategyStartTime: '',
    strategyEndTime: '',
    broker: '',
    fxRate: null,
    arrivalPrice: null,
    lastPrice: null,
    dayAvgPrice: null,
    mktVwap: null,
    percentRemain: null,
    ...overrides,
  };
}


describe('hasSavedConditions（DL-15 服务端阈值下发）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('无本地自定义 → false', () => {
    expect(hasSavedConditions()).toBe(false);
  });

  it('saveConditions 后 → true', () => {
    saveConditions(DEFAULT_CONDITIONS);
    expect(hasSavedConditions()).toBe(true);
  });
});

describe('applyServerThresholds（DL-15 服务端阈值下发）', () => {
  it('以服务端数值覆盖数值型阈值，不动 enabled 开关', () => {
    const server = { version: 'monitor-thresholds-v1', monitor: { dollarValueLow: 20_000, qtyAdvRatio: 8 } };
    const next = applyServerThresholds(DEFAULT_CONDITIONS, server);
    expect(next.dollarValueLow.threshold).toBe(20_000);
    expect(next.dollarValueLow.enabled).toBe(true);
    expect(next.qtyAdvRatio.threshold).toBe(8);
    expect(next.pctChangeBuy.threshold).toBe(DEFAULT_CONDITIONS.pctChangeBuy.threshold);
    expect(next.pctChangeSellUp.threshold).toBe(DEFAULT_CONDITIONS.pctChangeSellUp.threshold);
    expect(next.pctChangeBuyDown.threshold).toBe(DEFAULT_CONDITIONS.pctChangeBuyDown.threshold);
    expect(next.oddLot).toEqual(DEFAULT_CONDITIONS.oddLot);
    expect(next.lazy).toEqual(DEFAULT_CONDITIONS.lazy);
  });

  it('服务端下发新增 %Chg 阈值时覆盖默认值', () => {
    const server = {
      version: 'monitor-thresholds-v2',
      monitor: { pctChangeSellUp: 5, pctChangeBuyDown: 6 },
    };
    const next = applyServerThresholds(DEFAULT_CONDITIONS, server);
    expect(next.pctChangeSellUp.threshold).toBe(5);
    expect(next.pctChangeBuyDown.threshold).toBe(6);
    expect(next.pctChangeSellUp.enabled).toBe(true);
  });

  it('忽略未知键与非数值（含 NaN）', () => {
    const server = { version: 'monitor-thresholds-v1', monitor: { nope: 1, pctChangeBuy: NaN } };
    const next = applyServerThresholds(DEFAULT_CONDITIONS, server);
    expect(next.pctChangeBuy.threshold).toBe(DEFAULT_CONDITIONS.pctChangeBuy.threshold);
  });

  it('server 为空时原样返回（内容相等、引用不同）', () => {
    const next = applyServerThresholds(DEFAULT_CONDITIONS, null);
    expect(next).toEqual(DEFAULT_CONDITIONS);
    expect(next).not.toBe(DEFAULT_CONDITIONS);
  });
});

describe('loadConditions', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns deep-cloned defaults when storage is empty', () => {
    const result = loadConditions();
    expect(result).toEqual(DEFAULT_CONDITIONS);
    expect(result).not.toBe(DEFAULT_CONDITIONS);
  });

  it('returns deep-cloned defaults when storage is corrupted JSON', () => {
    localStorage.setItem('emsx-monitor-conditions', '{broken');
    const result = loadConditions();
    expect(result).toEqual(DEFAULT_CONDITIONS);
  });

  it('merges stored partial config with defaults', () => {
    localStorage.setItem(
      'emsx-monitor-conditions',
      JSON.stringify({ dollarValueLow: { enabled: false, threshold: 5000 } }),
    );
    const result = loadConditions();
    expect(result.dollarValueLow.enabled).toBe(false);
    expect(result.dollarValueLow.threshold).toBe(5000);
    expect(result.dollarValueHigh.enabled).toBe(true);
    expect(result.dollarValueHigh.threshold).toBe(49_000_000);
  });
});

describe('saveConditions', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists conditions to localStorage', () => {
    const modified = { ...DEFAULT_CONDITIONS, dollarValueLow: { enabled: false, threshold: 1000 } };
    saveConditions(modified);
    const raw = localStorage.getItem('emsx-monitor-conditions');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.dollarValueLow.threshold).toBe(1000);
  });

  it('does not throw when localStorage is full', () => {
    const setItem = localStorage.setItem;
    localStorage.setItem = vi.fn(() => { throw new Error('QuotaExceeded'); });
    expect(() => saveConditions(DEFAULT_CONDITIONS)).not.toThrow();
    localStorage.setItem = setItem;
  });
});

describe('isMonitorVisibleOrder', () => {
  it('隐藏 COMPLETED 与 SUSPENDED，保留其他状态', () => {
    expect(isMonitorVisibleOrder(createOrder({ status: 'COMPLETED' }))).toBe(false);
    expect(isMonitorVisibleOrder(createOrder({ status: 'SUSPENDED' }))).toBe(false);
    for (const status of ['NEW', 'ASSIGN', 'WORKING', 'PARTIAL', 'FILLED', 'CANCELLED', 'QUEUED', 'PENDING_CANCEL', 'REJECTED', 'SENT'] as const) {
      expect(isMonitorVisibleOrder(createOrder({ status }))).toBe(true);
    }
  });
});

describe('matchesAnyCondition', () => {
  const allDisabled: MonitorConditions = {
    dollarValueLow: { enabled: false, threshold: 10000 },
    dollarValueHigh: { enabled: false, threshold: 49000000 },
    pctChangeBuy: { enabled: false, threshold: 4.5 },
    pctChangeSell: { enabled: false, threshold: 4.5 },
    pctChangeSellUp: { enabled: false, threshold: 4.5 },
    pctChangeBuyDown: { enabled: false, threshold: 4.5 },
    qtyAdvRatio: { enabled: false, threshold: 5 },
    oddLot: { enabled: false, value: true },
    lazy: { enabled: false, value: true },
  };

  it('returns false when no conditions are enabled', () => {
    expect(matchesAnyCondition(createOrder(), allDisabled)).toBe(false);
  });

  it('matches dollarValueLow', () => {
    const conditions: MonitorConditions = { ...allDisabled, dollarValueLow: { enabled: true, threshold: 100000 } };
    expect(matchesAnyCondition(createOrder({ dollarValueUsd: 50000 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ dollarValueUsd: 150000 }), conditions)).toBe(false);
  });

  it('matches dollarValueHigh', () => {
    const conditions: MonitorConditions = { ...allDisabled, dollarValueHigh: { enabled: true, threshold: 100000 } };
    expect(matchesAnyCondition(createOrder({ dollarValueUsd: 150000 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ dollarValueUsd: 50000 }), conditions)).toBe(false);
  });

  it('matches pctChangeBuy for BUY orders', () => {
    const conditions: MonitorConditions = { ...allDisabled, pctChangeBuy: { enabled: true, threshold: 2.0 } };
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: 3.0 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: 1.0 }), conditions)).toBe(false);
    expect(matchesAnyCondition(createOrder({ side: 'SELL', pctChange: 10.0 }), conditions)).toBe(false);
  });

  it('matches pctChangeSell for SELL orders (negative)', () => {
    const conditions: MonitorConditions = { ...allDisabled, pctChangeSell: { enabled: true, threshold: 2.0 } };
    expect(matchesAnyCondition(createOrder({ side: 'SELL', pctChange: -3.0 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ side: 'SELL', pctChange: -1.0 }), conditions)).toBe(false);
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: -5.0 }), conditions)).toBe(false);
  });

  it('matches pctChangeSellUp for SELL orders (positive)', () => {
    const conditions: MonitorConditions = { ...allDisabled, pctChangeSellUp: { enabled: true, threshold: 2.0 } };
    expect(matchesAnyCondition(createOrder({ side: 'SELL', pctChange: 3.0 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ side: 'SELL', pctChange: 1.0 }), conditions)).toBe(false);
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: 10.0 }), conditions)).toBe(false);
  });

  it('matches pctChangeBuyDown for BUY orders (negative)', () => {
    const conditions: MonitorConditions = { ...allDisabled, pctChangeBuyDown: { enabled: true, threshold: 2.0 } };
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: -3.0 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: -1.0 }), conditions)).toBe(false);
    expect(matchesAnyCondition(createOrder({ side: 'SELL', pctChange: -10.0 }), conditions)).toBe(false);
  });

  it('matches qtyAdvRatio', () => {
    const conditions: MonitorConditions = { ...allDisabled, qtyAdvRatio: { enabled: true, threshold: 2.0 } };
    expect(matchesAnyCondition(createOrder({ quantity: 1000, adv5d: 20000 }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ quantity: 100, adv5d: 20000 }), conditions)).toBe(false);
  });

  it('matches oddLot (isOddLot === true)', () => {
    const conditions: MonitorConditions = { ...allDisabled, oddLot: { enabled: true, value: true } };
    expect(matchesAnyCondition(createOrder({ isOddLot: true }), conditions)).toBe(true);
    expect(matchesAnyCondition(createOrder({ isOddLot: false }), conditions)).toBe(false);
  });

  it('returns false when order has null values for the condition field', () => {
    const conditions: MonitorConditions = { ...allDisabled, pctChangeBuy: { enabled: true, threshold: 1.0 } };
    expect(matchesAnyCondition(createOrder({ side: 'BUY', pctChange: null }), conditions)).toBe(false);
  });
});

describe('getOrderFlags', () => {
  const allEnabled = {
    dollarValueLow: { enabled: true, threshold: 100000 },
    dollarValueHigh: { enabled: true, threshold: 49000000 },
    pctChangeBuy: { enabled: true, threshold: 4.5 },
    pctChangeSell: { enabled: true, threshold: 4.5 },
    pctChangeSellUp: { enabled: true, threshold: 4.5 },
    pctChangeBuyDown: { enabled: true, threshold: 4.5 },
    qtyAdvRatio: { enabled: true, threshold: 5 },
    oddLot: { enabled: true, value: true },
    lazy: { enabled: true, value: true },
  };

  it('returns flags for all matched conditions', () => {
    const order = createOrder({
      dollarValueUsd: 50000,
      pctChange: 0,
      adv5d: 1000000,
      isOddLot: true,
    });
    const flags = getOrderFlags(order, allEnabled);
    expect(flags.length).toBeGreaterThanOrEqual(2);
    expect(flags.some(f => f.label.includes('$Value'))).toBe(true);
    expect(flags.some(f => f.label.includes('Odd Lot'))).toBe(true);
  });

  it('returns %Chg flag labels for the new sell-up and buy-down conditions', () => {
    const sellUp = getOrderFlags(
      createOrder({ side: 'SELL', pctChange: 5.25, adv5d: 1000000, dollarValueUsd: 500000 }),
      { ...allEnabled, dollarValueLow: { enabled: false, threshold: 100000 }, oddLot: { enabled: false, value: true } },
    );
    expect(sellUp.some(f => f.label === '%Chg 5.25%')).toBe(true);

    const buyDown = getOrderFlags(
      createOrder({ side: 'BUY', pctChange: -5.25, adv5d: 1000000, dollarValueUsd: 500000 }),
      { ...allEnabled, dollarValueLow: { enabled: false, threshold: 100000 }, oddLot: { enabled: false, value: true } },
    );
    expect(buyDown.some(f => f.label === '%Chg -5.25%')).toBe(true);
  });

  it('includes missing-field flags so flag sorting and health stay consistent', () => {
    const order = createOrder({ dollarValueUsd: 500000, pctChange: null, adv5d: null });
    const flags = getOrderFlags(order, {
      ...allEnabled,
      dollarValueLow: { enabled: false, threshold: 100000 },
      oddLot: { enabled: false, value: true },
    });
    expect(flags.map(f => f.label)).toEqual(['Missing %Change', 'Missing ADV 5D']);
    expect(flags[0].title).toContain('%Change');
  });

  it('returns empty array when no condition matches', () => {
    const order = createOrder({
      dollarValueUsd: 500000,
      pctChange: 0,
      adv5d: 1000000,
      isOddLot: false,
    });
    const flags = getOrderFlags(order, {
      ...allEnabled,
      dollarValueLow: { enabled: false, threshold: 100000 },
      oddLot: { enabled: false, value: true },
    });
    expect(flags.length).toBe(0);
  });
});

describe('CONDITION_DEFS', () => {
  it('has 8 condition definitions', () => {
    expect(CONDITION_DEFS).toHaveLength(8);
  });

  it('orders definitions for MonitorBoard Active conditions', () => {
    expect(CONDITION_DEFS.map(d => d.id)).toEqual([
      'dollarValueHigh',
      'qtyAdvRatio',
      'oddLot',
      'pctChangeBuy',
      'pctChangeSell',
      'pctChangeSellUp',
      'pctChangeBuyDown',
      'dollarValueLow',
    ]);
  });

  it('includes %Chg > (Sell) and %Chg < − (Buy) with 4.5% defaults enabled', () => {
    const sellUp = CONDITION_DEFS.find(d => d.id === 'pctChangeSellUp');
    const buyDown = CONDITION_DEFS.find(d => d.id === 'pctChangeBuyDown');
    expect(sellUp?.groupLabel(4.5)).toBe('%Chg > 4.5% (Sell)');
    expect(buyDown?.groupLabel(4.5)).toBe('%Chg < \u22124.5% (Buy)');
    expect(DEFAULT_CONDITIONS.pctChangeSellUp).toEqual({ enabled: true, threshold: 4.5 });
    expect(DEFAULT_CONDITIONS.pctChangeBuyDown).toEqual({ enabled: true, threshold: 4.5 });
    expect(sellUp?.color).toBe('text-emerald-700');
    expect(sellUp?.bgColor).toBe('bg-emerald-100');
    expect(buyDown?.color).toBe('text-emerald-700');
    expect(buyDown?.bgColor).toBe('bg-emerald-100');
  });

  it('each definition has required fields', () => {
    for (const def of CONDITION_DEFS) {
      expect(def.id).toBeTruthy();
      expect(def.label).toBeTruthy();
      expect(typeof def.test).toBe('function');
      expect(typeof def.groupLabel).toBe('function');
    }
  });

  it('oddLot is the only boolean condition', () => {
    const boolDefs = CONDITION_DEFS.filter(d => d.isBool);
    expect(boolDefs).toHaveLength(1);
    expect(boolDefs[0].id).toBe('oddLot');
  });
});
