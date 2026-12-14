import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ExecutionBriefView } from '../components/brief/ExecutionBriefView';
import { DEFAULT_UNIFIED_FILTERS } from '../lib/unified-filters';
import type { CostViewUnifiedFilters, ExecutionBriefPayload } from '../types';

vi.mock('../services/api', () => ({
  fetchDataFreshness: vi.fn(),
  fetchExecutionBrief: vi.fn(),
}));

import { fetchDataFreshness, fetchExecutionBrief } from '../services/api';

const mockFetchBrief = vi.mocked(fetchExecutionBrief);
const mockFetchFreshness = vi.mocked(fetchDataFreshness);

const block = {
  orders: 2,
  route_count: 3,
  order_shares: 2500,
  fill_shares: 900,
  currency: 'USD',
  order_notional_usd: 220000,
  fill_notional_usd: 90000,
  unfilled_notional_usd: 130000,
  order_notional_local: 220000,
  fill_notional_local: 90000,
  unfilled_notional_local: 130000,
  completion: 0.36,
  arrival_cost_bps: -11.5,
  wagner_is_bps: -18.0,
  pnl_vwap: -7.5,
  opportunity_cost_usd: -60,
  opportunity_cost_local: -60,
  delay_cost_usd: -25,
  trading_cost_usd: -38,
};

