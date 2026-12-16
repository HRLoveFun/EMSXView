import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CoverageHeatmap } from '../components/CoverageHeatmap';
import { MonitoringView } from '../components/MonitoringView';
import { ReportView } from '../components/ReportView';
import { DEFAULT_UNIFIED_FILTERS } from '../lib/unified-filters';
import { createDefaultCostViewConfig } from '../lib/thresholds';
import { clearReportCache } from '../lib/report-cache';
import type {
  BdibHealthReport,
  CostViewUnifiedFilters,
  MetricCoverageReport,
  TcaReportSummary,
} from '../types';

// ── mock API 层 ──
vi.mock('../services/api', () => ({
  fetchBdibHealth: vi.fn(),
  fetchMetricCoverage: vi.fn(),
  fetchTcaReportSummary: vi.fn(),
  fetchExportHtml: vi.fn(),
  fetchExportAnomalyCsv: vi.fn(),
  fetchRegimeDistribution: vi.fn(),
}));

import {
  fetchBdibHealth,
  fetchExportHtml,
  fetchMetricCoverage,
  fetchRegimeDistribution,
  fetchTcaReportSummary,
} from '../services/api';

const mockFetchBdibHealth = vi.mocked(fetchBdibHealth);
const mockFetchMetricCoverage = vi.mocked(fetchMetricCoverage);
const mockFetchReportSummary = vi.mocked(fetchTcaReportSummary);
const mockFetchExportHtml = vi.mocked(fetchExportHtml);
const mockFetchRegimeDistribution = vi.mocked(fetchRegimeDistribution);

/** 渲染 Report：筛选由模块级共用面板提供，测试直接注入统一筛选态 */
function renderReport(overrides: Partial<CostViewUnifiedFilters> = {}) {
  return render(
    <ReportView
      config={createDefaultCostViewConfig()}
      filters={{ ...DEFAULT_UNIFIED_FILTERS, ...overrides }}
    />,
  );
}

// ── 测试数据 ──

const coverageReport: MetricCoverageReport = {
  start_date: '20260803',
  end_date: '20260804',
  metrics: ['fill_count', 'par_rate', 'pnl_vwap'],
  bdib_dependent_metrics: ['par_rate', 'pnl_vwap'],
  group_by_exchange: false,
  rows: [
    {
      date: '20260803',
      exchange: null,
      total_routes: 10,
      coverage: { fill_count: 100, par_rate: 90, pnl_vwap: 45 },
      null_counts: { fill_count: 0, par_rate: 1, pnl_vwap: 6 },
    },
  ],
};

const healthReport: BdibHealthReport = {
  start_date: '20260803',
  end_date: '20260804',
  retention_days: 180,
  dates: [
    {
      date: '20260803',
      fill_tickers: 2,
      bdib_tickers: 1,
      coverage_pct: 50,
      missing_ticker_count: 1,
      missing_tickers: ['MSFT US Equity'],
      sqlite_rows: 1000,
      parquet_rows: 0,
      status: 'partial',
      retention_days_left: 178,
    },
  ],
  summary: {
    total_dates: 1,
    ok_dates: 0,
    partial_dates: 1,
    missing_dates: 0,
    unrecoverable_dates: 0,
    recoverable_gap_dates: 1,
    total_missing_tickers: 1,
    latest_gap_date: '20260803',
  },
};

