import { describe, it, expect } from 'vitest';
import { partitionMonitorOrders } from './monitor-alerts';
import { type MonitorConditions } from './monitor-conditions';
import type { Order, Route } from '@execution/types';

const DISABLED_CONDITIONS: MonitorConditions = {
  dollarValueHigh: { enabled: false, threshold: 49000000 },
  qtyAdvRatio: { enabled: false, threshold: 5 },
  oddLot: { enabled: false, value: true },
  pctChangeBuy: { enabled: false, threshold: 4.5 },
  pctChangeSell: { enabled: false, threshold: 4.5 },
  pctChangeSellUp: { enabled: false, threshold: 4.5 },
  pctChangeBuyDown: { enabled: false, threshold: 4.5 },
  dollarValueLow: { enabled: false, threshold: 10000 },
  lazy: { enabled: false, value: true },
};

const makeOrder = (overrides: Partial<Order>): Order => ({
  id: 'O1',
  status: 'WORKING',
  quantity: 1000,
  filledQuantity: 0,
  remainingQuantity: 1000,
  dollarValueUsd: null,
  pctChange: null,
  adv5d: null,
  isOddLot: false,
  ...overrides,
} as Order);

const makeRoute = (overrides: Partial<Route>): Route => ({
  sequence: 1,
  status: 'WORKING',
  working: 0,
  ...overrides,
} as Route);

describe('partitionMonitorOrders', () => {
  it('隐藏 COMPLETED/SUSPENDED 并去重统计 Critical/Lazy/条件命中', () => {
    const orders = [
      makeOrder({ id: '1', status: 'REJECTED' }),
      makeOrder({ id: '2', status: 'WORKING', quantity: 1000, remainingQuantity: 1000 }),
      makeOrder({ id: '3', status: 'WORKING', dollarValueUsd: 5000 }),
      makeOrder({ id: '4', status: 'COMPLETED' }),
      makeOrder({ id: '5', status: 'SUSPENDED' }),
    ];
    const routes = [makeRoute({ sequence: 2, status: 'WORKING', working: 400 })];
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      lazy: { enabled: true, value: true },
      dollarValueLow: { enabled: true, threshold: 10000 },
    };

    const result = partitionMonitorOrders(orders, routes, conditions);

    expect(result.visibleOrders.map((o) => o.id)).toEqual(['1', '2', '3']);
    expect(result.criticalOrders.map((o) => o.id)).toEqual(['1']);
    expect(result.lazyOrders.map((o) => o.id)).toEqual(['1', '2', '3']);
    expect(result.conditionOrders.map((o) => o.id)).toEqual(['3']);
    // 去重后：1 (critical/lazy) + 2 (lazy) + 3 (lazy/condition)
    expect(result.alertCount).toBe(3);
  });

  it('关闭 Lazy 条件时只统计 Critical 与条件命中', () => {
    const orders = [makeOrder({ id: '1', status: 'REJECTED' }), makeOrder({ id: '2' })];
    const result = partitionMonitorOrders(orders, [], DISABLED_CONDITIONS);
    expect(result.alertCount).toBe(1);
  });
});