const brief: ExecutionBriefPayload = {
  spec_version: '2026.11.27',
  generated_at: '2026-11-27T08:00:00',
  source: 'formal',
  data_status: 'ok',
  period: {
    start_date: '20261126', end_date: '20261126',
    preset: 'day', label: '最近数据日', as_of_date: '20261126',
    reference_date: '20261126', data_as_of: '20261126',
  },
  resolution: {
    requested: {
      last: 'day', start_date: null, end_date: null,
      trade_date: null, source: 'auto', markets: ['US'],
    },
    resolved: {
      preset: 'day', label: '最近数据日',
      start_date: '20261126', end_date: '20261126', trade_date: '20261126',
    },
    source: 'formal',
    reason: 'formal_has_target_date',
    market_today: '20261127',
    non_trading_day: false,
  },
  available_range: null,
  stale_minutes: null,
  filters: { trader: [], ticker: [], exchange: [], side: [], strategy_type: [], algo: [], broker: [] },
  coverage: {
    orders: 2, symbols: 2, traders: 1, exchanges: ['US'], route_count: 3,
    currencies: ['USD'],
    fill_notional_usd: 90000, order_notional_usd: 220000,
    fill_notional_local: 90000, order_notional_local: 220000,
    fx_missing_orders: 0, order_notional_unpriced_orders: 0, unpriced_routes: 0,
  },
  overview: { ...block, zero_fill_orders: 1 },
  sides: {
    buy: block,
    sell: { ...block, orders: 0, completion: null, arrival_cost_bps: null },
    other: { ...block, orders: 0 },
    mixed_orders: 0,
  },
  completion_buckets: [
    { key: 'overfill', label: '超成交（数据矛盾）', orders: 0, order_shares: 0, fill_shares: 0,
      currency: 'USD', order_notional_usd: 0, order_notional_local: 0,
      route_count: 0, completion: null, share_of_orders: 0, share_of_routes: 0, share_of_notional: 0 },
    { key: 'zero', label: '零成交', orders: 1, order_shares: 1000, fill_shares: 0,
      currency: 'USD', order_notional_usd: 100000, order_notional_local: 100000,
      route_count: 1, completion: 0, share_of_orders: 0.5, share_of_routes: 1 / 3, share_of_notional: 0.45 },
    { key: 'partial', label: '部分成交', orders: 1, order_shares: 1500, fill_shares: 900,
      currency: 'USD', order_notional_usd: 120000, order_notional_local: 120000,
      route_count: 2, completion: 0.6, share_of_orders: 0.5, share_of_routes: 2 / 3, share_of_notional: 0.55 },
    { key: 'complete', label: '完全成交', orders: 0, order_shares: 0, fill_shares: 0,
      currency: 'USD', order_notional_usd: 0, order_notional_local: 0,
      route_count: 0, completion: null, share_of_orders: 0, share_of_routes: 0, share_of_notional: 0 },
  ],
  route_stats: {
    available: true,
    overview: { ...block, route_count: 3 },
    sides: {
      buy: { ...block, route_count: 2 },
      sell: { ...block, orders: 0, route_count: 1 },
      other: { ...block, orders: 0, route_count: 0 },
      mixed_orders: 0,
    },
    completion_buckets: [
      { key: 'overfill', label: '超成交（数据矛盾）', orders: 0, order_shares: 0,
        fill_shares: 0, currency: 'USD', order_notional_usd: 0, order_notional_local: 0,
        route_count: 0, completion: null, share_of_orders: 0, share_of_routes: 0, share_of_notional: 0 },
      { key: 'zero', label: '零成交', orders: 1, order_shares: 1000, fill_shares: 0,
        currency: 'USD', order_notional_usd: 100000, order_notional_local: 100000,
        route_count: 1, completion: 0, share_of_orders: 1 / 3, share_of_routes: 1 / 3, share_of_notional: 0.45 },
      { key: 'partial', label: '部分成交', orders: 1, order_shares: 1500, fill_shares: 900,
        currency: 'USD', order_notional_usd: 120000, order_notional_local: 120000,
        route_count: 2, completion: 0.6, share_of_orders: 2 / 3, share_of_routes: 2 / 3, share_of_notional: 0.55 },
      { key: 'complete', label: '完全成交', orders: 0, order_shares: 0, fill_shares: 0,
        currency: 'USD', order_notional_usd: 0, order_notional_local: 0,
        route_count: 0, completion: null, share_of_orders: 0, share_of_routes: 0, share_of_notional: 0 },
    ],
    algo_mix: [
      { key: 'vwap', label: 'vwap', orders: 2, route_count: 3, currency: 'USD',
        order_notional_usd: 220000, fill_notional_usd: 90000,
        order_notional_local: 220000, fill_notional_local: 90000,
        completion: 0.36, arrival_cost_bps: -11.5, wagner_is_bps: -18,
        opportunity_cost_usd: -60, opportunity_cost_local: -60,
        share_of_orders: 1, share_of_routes: 1 },
    ],
    broker_mix: [
      { key: 'BROKER_A', label: 'BROKER_A', orders: 2, route_count: 3, currency: 'USD',
        order_notional_usd: 220000, fill_notional_usd: 90000,
        order_notional_local: 220000, fill_notional_local: 90000,
        completion: 0.36, arrival_cost_bps: -11.5, wagner_is_bps: -18,
        opportunity_cost_usd: -60, opportunity_cost_local: -60,
        share_of_orders: 1, share_of_routes: 1 },
    ],
    top_traders: [
      { key: 'HRCHEN', label: 'HRCHEN', orders: 2, route_count: 3, currency: 'USD',
        order_notional_usd: 220000, fill_notional_usd: 90000,
        order_notional_local: 220000, fill_notional_local: 90000,
        completion: 0.36, arrival_cost_bps: -11.5, wagner_is_bps: -18,
        opportunity_cost_usd: -60, opportunity_cost_local: -60,
        share_of_orders: 1, share_of_routes: 1 },
    ],
  },
  algo_mix: [
    { key: 'vwap', label: 'vwap', orders: 2, route_count: 3, currency: 'USD',
      order_notional_usd: 220000, fill_notional_usd: 90000,
      order_notional_local: 220000, fill_notional_local: 90000,
      completion: 0.36, arrival_cost_bps: -11.5, wagner_is_bps: -18,
      opportunity_cost_usd: -60, opportunity_cost_local: -60, share_of_orders: 1, share_of_routes: 1 },
  ],
  broker_mix: [
    { key: 'BROKER_A', label: 'BROKER_A', orders: 2, route_count: 3, currency: 'USD',
      order_notional_usd: 220000, fill_notional_usd: 90000,
      order_notional_local: 220000, fill_notional_local: 90000,
      completion: 0.36, arrival_cost_bps: -11.5, wagner_is_bps: -18,
      opportunity_cost_usd: -60, opportunity_cost_local: -60, share_of_orders: 1, share_of_routes: 1 },
  ],
  top_traders: [
    { key: 'HRCHEN', label: 'HRCHEN', orders: 2, route_count: 3, currency: 'USD',
      order_notional_usd: 220000, fill_notional_usd: 90000,
      order_notional_local: 220000, fill_notional_local: 90000,
      completion: 0.36, arrival_cost_bps: -11.5, wagner_is_bps: -18,
      opportunity_cost_usd: -60, opportunity_cost_local: -60, share_of_orders: 1, share_of_routes: 1 },
  ],
  top_orders: {
    by_arrival: [{
      order_id: 'O1', order_as_of_date: '20261126', ticker: 'AAPL US Equity',
      exchange: 'US', side: 'BUY', strategy_type: 'VWAP', algo: 'vwap', broker: 'BROKER_A',
      trader_name: 'HRCHEN', route_count: 2, order_shares: 1500, fill_shares: 900,
      completion: 0.6, vwap: null, arrival_cost_bps: -12, wagner_is_bps: -20,
      pnl_vwap: -8, currency: 'USD',
      order_notional_usd: 120000, fill_notional_usd: 90000,
      order_notional_local: 120000, fill_notional_local: 90000,
      unfilled_shares: 600, unfilled_notional_usd: 30000, unfilled_notional_local: 30000,
      opportunity_cost_usd: -20, opportunity_cost_local: -20,
    }],
    by_unfilled: [{
      order_id: 'O2', order_as_of_date: '20261126', ticker: 'MSFT US Equity',
      exchange: 'US', side: 'SELL', strategy_type: 'VWAP', algo: 'vwap', broker: 'BROKER_A',
      trader_name: 'HRCHEN', route_count: 1, order_shares: 1000, fill_shares: 0,
      completion: 0, vwap: null, arrival_cost_bps: null, wagner_is_bps: null,
      pnl_vwap: null, currency: 'USD',
      order_notional_usd: 100000, fill_notional_usd: 0,
      order_notional_local: 100000, fill_notional_local: 0,
      unfilled_shares: 1000, unfilled_notional_usd: 100000, unfilled_notional_local: 100000,
      opportunity_cost_usd: -40, opportunity_cost_local: -40,
    }],
    by_opportunity: [],
  },
  anomaly: {
    orders_total: 1, critical: 1, warning: 0, rule_orders: 1, quality_orders: 0,
    by_rule: [{ key: 'fill_pct', label: 'Fill Rate', count: 1, critical: 1 }],
    top_orders: [{
      order_id: 'O2', order_as_of_date: '20261126', ticker: 'MSFT US Equity',
      side: 'BUY', severity: 'critical',
      reasons: [{ key: 'fill_pct', label: 'Fill Rate', severity: 'critical', value: 190.0461, unit: 'percent' }],
    }],
    scope: 'order-level', note: '订单级口径',
  },
  data_availability: [
    { key: 'portfolio', label: '组合 / 账户维度', status: 'unavailable', reason: '无 Portfolio 列' },
    { key: 'fx', label: 'USD 换算', status: 'partial', reason: '非 USD 缺汇率时不计入' },
  ],
  notes: ['成本符号：负 = 不利。'],
};

