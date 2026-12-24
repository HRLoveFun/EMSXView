import { describe, it, expect } from 'vitest';
import { partitionMonitorOrders, getMissingMonitorFields } from './monitor-alerts';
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

const makeOrder = (overrides: Partial<Order> = {}): Order => ({
  id: 'O1',
  symbol: 'AAPL US Equity',
  side: 'BUY',
  status: 'WORKING',
  orderType: 'LIMIT',
  quantity: 1000,
  filledQuantity: 0,
  remainingQuantity: 1000,
  price: 150,
  timeInForce: 'DAY',
  account: 'ACC1',
  portfolio: 'PORT1',
  trader: 'TRADER1',
  exchange: 'US',
  currency: 'USD',
  createdAt: '2026-12-23T09:30:00',
  updatedAt: '2026-12-23T09:30:00',
  customNote1: '',
  customNote2: '',
  customNote3: '',
  customNote4: '',
  customNote5: '',
  traderNotes: '',
  execInstruction: '',
  avgPrice: 149.5,
  percentRemain: 100,
  percentFilled: 0,
  pctChange: null,
  strategyType: '',
  strategyPartRate: null,
  strategyStyle: '',
  strategyStartTime: '',
  strategyEndTime: '',
  broker: '',
  adv5d: null,
  dollarValueUsd: null,
  fxRate: 1,
  arrivalPrice: null,
  lastPrice: null,
  dayAvgPrice: null,
  mktVwap: null,
  isOddLot: false,
  ...overrides,
});