const reportSummary: TcaReportSummary = {
  filters: {
    start_date: '20260803', end_date: '20260803',
    broker: null, algo: null, symbol: null, exchange: null,
    metrics: [],
  },
  markets: [
    { exchange: 'US', route_count: 10, notional: 1500000, notional_usd: 1500000 },
    { exchange: 'HK', route_count: 5, notional: 800000, notional_usd: 102000 },
  ],
  filter_options: {
    brokers: ['BROKERA', 'BROKERB'],
    algos: ['VWAP', 'TWAP'],
    symbols: ['AAPL US Equity'],
  },
  market_notional_ranking: [
    { exchange: 'US', name: '美国', route_count: 10, order_count: 7, notional: 1500000, notional_usd: 1500000 },
    { exchange: 'HK', name: '香港', route_count: 5, order_count: 4, notional: 800000, notional_usd: 102000 },
  ],
  market_notional_trend: [
    { date: '20260803', exchange: 'US', name: '美国', notional_usd: 1500000 },
    { date: '20260804', exchange: 'US', name: '美国', notional_usd: 1200000 },
    { date: '20260803', exchange: 'HK', name: '香港', notional_usd: 102000 },
  ],
  kpi: {
    route_count: 1232,
    total_route_shares: 133144041,
    weighted_pnl_vwap: 1.86,
    avg_par_rate: 0.17,
    avg_rpm: 0.28,
    notional: 2300000,
    notional_usd: 1602000,
    fx_coverage: 0.5,
  },
  extra_kpis: {
    arrival_cost_bps: -2.1,
    wagner_is_bps: 3.4,
    cost_stddev: 5.6,
    cost_cvar: 12.3,
    cost_p95: 18.0,
    avg_fill: 0.92,
  },
  impact_breakdown: {
    temp_impact_5min_bps: 1.2,
    temp_impact_10min_bps: 0.8,
    temp_impact_30min_bps: 0.5,
    perm_impact_bps: -0.7,
    close_cost_bps: 0.3,
  },
  anomaly: {
    count: 0,
    rows: [],
  },
  daily_series: [
    { date: '20260803', route_count: 1232, weighted_pnl_vwap: 1.86, avg_par_rate: 0.17 },
  ],
  rankings: {
    by_broker: [{ name: 'BROKERA', route_count: 10, weighted_pnl_vwap: -1.2, avg_par_rate: 0.1 }],
    by_algo: [{ name: 'VWAP', route_count: 8, weighted_pnl_vwap: 0.5, avg_par_rate: 0.2 }],
  },
  pnl_vwap_histogram: {
    buckets: [{ lower: -2, upper: 0, count: 5 }],
    n_used: 5,
    n_total: 5,
  },
  pwp_curve: [{ rate: 5, avg_pwp: -12.9 }],
  metric_coverage: null,
};

// ── CoverageHeatmap ──

describe('CoverageHeatmap', () => {
  it('渲染日期行与指标列', () => {
    render(<CoverageHeatmap rows={coverageReport.rows} metrics={coverageReport.metrics} />);
    expect(screen.getByText('20260803')).toBeInTheDocument();
    expect(screen.getByText('fill_count')).toBeInTheDocument();
    expect(screen.getByText('100')).toBeInTheDocument();
    // pnl_vwap 覆盖率 45 → 红色档
    expect(screen.getByText('45')).toBeInTheDocument();
  });

  it('BDIB 依赖指标带 * 标记', () => {
    render(<CoverageHeatmap rows={coverageReport.rows} metrics={coverageReport.metrics} />);
    // par_rate / pnl_vwap 两个表头带 *（底部说明另有 1 个）
    const stars = screen.getAllByText('*');
    expect(stars.length).toBe(3);
  });

  it('空数据展示占位', () => {
    render(<CoverageHeatmap rows={[]} metrics={['fill_count']} />);
    expect(screen.getByText('无覆盖率数据')).toBeInTheDocument();
  });
});

// ── MonitoringView ──