/** 渲染视图：筛选由模块级共用面板提供，测试直接注入统一筛选态 */
function renderView(overrides: Partial<CostViewUnifiedFilters> = {}) {
  return render(
    <ExecutionBriefView filters={{ ...DEFAULT_UNIFIED_FILTERS, ...overrides }} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchBrief.mockResolvedValue(brief);
  mockFetchFreshness.mockResolvedValue({
    latest_date: '20261127',
    lag_business_days: 0,
    status: 'ok',
    thresholds: { warn: 1, fail: 3 },
    checked_at: '2026-11-30T21:00:00',
  });
});

describe('ExecutionBriefView', () => {
  it('渲染 KPI、买卖拆分、完成分桶与数据缺口', async () => {
    renderView();

    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());
    expect(screen.getAllByText('委托金额（USD / 本币）').length).toBeGreaterThan(0);
    expect(screen.getByText('买卖拆分')).toBeInTheDocument();
    expect(screen.getByText('完成状态分桶')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '订单级' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Route 级' })).toBeInTheDocument();
    expect(screen.getAllByText('零成交').length).toBeGreaterThan(0);
    // 命中规则数值统一 2 位小数（后端 round(..., 2) + 前端 toFixed(2) 补尾零）
    expect(screen.getByText(/Fill Rate 190\.05percent/)).toBeInTheDocument();
    expect(screen.getByText('组合 / 账户维度')).toBeInTheDocument();
    expect(screen.getByText('未覆盖')).toBeInTheDocument();
    // Overview 退役后，数据就绪标识并入 Brief 头部
    expect(screen.getByText('数据新鲜度')).toBeInTheDocument();
    expect(screen.getByText(/最新 2026-11-27/)).toBeInTheDocument();
    expect(mockFetchFreshness).toHaveBeenCalled();
    expect(mockFetchBrief).toHaveBeenCalledWith(
      expect.objectContaining({ preset: 'day' }),
    );
  });

  it('统一筛选态的预设与维度按单数契约传给接口', async () => {
    renderView({ preset: 'week', traders: ['HRCHEN'], sides: ['BUY'] });

    await waitFor(() => expect(mockFetchBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        preset: 'week', trader: ['HRCHEN'], side: ['BUY'], topN: 10,
      }),
    ));
  });

  it('自定义区间按显式起止日期下发', async () => {
    renderView({ preset: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' });

    await waitFor(() => expect(mockFetchBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        preset: 'custom', startDate: '2026-11-01', endDate: '2026-11-30',
      }),
    ));
  });

  it('自定义期间缺日期时不发请求并提示', async () => {
    renderView({ preset: 'custom', startDate: '', endDate: '' });

    await waitFor(() => expect(screen.getByText('筛选条件不完整')).toBeInTheDocument());
    expect(mockFetchBrief).not.toHaveBeenCalled();
  });

  it('起始日期晚于截止日期时提示且不发请求', async () => {
    renderView({ preset: 'custom', startDate: '2026-11-30', endDate: '2026-11-01' });

    await waitFor(() => expect(screen.getByText('筛选条件不完整')).toBeInTheDocument());
    expect(mockFetchBrief).not.toHaveBeenCalled();
  });

  it('参数未变时点击刷新仍会重新取数', async () => {
    renderView();
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());
    const callsBefore = mockFetchBrief.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => expect(mockFetchBrief.mock.calls.length).toBe(callsBefore + 1));
  });

  it('统计面板在订单级与 Route 级间切换，不重复渲染两套面板', async () => {
    renderView();
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    // 订单占比与 Route 占比两列同时展示
    expect(screen.getAllByText('订单占比').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Route 占比').length).toBeGreaterThan(0);
    expect(screen.getByText(/按订单汇总/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Route 级' }));

    await waitFor(() => expect(screen.getByText(/按 route 逐行统计/)).toBeInTheDocument());
    expect(screen.getAllByText('订单占比').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Route 占比').length).toBeGreaterThan(0);
    // 同一组面板只渲染一次
    expect(screen.getByText('买卖拆分')).toBeInTheDocument();
  });

  it('Route 级不可用时禁用切换并回落订单级', async () => {
    mockFetchBrief.mockResolvedValue({
      ...brief,
      route_stats: { available: false, reason: '盘中临时口径没有逐 route 明细' },
    });
    renderView();
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: 'Route 级' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '订单级' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/没有逐 route 明细/)).toBeInTheDocument();
  });

  it('页面只保留一个手动操作入口：包头「刷新」', async () => {
    renderView();
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: '刷新' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '生成简报' })).not.toBeInTheDocument();
    expect(screen.getByText(/筛选条件变更后自动重新生成/)).toBeInTheDocument();
  });
});

