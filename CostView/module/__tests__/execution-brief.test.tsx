import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ExecutionBriefView } from '../components/brief/ExecutionBriefView';
import type { ExecutionBriefPayload } from '../types';

vi.mock('../services/api', () => ({
  fetchDataFreshness: vi.fn(),
  fetchExecutionBrief: vi.fn(),
  fetchTraderFilterOptions: vi.fn(),
}));

import { fetchDataFreshness, fetchExecutionBrief, fetchTraderFilterOptions } from '../services/api';

const mockFetchBrief = vi.mocked(fetchExecutionBrief);
const mockFetchOptions = vi.mocked(fetchTraderFilterOptions);
const mockFetchFreshness = vi.mocked(fetchDataFreshness);

const block = {
  orders: 2,
  route_count: 3,
  order_shares: 2500,
  fill_shares: 900,
  order_notional_usd: 220000,
  fill_notional_usd: 90000,
  unfilled_notional_usd: 130000,
  completion: 0.36,
  arrival_cost_bps: -11.5,
  wagner_is_bps: -18.0,
  pnl_vwap: -7.5,
  opportunity_cost_usd: -60,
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
    fill_notional_usd: 90000, order_notional_usd: 220000,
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
    { key: 'complete', label: '完全成交', orders: 0, order_shares: 0, fill_shares: 0,
      order_notional_usd: 0, completion: null, share_of_orders: 0, share_of_notional: 0 },
    { key: 'overfill', label: '超成交（数据矛盾）', orders: 0, order_shares: 0, fill_shares: 0,
      order_notional_usd: 0, completion: null, share_of_orders: 0, share_of_notional: 0 },
    { key: 'partial', label: '部分成交', orders: 1, order_shares: 1500, fill_shares: 900,
      order_notional_usd: 120000, completion: 0.6, share_of_orders: 0.5, share_of_notional: 0.55 },
    { key: 'zero', label: '零成交', orders: 1, order_shares: 1000, fill_shares: 0,
      order_notional_usd: 100000, completion: 0, share_of_orders: 0.5, share_of_notional: 0.45 },
  ],
  strategy_mix: [
    { key: 'VWAP', label: 'VWAP', orders: 2, route_count: 3,
      order_notional_usd: 220000, fill_notional_usd: 90000, completion: 0.36,
      arrival_cost_bps: -11.5, wagner_is_bps: -18, opportunity_cost_usd: -60, share_of_orders: 1 },
  ],
  algo_mix: [
    { key: 'vwap', label: 'vwap', orders: 2, route_count: 3,
      order_notional_usd: 220000, fill_notional_usd: 90000, completion: 0.36,
      arrival_cost_bps: -11.5, wagner_is_bps: -18, opportunity_cost_usd: -60, share_of_orders: 1 },
  ],
  broker_mix: [
    { key: 'BROKER_A', label: 'BROKER_A', orders: 2, route_count: 3,
      order_notional_usd: 220000, fill_notional_usd: 90000, completion: 0.36,
      arrival_cost_bps: -11.5, wagner_is_bps: -18, opportunity_cost_usd: -60, share_of_orders: 1 },
  ],
  top_traders: [
    { key: 'HRCHEN', label: 'HRCHEN', orders: 2, route_count: 3,
      order_notional_usd: 220000, fill_notional_usd: 90000, completion: 0.36,
      arrival_cost_bps: -11.5, wagner_is_bps: -18, opportunity_cost_usd: -60, share_of_orders: 1 },
  ],
  top_orders: {
    by_arrival: [{
      order_id: 'O1', order_as_of_date: '20261126', ticker: 'AAPL US Equity',
      exchange: 'US', side: 'BUY', strategy_type: 'VWAP', algo: 'vwap', broker: 'BROKER_A',
      trader_name: 'HRCHEN', route_count: 2, order_shares: 1500, fill_shares: 900,
      completion: 0.6, vwap: null, arrival_cost_bps: -12, wagner_is_bps: -20,
      pnl_vwap: -8, order_notional_usd: 120000, fill_notional_usd: 90000,
      unfilled_shares: 600, unfilled_notional_usd: 30000, opportunity_cost_usd: -20,
    }],
    by_unfilled: [{
      order_id: 'O2', order_as_of_date: '20261126', ticker: 'MSFT US Equity',
      exchange: 'US', side: 'BUY', strategy_type: 'VWAP', algo: 'vwap', broker: 'BROKER_A',
      trader_name: 'HRCHEN', route_count: 1, order_shares: 1000, fill_shares: 0,
      completion: 0, vwap: null, arrival_cost_bps: null, wagner_is_bps: null,
      pnl_vwap: null, order_notional_usd: 100000, fill_notional_usd: 0,
      unfilled_shares: 1000, unfilled_notional_usd: 100000, opportunity_cost_usd: -40,
    }],
    by_opportunity: [],
  },
  anomaly: {
    orders_total: 1, critical: 1, warning: 0, rule_orders: 1, quality_orders: 0,
    by_rule: [{ key: 'fill_pct', label: 'Fill Rate', count: 1, critical: 1 }],
    top_orders: [{
      order_id: 'O2', order_as_of_date: '20261126', ticker: 'MSFT US Equity',
      side: 'BUY', severity: 'critical',
      reasons: [{ key: 'fill_pct', label: 'Fill Rate', severity: 'critical', value: 0, unit: 'percent' }],
    }],
    scope: 'order-level', note: '订单级口径',
  },
  data_availability: [
    { key: 'portfolio', label: '组合 / 账户维度', status: 'unavailable', reason: '无 Portfolio 列' },
    { key: 'fx', label: 'USD 换算', status: 'partial', reason: '非 USD 缺汇率时不计入' },
  ],
  notes: ['成本符号：负 = 不利。'],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchOptions.mockResolvedValue({
    traders: ['HRCHEN'], strategy_types: ['VWAP'], symbols: ['AAPL US Equity'],
    brokers: ['BROKER_A'], algos: ['vwap'], exchanges: ['US'],
  });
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
    render(<ExecutionBriefView />);

    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());
    expect(screen.getByText('委托金额（USD）')).toBeInTheDocument();
    expect(screen.getByText('买卖拆分')).toBeInTheDocument();
    expect(screen.getByText('完成状态分桶')).toBeInTheDocument();
    expect(screen.getByText('零成交')).toBeInTheDocument();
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

  it('相对期间切换只改草稿，点击生成后才按新预设取数', async () => {
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());
    const callsBefore = mockFetchBrief.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '每周' }));

    expect(screen.getByText('条件已修改，生成后生效')).toBeInTheDocument();
    expect(mockFetchBrief).toHaveBeenCalledTimes(callsBefore);

    fireEvent.click(screen.getByRole('button', { name: '生成简报' }));
    await waitFor(() => expect(mockFetchBrief).toHaveBeenLastCalledWith(
      expect.objectContaining({ preset: 'week' }),
    ));
  });

  it('维度筛选按单数契约传给接口，并集中展示在「已选」摘要条', async () => {
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '交易员' }));
    fireEvent.click(await screen.findByRole('option', { name: /HRCHEN/ }));

    // 标签不再挂在单个下拉框下方，而是汇总到筛选区底部的摘要条
    expect(screen.getByText('交易员：HRCHEN')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '移除 HRCHEN' })).not.toBeInTheDocument();
    expect(screen.getByText('条件已修改，生成后生效')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '生成简报' }));

    await waitFor(() => expect(mockFetchBrief).toHaveBeenLastCalledWith(
      expect.objectContaining({ trader: ['HRCHEN'] }),
    ));
    await waitFor(() => expect(screen.queryByText('条件已修改，生成后生效')).not.toBeInTheDocument());
  });

  it('切换相对期间并生成时一并下发当前维度筛选', async () => {
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '交易员' }));
    fireEvent.click(await screen.findByRole('option', { name: /HRCHEN/ }));
    fireEvent.click(screen.getByRole('button', { name: '每周' }));
    fireEvent.click(screen.getByRole('button', { name: '生成简报' }));

    await waitFor(() => expect(mockFetchBrief).toHaveBeenLastCalledWith(
      expect.objectContaining({ preset: 'week', trader: ['HRCHEN'] }),
    ));
    expect(screen.queryByText('条件已修改，生成后生效')).not.toBeInTheDocument();
  });

  it('条数变更在生成后同步生效，提示随之消失', async () => {
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Top 5' }));
    expect(screen.getByText('条件已修改，生成后生效')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '生成简报' }));

    await waitFor(() => expect(mockFetchBrief).toHaveBeenLastCalledWith(
      expect.objectContaining({ topN: 5 }),
    ));
    await waitFor(() => expect(screen.queryByText('条件已修改，生成后生效')).not.toBeInTheDocument());
  });

  it('参数未变时点击生成简报仍会重新取数', async () => {
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());
    const callsBefore = mockFetchBrief.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '生成简报' }));

    await waitFor(() => expect(mockFetchBrief.mock.calls.length).toBe(callsBefore + 1));
  });

  it('自定义期间缺日期时不发请求并提示', async () => {
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());
    const callsBefore = mockFetchBrief.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '自定义' }));
    fireEvent.change(screen.getByLabelText('起始日期'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('截止日期'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '生成简报' }));

    expect(screen.getByText('筛选条件不完整')).toBeInTheDocument();
    expect(mockFetchBrief).toHaveBeenCalledTimes(callsBefore);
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
    render(<ExecutionBriefView />);
    await waitFor(() => expect(screen.getByText('订单数')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: '1 分钟' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/每 1 分钟/)).toBeInTheDocument();
    expect(screen.getByText(/已就绪/)).toBeInTheDocument();
  });

  it('到点只探测新鲜度，数据日未变时不重查简报', async () => {
    vi.useFakeTimers();
    try {
      render(<ExecutionBriefView />);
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
      render(<ExecutionBriefView />);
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
      render(<ExecutionBriefView />);
      await flushAsync();
      fireEvent.click(screen.getByRole('button', { name: '关闭' }));
      await flushAsync();
      const briefCalls = mockFetchBrief.mock.calls.length;
      const freshnessCalls = mockFetchFreshness.mock.calls.length;

      await act(async () => { vi.advanceTimersByTime(180000); });
      await flushAsync();

      expect(mockFetchFreshness.mock.calls.length).toBe(freshnessCalls);
      expect(mockFetchBrief.mock.calls.length).toBe(briefCalls);
      expect(screen.getByText('已关闭')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('大区间只提示新数据，不自动重查', async () => {
    vi.useFakeTimers();
    try {
      render(<ExecutionBriefView />);
      await flushAsync();
      fireEvent.click(screen.getByRole('button', { name: '每月' }));
      fireEvent.click(screen.getByRole('button', { name: '生成简报' }));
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