describe('MonitoringView', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockFetchBdibHealth.mockResolvedValue(healthReport);
    mockFetchMetricCoverage.mockResolvedValue(coverageReport);
  });

  it('加载后渲染概览卡片与健康表', async () => {
    const user = userEvent.setup();
    render(<MonitoringView filters={DEFAULT_UNIFIED_FILTERS} />);
    await waitFor(() => expect(screen.getByText('监控交易日')).toBeInTheDocument());
    expect(screen.getByText('缺口日（可回补）')).toBeInTheDocument();
    // 两个 API 均被调用（默认监控范围为「最近交易日」，避免 month 扫描撞 25s 超时护栏）
    expect(mockFetchBdibHealth).toHaveBeenCalledWith({ last: 'day' });
    expect(mockFetchMetricCoverage).toHaveBeenCalled();

    // 点击健康表行下钻缺口明细（日期文本在概览卡片/热力图/健康表三处出现，取健康表行）
    const dateCells = screen.getAllByText('20260803');
    await user.click(dateCells[dateCells.length - 1]);
    await waitFor(() => expect(screen.getByText('MSFT US Equity')).toBeInTheDocument());
  });

  it('026: 统一筛选态的粒度变化后按新粒度重新取数', async () => {
    const { rerender } = render(<MonitoringView filters={DEFAULT_UNIFIED_FILTERS} />);
    await waitFor(() => expect(screen.getByText('监控交易日')).toBeInTheDocument());
    // 默认按日（与引入粒度前的覆盖率口径一致）
    expect(mockFetchMetricCoverage).toHaveBeenLastCalledWith(
      { last: 'day' }, expect.anything(), false, 'day',
    );

    rerender(
      <MonitoringView filters={{ ...DEFAULT_UNIFIED_FILTERS, granularity: 'week' }} />,
    );

    await waitFor(() => {
      expect(mockFetchMetricCoverage).toHaveBeenLastCalledWith(
        { last: 'day' }, expect.anything(), false, 'week',
      );
    });
  });

  it('指标开关清空后热力图显示空态', async () => {
    const user = userEvent.setup();
    render(<MonitoringView filters={DEFAULT_UNIFIED_FILTERS} />);
    await waitFor(() => expect(screen.getByText('指标覆盖率热力图')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '清空' }));
    await waitFor(() => expect(screen.getByText('无覆盖率数据')).toBeInTheDocument());
  });

  it('取消勾选指标后热力图列减少', async () => {
    const user = userEvent.setup();
    render(<MonitoringView filters={DEFAULT_UNIFIED_FILTERS} />);
    await waitFor(() => expect(screen.getByText('指标覆盖率热力图')).toBeInTheDocument());

    // fill_count 文本存在于开关 label + 热力图表头两处；取消勾选后仅剩开关 label
    expect(screen.getAllByText('fill_count').length).toBe(2);
    const checkbox = screen.getAllByRole('checkbox')[0];
    await user.click(checkbox);
    await waitFor(() => {
      expect(screen.getAllByText('fill_count').length).toBe(1);
    });
  });

  it('Brief 独有预设落到 Monitoring 时回退合法值（避免 422）', async () => {
    render(<MonitoringView filters={{ ...DEFAULT_UNIFIED_FILTERS, preset: 'today' }} />);
    await waitFor(() => expect(mockFetchBdibHealth).toHaveBeenCalledWith({ last: 'day' }));
  });
});

// ── ReportView ──