describe('ExecutionBriefView 自动刷新', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  /** fake timers 下 waitFor 会按真实定时器轮询而卡住，改用微任务批次落地 */
  async function flushAsync(): Promise<void> {
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
  }

  it('默认启用 1 分钟自动检查，并显示就绪状态', async () => {
    renderView();
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: '1 分钟' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/每 1 分钟/)).toBeInTheDocument();
    expect(screen.getByText(/已就绪/)).toBeInTheDocument();
  });

  it('到点只探测新鲜度，数据日未变时不重查简报', async () => {
    vi.useFakeTimers();
    try {
      renderView();
      await flushAsync();
      const briefCalls = mockFetchBrief.mock.calls.length;
      const freshnessCalls = mockFetchFreshness.mock.calls.length;

      await act(async () => { vi.advanceTimersByTime(60000); });
      await flushAsync();

      expect(mockFetchFreshness.mock.calls.length).toBe(freshnessCalls + 1);
      expect(mockFetchBrief.mock.calls.length).toBe(briefCalls);
      expect(screen.getByText(/数据无新版本/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('数据日变化时自动重查简报', async () => {
    vi.useFakeTimers();
    try {
      renderView();
      await flushAsync();
      const briefCalls = mockFetchBrief.mock.calls.length;

      mockFetchFreshness.mockResolvedValueOnce({
        latest_date: '20261130', lag_business_days: 0, status: 'ok',
        thresholds: { warn: 1, fail: 3 }, checked_at: '2026-12-01T10:00:00',
      });

      await act(async () => { vi.advanceTimersByTime(60000); });
      await flushAsync();

      expect(mockFetchBrief.mock.calls.length).toBe(briefCalls + 1);
      expect(screen.getByText(/检测到新数据/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('切到关闭后不再探测', async () => {
    vi.useFakeTimers();
    try {
      renderView();
      await flushAsync();
      fireEvent.click(screen.getByRole('button', { name: '关闭' }));
      await flushAsync();
      const briefCalls = mockFetchBrief.mock.calls.length;
      const freshnessCalls = mockFetchFreshness.mock.calls.length;

      await act(async () => { vi.advanceTimersByTime(180000); });
      await flushAsync();

      expect(mockFetchFreshness.mock.calls.length).toBe(freshnessCalls);
      expect(mockFetchBrief.mock.calls.length).toBe(briefCalls);
      expect(screen.getByText(/已关闭/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('大区间只提示新数据，不自动重查', async () => {
    vi.useFakeTimers();
    try {
      renderView({ preset: 'month' });
      await flushAsync();
      const briefCalls = mockFetchBrief.mock.calls.length;

      mockFetchFreshness.mockResolvedValueOnce({
        latest_date: '20261130', lag_business_days: 0, status: 'ok',
        thresholds: { warn: 1, fail: 3 }, checked_at: '2026-12-01T10:00:00',
      });
      await act(async () => { vi.advanceTimersByTime(60000); });
      await flushAsync();

      expect(mockFetchBrief.mock.calls.length).toBe(briefCalls);
      expect(screen.getByText(/大区间请手动刷新/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