const makeRoute = (overrides: Partial<Route> = {}): Route => ({
  id: 'O1.1',
  routeId: 1,
  sequence: 1,
  status: 'WORKING',
  broker: 'GS',
  amount: 1000,
  filled: 0,
  working: 1000,
  remainBalance: 1000,
  avgPrice: null,
  limitPrice: null,
  stopPrice: null,
  lastPrice: null,
  lastShares: null,
  dayAvgPrice: null,
  dayFill: 0,
  orderType: 'LIMIT',
  tif: 'DAY',
  handInstruction: '',
  execInstruction: '',
  notes: '',
  strategyType: '',
  strategyStyle: '',
  strategyPartRate1: null,
  strategyPartRate2: null,
  strategyStartTime: '',
  strategyEndTime: '',
  exchangeDestination: '',
  executeBroker: '',
  isManualRoute: 0,
  routeRefId: '',
  currencyPair: '',
  urgencyLevel: '',
  routeCreateDate: '',
  routeCreateTime: '',
  lastFillDate: '',
  lastFillTime: '',
  timeStamp: '',
  routeLastUpdateTime: '',
  fillId: 0,
  percentRemain: null,
  reasonCode: '',
  reasonDesc: '',
  brokerStatus: '',
  settleAmount: null,
  settleDate: '',
  commRate: null,
  brokerComm: null,
  userCommRate: null,
  userFees: null,
  miscFees: null,
  userNetMoney: null,
  principal: null,
  routePrice: null,
  ticker: 'AAPL US Equity',
  side: 'BUY',
  portfolio: 'PORT1',
  trader: 'TRADER1',
  traderUuid: 0,
  currency: 'USD',
  exchange: 'US',
  ...overrides,
});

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

  it('识别核心行情字段缺失的订单（如 LYC AU），与订单告警计数分离', () => {
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      dollarValueHigh: { enabled: true, threshold: 49_000_000 },
      dollarValueLow: { enabled: true, threshold: 10_000 },
      pctChangeBuy: { enabled: true, threshold: 4.5 },
      pctChangeSell: { enabled: true, threshold: 4.5 },
    };
    const lyc = makeOrder({
      id: '5091590',
      symbol: 'LYC AU Equity',
      status: 'WORKING',
      currency: 'AUD',
      exchange: 'AU',
      fxRate: null,
      dollarValueUsd: null,
      pctChange: null,
      adv5d: 7_645_121.4,
      remainingQuantity: 14_522,
    });

    expect(getMissingMonitorFields(lyc, conditions)).toEqual(['$Value', 'FX Rate', '%Change']);

    const result = partitionMonitorOrders([lyc], [], conditions);
    expect(result.conditionOrders).toEqual([]);
    expect(result.incompleteOrders.map((item) => item.order.id)).toEqual(['5091590']);
    expect(result.missingFieldsByOrderId.get('5091590')).toEqual(['$Value', 'FX Rate', '%Change']);
    expect(result.incompleteFieldCounts).toEqual([
      { field: '$Value', count: 1 },
      { field: 'FX Rate', count: 1 },
      { field: '%Change', count: 1 },
    ]);
    // 数据质量提示不再计入订单告警计数
    expect(result.alertCount).toBe(0);
  });

  it('仅缺 ADV 5D / Odd Lot 归为辅助条件缺口，不进入 Data Incomplete 与告警计数', () => {
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      dollarValueLow: { enabled: true, threshold: 10_000 },
      qtyAdvRatio: { enabled: true, threshold: 5 },
    };
    const order = makeOrder({
      id: '5091584',
      symbol: 'APAT IN Equity',
      currency: 'INR',
      fxRate: 0.0107,
      dollarValueUsd: 313_839,
      pctChange: -0.54,
      adv5d: null,
      isOddLot: false,
    });
    const result = partitionMonitorOrders([order], [], conditions);
    expect(result.incompleteOrders).toEqual([]);
    expect(result.incompleteFieldCounts).toEqual([]);
    expect(result.auxiliaryMissingOrders.map((item) => item.order.id)).toEqual(['5091584']);
    expect(result.auxiliaryFieldCounts).toEqual([{ field: 'ADV 5D', count: 1 }]);
    expect(result.missingFieldsByOrderId.get('5091584')).toEqual(['ADV 5D']);
    expect(result.alertCount).toBe(0);
  });

  it('条件输入齐全时不标记为数据不完整', () => {
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      dollarValueLow: { enabled: true, threshold: 10_000 },
      pctChangeBuy: { enabled: true, threshold: 4.5 },
      qtyAdvRatio: { enabled: true, threshold: 5 },
    };
    const order = makeOrder({
      currency: 'AUD',
      fxRate: 0.65,
      dollarValueUsd: 500_000,
      pctChange: 0.5,
      adv5d: 1_000_000,
      isOddLot: false,
    });
    expect(getMissingMonitorFields(order, conditions)).toEqual([]);
    expect(partitionMonitorOrders([order], [], conditions).incompleteOrders).toEqual([]);
  });

  it('%Change 缺失只检查当前订单方向已启用的条件', () => {
    const buyOnly: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      pctChangeBuy: { enabled: true, threshold: 4.5 },
    };
    expect(getMissingMonitorFields(makeOrder({ side: 'SELL', pctChange: null }), buyOnly)).toEqual([]);
    expect(getMissingMonitorFields(makeOrder({ side: 'BUY', pctChange: null }), buyOnly)).toEqual(['%Change']);

    const sellOnly: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      pctChangeSellUp: { enabled: true, threshold: 4.5 },
    };
    expect(getMissingMonitorFields(makeOrder({ side: 'BUY', pctChange: null }), sellOnly)).toEqual([]);
    expect(getMissingMonitorFields(makeOrder({ side: 'SELL', pctChange: null }), sellOnly)).toEqual(['%Change']);
  });

  it('未启用任何条件时不报缺失字段', () => {
    const order = makeOrder({
      currency: 'AUD',
      fxRate: null,
      dollarValueUsd: null,
      pctChange: null,
      adv5d: 0,
      isOddLot: null,
    });
    expect(getMissingMonitorFields(order, DISABLED_CONDITIONS)).toEqual([]);
  });

  it('区分非 USD FX 缺失与 USD 订单', () => {
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      dollarValueLow: { enabled: true, threshold: 10_000 },
    };
    expect(getMissingMonitorFields(
      makeOrder({ currency: 'USD', fxRate: null, dollarValueUsd: null }),
      conditions,
    )).toEqual(['$Value']);
    expect(getMissingMonitorFields(
      makeOrder({ currency: 'AUD', fxRate: null, dollarValueUsd: null }),
      conditions,
    )).toEqual(['$Value', 'FX Rate']);
  });

  it('ADV 5D 非正数或 Odd Lot 未知时视为缺失', () => {
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      qtyAdvRatio: { enabled: true, threshold: 5 },
      oddLot: { enabled: true, value: true },
    };
    expect(getMissingMonitorFields(makeOrder({ adv5d: 0, isOddLot: null }), conditions)).toEqual(['ADV 5D', 'Odd Lot']);
    expect(getMissingMonitorFields(makeOrder({ adv5d: -1, isOddLot: null }), conditions)).toEqual(['ADV 5D', 'Odd Lot']);
    expect(getMissingMonitorFields(makeOrder({ adv5d: 1_000_000, isOddLot: false }), conditions)).toEqual([]);
  });

  it('终态订单不进入 incomplete，重复命中只计一次告警', () => {
    const conditions: MonitorConditions = {
      ...DISABLED_CONDITIONS,
      dollarValueLow: { enabled: true, threshold: 10_000 },
      qtyAdvRatio: { enabled: true, threshold: 5 },
    };
    const orders = [
      makeOrder({ id: '1', status: 'REJECTED', dollarValueUsd: null, adv5d: null }),
      makeOrder({ id: '2', status: 'COMPLETED', dollarValueUsd: null, adv5d: null }),
      makeOrder({ id: '3', status: 'SUSPENDED', dollarValueUsd: null, adv5d: null }),
    ];

    const result = partitionMonitorOrders(orders, [], conditions);

    expect(result.incompleteOrders.map((item) => item.order.id)).toEqual(['1']);
    expect(result.incompleteFieldCounts).toEqual([
      { field: '$Value', count: 1 },
    ]);
    expect(result.missingFieldsByOrderId.get('1')).toEqual(['$Value', 'ADV 5D']);
    // 终态过滤后仅 Critical 计入告警；Data Incomplete 为独立数据质量提示
    expect(result.alertCount).toBe(1);
  });
});