describe('ReportView', () => {
  beforeEach(() => {
    clearReportCache();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchReportSummary.mockResolvedValue(reportSummary);
    // Overview 退役后，Regime 分布并入 Report
    mockFetchRegimeDistribution.mockResolvedValue({
      success: true,
      rows: [],
      regime_dim: 'vol_regime',
      config_version: null,
      start_date: '2026-10-31',
      end_date: '2026-11-30',
      latest_date: '2026-04-28',
    });
  });

  it('加载后渲染 KPI 卡片', async () => {
    renderReport();
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());
    expect(screen.getByText('1,232')).toBeInTheDocument();
    // 异常路由计数并入 Route 总数卡副标题；总委托股数 / 零成交路由卡已移除
    expect(screen.getByText('异常路由 0 · 见下方明细')).toBeInTheDocument();
    expect(screen.queryByText('总委托股数')).not.toBeInTheDocument();
    expect(screen.queryByText('零成交路由')).not.toBeInTheDocument();
    expect(screen.getByText('Regime distribution')).toBeInTheDocument();
    expect(mockFetchReportSummary).toHaveBeenCalledWith(
      expect.objectContaining({ last: 'day' }),
    );
  });

  it('渲染总成交金额（美元）KPI 卡片', async () => {
    renderReport();
    await waitFor(() => expect(screen.getByText('总成交金额（美元）')).toBeInTheDocument());
    // notional_usd = 1602000 → $1.60M（formatMoney 缩写）
    expect(screen.getByText('$1.60M')).toBeInTheDocument();
    // fx_coverage = 0.5 → USD 换算成功率副标题（014：换算成功率口径）
    expect(screen.getByText('USD 换算 · 覆盖率 50%')).toBeInTheDocument();
  });

  it('披露统计范围与加权覆盖（与 HTML 报告同口径）', async () => {
    mockFetchReportSummary.mockResolvedValue({
      ...reportSummary,
      filters: {
        ...reportSummary.filters,
        scope: {
          mode: 'bdib_whitelist',
          exchanges: ['US', 'HK'],
          out_of_scope: [],
          label: 'BDIB 白名单内 2 个市场',
        },
      },
      weight_coverage: {
        metrics: {
          pnl_vwap: {
            n_used: 1,
            n_total: 2,
            sample_pct: 50,
            used_weight: 100,
            total_weight: 100,
            weight_pct: 100,
            insufficient: true,
          },
          temp_impact_5min_bps: {
            n_used: 1,
            n_total: 2,
            sample_pct: 50,
            used_weight: 100,
            total_weight: 100,
            weight_pct: 100,
            insufficient: false,
          },
        },
        threshold_pct: 90,
        n_total: 2,
        total_weight: 100,
      },
    });
    renderReport();

    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());
    // 报告头：统计范围 + 「全报告统一口径」承诺
    expect(
      screen.getByText(/统计范围 BDIB 白名单内 2 个市场（全报告统一口径）/),
    ).toBeInTheDocument();
    // 加权 KPI 卡：样本量与权重覆盖并列披露，覆盖不足时提示结论仅供参考
    expect(screen.getAllByText(/样本 1\/2（50%） · 权重覆盖 100%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/样本\/权重覆盖不足，结论仅供参考/).length).toBeGreaterThan(0);
    // 冲击分解表：逐指标覆盖披露（与 HTML 报告同表同措辞）
    expect(
      screen.getByText(/成交后 5 分钟价格恢复偏离 · 样本 1\/2（50%） · 权重覆盖 100%/),
    ).toBeInTheDocument();
  });

  it('组合完成率不被展示层封顶（overfill >100% 显式暴露）', async () => {
    mockFetchReportSummary.mockResolvedValue({
      ...reportSummary,
      extra_kpis: { ...reportSummary.extra_kpis!, avg_fill: 1.05 },
    });
    renderReport();

    await waitFor(() => expect(screen.getByText('组合完成率')).toBeInTheDocument());
    expect(screen.getByText('105.00%')).toBeInTheDocument();
  });

  it('渲染成交金额排名与每日趋势图', async () => {
    renderReport();
    await waitFor(() => expect(screen.getByText('成交金额')).toBeInTheDocument());
    expect(screen.getByText('成交金额每日趋势（Top 10）')).toBeInTheDocument();
  });

  it('买卖方向拆分进入 KPI、汇总面板与市场概览表', async () => {
    mockFetchReportSummary.mockResolvedValue({
      ...reportSummary,
      side_summary: {
        buy: {
          route_count: 7, order_count: 5, notional: 1000000, notional_usd: 1000000,
          weighted_pnl_vwap: -1.1, avg_par_rate: 0.12, avg_rpm: 0.2,
          arrival_cost_bps: -2.0, wagner_is_bps: -3.0, avg_fill: 0.9, anomaly_count: 1,
        },
        sell: {
          route_count: 5, order_count: 4, notional: 602000, notional_usd: 602000,
          weighted_pnl_vwap: 2.2, avg_par_rate: 0.2, avg_rpm: 0.3,
          arrival_cost_bps: 1.5, wagner_is_bps: 2.5, avg_fill: 0.95, anomaly_count: 0,
        },
        other: {
          route_count: 0, order_count: 0, notional: 0, notional_usd: 0,
          weighted_pnl_vwap: null, avg_par_rate: null, avg_rpm: null,
          arrival_cost_bps: null, wagner_is_bps: null, avg_fill: null, anomaly_count: 0,
        },
        total: {
          route_count: 12, order_count: 9, notional: 1602000, notional_usd: 1602000,
          weighted_pnl_vwap: 1.86, avg_par_rate: 0.17, avg_rpm: 0.28,
          arrival_cost_bps: -0.3, wagner_is_bps: 0.1, avg_fill: 0.92, anomaly_count: 1,
        },
      },
      market_notional_ranking: [
        {
          exchange: 'US', name: '美国', route_count: 10, order_count: 7,
          notional: 1500000, notional_usd: 1500000,
          buy_notional: 900000, sell_notional: 600000,
          buy_notional_usd: 900000, sell_notional_usd: 600000, other_notional_usd: 0,
        },
        {
          exchange: 'HK', name: '香港', route_count: 5, order_count: 4,
          notional: 800000, notional_usd: 102000,
          buy_notional: 50000, sell_notional: 52000,
          buy_notional_usd: 50000, sell_notional_usd: 52000, other_notional_usd: 0,
        },
      ],
    });
    renderReport();
    await waitFor(() => expect(screen.getByText('买卖拆分')).toBeInTheDocument());
    // KPI 总成交金额卡与买卖拆分面板都呈现方向对照
    expect(screen.getAllByText('买 $1.00M').length).toBeGreaterThan(0);
    expect(screen.getAllByText('卖 $602.0K').length).toBeGreaterThan(0);
    expect(screen.getByText('买入（美元）')).toBeInTheDocument();
    expect(screen.getByText('卖出（美元）')).toBeInTheDocument();
    expect(screen.getAllByText('$900.0K').length).toBeGreaterThan(0);
  });

  it('API 失败显示错误提示', async () => {
    mockFetchReportSummary.mockRejectedValue(new Error('boom'));
    renderReport();
    await waitFor(() => expect(screen.getByText('报告加载失败')).toBeInTheDocument());
    expect(screen.getByText('boom')).toBeInTheDocument();
  });

  it('点击导出 HTML 触发 fetchExportHtml 并带阈值参数', async () => {
    mockFetchExportHtml.mockResolvedValue('tca_report_20260803_20260803.html');
    const user = userEvent.setup();
    renderReport();
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '导出 HTML 报告' }));
    await waitFor(() => expect(mockFetchExportHtml).toHaveBeenCalled());

    const call = mockFetchExportHtml.mock.calls[0][0]!;
    expect(call.last).toBe('day');
    // 默认阈值随请求下发（与 DEFAULT_RULES 对齐，两档阈值）
    expect(call.thresholds).toBeDefined();
    expect(call.thresholds!.pnl_vwap_bps).toMatchObject({
      mode: 'absolute-above', warning: 10, critical: 25, enabled: true,
    });
    // 填充笔数下限随请求下发
    expect(call.minFillCount).toBe(10);
  });

  it('导出失败显示错误提示', async () => {
    mockFetchReportSummary.mockResolvedValue(reportSummary);
    mockFetchExportHtml.mockRejectedValue(new Error('export failed'));
    const user = userEvent.setup();
    renderReport();
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '导出 HTML 报告' }));
    await waitFor(() => expect(screen.getByText('export failed')).toBeInTheDocument());
  });

  it('统一筛选态的多值维度整组下发（多选 → 逗号分隔）', async () => {
    renderReport({ brokers: ['BROKERA', 'BROKERB'], algos: ['VWAP'], exchanges: ['US'] });
    await waitFor(() => {
      expect(mockFetchReportSummary).toHaveBeenCalledWith(
        expect.objectContaining({
          last: 'day',
          broker: ['BROKERA', 'BROKERB'],
          algo: ['VWAP'],
          exchange: ['US'],
        }),
      );
    });
  });

  it('统一筛选态切到自定义区间后按显式起止日期加载', async () => {
    renderReport({ preset: 'custom', startDate: '2026-08-01', endDate: '2026-08-31' });
    await waitFor(() => {
      expect(mockFetchReportSummary).toHaveBeenCalledWith(
        expect.objectContaining({ startDate: '20260801', endDate: '20260831' }),
      );
    });
  });

  it('统一筛选态的预设切换后按新预设取数', async () => {
    renderReport({ preset: 'week' });
    await waitFor(() => {
      expect(mockFetchReportSummary).toHaveBeenCalledWith(
        expect.objectContaining({ last: 'week' }),
      );
    });
  });

  it('统一筛选态的粒度随查询下发', async () => {
    renderReport({ granularity: 'month' });
    await waitFor(() => {
      expect(mockFetchReportSummary).toHaveBeenCalledWith(
        expect.objectContaining({ granularity: 'month' }),
      );
    });
  });
});
