import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReportView } from '../components/ReportView';
import { DEFAULT_UNIFIED_FILTERS } from '../lib/unified-filters';
import { createDefaultCostViewConfig } from '../lib/thresholds';
import { REPORT_SECTION_IDS } from '../lib/report-sections';
import { clearReportCache } from '../lib/report-cache';
import goldenSections from '../../tests/fixtures/report_sections.json';
import type {
  TcaCredibilityBlock,
  TcaEvaluationSummaryBlock,
  TcaReportDocument,
  TcaReportSummary,
  TcaTraderSummaryBlock,
} from '../types';

vi.mock('../services/api', () => ({
  fetchBdibHealth: vi.fn(),
  fetchMetricCoverage: vi.fn(),
  fetchTcaReportSummary: vi.fn(),
  fetchExportHtml: vi.fn(),
  fetchExportAnomalyCsv: vi.fn(),
  fetchRegimeDistribution: vi.fn(),
}));

import {
  fetchExportAnomalyCsv,
  fetchRegimeDistribution,
  fetchTcaReportSummary,
} from '../services/api';

const mockFetchReportSummary = vi.mocked(fetchTcaReportSummary);
const mockFetchExportAnomalyCsv = vi.mocked(fetchExportAnomalyCsv);
const mockFetchRegimeDistribution = vi.mocked(fetchRegimeDistribution);

const credibilityBlock: TcaCredibilityBlock = {
  headline: '已检查 3/4 类 · 触发 1 类 · 影响 2 个 KPI',
  spec_version: '2026.11.25e',
  caption: '0 触发不等于数据无缺陷；未检查项不记作通过（见卡片说明）。',
  cards: [
    { id: 'quantity', label: '数量矛盾', value: '1 条路由', detail: 'overfill 1 条', tone: 'hit' },
    { id: 'fill_quality', label: '逐笔质量', value: '未检查', detail: '报告层不重算', tone: 'unchecked' },
  ],
};

const traderBlock: TcaTraderSummaryBlock = {
  title: '交易员执行摘要',
  meta: ['按订单数取前 10 名', '交易员归属：成交股数最大路由（dominant route）'],
  headers: ['Trader', '订单数', '完成率<80%', '机会成本主导', '加权 arrival', '异常订单', '数据质量标记'],
  rows: [{
    trader: 'ALICE', orders: '3', low_completion: '1（33.3%）', opp_dominant: '1（33.3%）',
    arrival: '-7.33 bps', anomaly_orders: '1', quality_flags: '—',
  }],
  notes: ['加权 arrival 为成交额加权（权重 fill × p_avg）；成本符号遵循上游原值'],
};

const evaluationBlock: TcaEvaluationSummaryBlock = {
  primary_benchmark: 'arrival',
  intro: '组间比较在控制维度（Exchange / 时段 / 流动性 / 波动率）的共同层内进行。',
  dimensions: [{
    dimension: 'broker', group_count: '2', best: 'EQ-A (-1.20)', worst: 'EQ-B (2.30)',
    confidence: 'high', mde: '+3.40',
  }],
  alerts: ['broker：样本偏少'],
  pairing: {
    coverage_line: '可配对订单 5/100（5.00%）；配对组 2；组内路由 4；券商 2。',
    tests: [{ pair: 'EQ-A vs EQ-B', pairs: '12', median: '-1.20', p: '0.03' }],
    empty_text: '配对组不足，未形成券商对检验。',
  },
  ranking: {
    title: '券商排名 v2（后验均值 + 区间）',
    rows: [{ broker: 'EQ-A', n: '50', mean: '-5.00', ci: '[-7.00, -3.00]', p_top_k: '80.0%' }],
    indistinguishable: '不可区分集合 1 家：EQ-A',
  },
  broker_scores: {
    title: '券商分项得分（只出分项，不合成）',
    rows: [{
      broker: 'EQ-A', cost: '-5.00', tail_risk: '1.00', completion: '0.99',
      opportunity_cost: '0.00', operational: '1.00',
    }],
    note: '信息泄露分项当前不可得（S10 未进 CostView 作用域），以 — 披露。',
  },
};

const report: TcaReportSummary = {
  filters: {
    start_date: '20260803', end_date: '20260803', as_of_date: '20260803',
    preset: 'day', granularity: 'day',
    broker: null, algo: null, symbol: null, exchange: null, metrics: [],
  },
  markets: [{ exchange: 'US', route_count: 10, notional: 1750000, notional_usd: 1750000 }],
  filter_options: { brokers: [], algos: [], symbols: [] },
  market_notional_ranking: [{
    exchange: 'US', name: '美国', route_count: 10, order_count: 7,
    notional: 1750000, notional_usd: 1750000,
    buy_notional_usd: 900000, sell_notional_usd: 600000, other_notional_usd: 250000,
  }],
  market_notional_trend: [
    { date: '20260803', exchange: 'US', name: '美国', notional_usd: 1750000 },
  ],
  kpi: {
    route_count: 10, total_route_shares: 10000, weighted_pnl_vwap: 1.86,
    avg_par_rate: 0.17, avg_rpm: 0.28, notional: 1750000, notional_usd: 1750000,
    fx_coverage: 1,
  },
  side_summary: {
    buy: {
      route_count: 7, order_count: 5, notional: 1000000, notional_usd: 1000000,
      weighted_pnl_vwap: -1.1, avg_par_rate: 0.12, avg_rpm: 0.2,
      arrival_cost_bps: -2, wagner_is_bps: -3, avg_fill: 0.9, anomaly_count: 1,
    },
    sell: {
      route_count: 3, order_count: 2, notional: 750000, notional_usd: 750000,
      weighted_pnl_vwap: 2.2, avg_par_rate: 0.2, avg_rpm: 0.3,
      arrival_cost_bps: 1.5, wagner_is_bps: 2.5, avg_fill: 0.95, anomaly_count: 0,
    },
    other: {
      route_count: 0, order_count: 0, notional: 0, notional_usd: 0,
      weighted_pnl_vwap: null, avg_par_rate: null, avg_rpm: null,
      arrival_cost_bps: null, wagner_is_bps: null, avg_fill: null, anomaly_count: 0,
    },
    total: {
      route_count: 10, order_count: 7, notional: 1750000, notional_usd: 1750000,
      weighted_pnl_vwap: 1.86, avg_par_rate: 0.17, avg_rpm: 0.28,
      arrival_cost_bps: -0.3, wagner_is_bps: 1, avg_fill: 0.92, anomaly_count: 1,
    },
  },
  extra_kpis: {
    arrival_cost_bps: -2.1, wagner_is_bps: 3.4, cost_stddev: 5.6,
    cost_cvar: 12.3, cost_p95: 18, avg_fill: 0.92,
    unfilled_notional_usd: 1000, unfilled_notional_unpriced_routes: 0,
    zero_fill_routes: 1, zero_fill_notional_usd: 250000,
  },
  impact_breakdown: {
    temp_impact_5min_bps: 1.2, temp_impact_10min_bps: 0.8,
    temp_impact_30min_bps: 0.5, perm_impact_bps: -0.7, close_cost_bps: 0.3,
  },
  anomaly: {
    count: 1,
    rows: [{
      date: '20260803', order_id: 'O1', route_id: 'R1', ticker: 'AAPL US Equity',
      exchange: 'US', side: 'B', notional_local: 135000, currency: 'USD',
      notional_usd: 135000, broker: 'BROKERA', algo: 'VWAP',
      completion_rate: 0.9, par_rate: 0.15, order_par_rate: 0.5,
      fill_count: 20, amount_shares: 1500, route_shares: 1000, fill: 900,
      pnl_vwap: -30, arrival_cost_bps: null, wagner_is_bps: null,
      opportunity_cost: null, unfilled: 100, cost_cvar: null,
      order_duration_sec: null, recovery_truncated: null,
      hits: [{ key: 'pnl_vwap_bps', label: 'Pnl VWAP', value: 30, unit: 'bps', severity: 'critical' }],
      severity: 'critical', overfill: false, order_par_routes: 1,
      order_par_max: 0.5, par_suspect: false,
    }],
    throttle: { threshold_hits: 2, excluded_by_notional: 1 },
  },
  daily_series: [{
    date: '20260803', route_count: 10, weighted_pnl_vwap: 1.86, avg_par_rate: 0.17,
  }],
  rankings: {
    by_broker: [{ name: 'BROKERA', route_count: 10, n_used: 8, weighted_pnl_vwap: -1.2, avg_par_rate: 0.1 }],
    by_algo: [],
    by_broker_worst: [{ name: 'BROKERW', route_count: 10, n_used: 8, weighted_pnl_vwap: 3.2, avg_par_rate: 0.1 }],
    by_algo_worst: [],
    meta: { min_sample: 5, min_notional_share: 0.001, excluded_by_broker: 1, excluded_by_algo: 0 },
  },
  pnl_vwap_histogram: {
    buckets: [{ lower: -2, upper: 0, count: 3, buy_count: 2, sell_count: 1, other_count: 0 }],
    n_used: 3, n_total: 5,
  },
  pwp_curve: [{ rate: 5, avg_pwp: -12.9, avg_pwp_buy: -14, avg_pwp_sell: -10 }],
  pwp_by_exchange: [{ exchange: 'US', name: '美国', curve: [{ rate: 5, avg_pwp: -12.9 }] }],
  metric_coverage: {
    start_date: '20260803', end_date: '20260803',
    metrics: ['pnl_vwap'], bdib_dependent_metrics: ['pnl_vwap'],
    expected_null_metrics: ['pnl_vwap_continuous'],
    group_by_exchange: false,
    rows: [{
      date: '20260803', exchange: null, total_routes: 10,
      coverage: { pnl_vwap: 80 }, sla_coverage: { pnl_vwap: 100 },
      null_counts: { pnl_vwap: 2 },
    }],
    credibility: {
      checked_count: 3, triggered_count: 1, affected_kpi_count: 2,
      checks: [],
    },
  },
  health: {
    start_date: '20260803', end_date: '20260803', retention_days: 180,
    dates: [{
      date: '20260803', fill_tickers: 2, bdib_tickers: 1, coverage_pct: 50,
      missing_ticker_count: 1, missing_tickers: ['MSFT US Equity'],
      missing_route_count: 1, missing_notional: 200, tca_missing: true,
      sqlite_rows: 1, parquet_rows: 0, status: 'partial', retention_days_left: 20,
    }],
    summary: {
      total_dates: 1, ok_dates: 0, partial_dates: 1, missing_dates: 0,
      unrecoverable_dates: 0, recoverable_gap_dates: 1, total_missing_tickers: 1,
      total_missing_routes: 1, total_missing_notional: 200,
      latest_gap_date: '20260803',
    },
    tca_gap_dates: ['20260804'],
  },
  evaluation: undefined,
};

const document: TcaReportDocument = {
  spec_version: '2026.11.25e',
  generated_at: '2026-12-16 10:00:00',
  meta: {
    spec_version: '2026.11.25e', generated_at: '2026-12-16 10:00:00',
    filters: report.filters,
    conditions: ['日期 2026-08-03 ~ 2026-08-03', '聚合粒度=day'],
    scope_warning: '', data_source_warning: '',
    footnote: '口径 v2026.11.25e：价格偏离（不含显性费用/返佣/税费）',
    gap_dates: ['20260803'], tca_gap_dates: ['20260804'],
  },
  sections: REPORT_SECTION_IDS.map((id) => {
    const dataBySection: Record<string, unknown> = {
      credibility: credibilityBlock,
      market_overview: { rows: report.market_notional_ranking },
      data_quality: { warnings: ['区间内 1 个交易日有成交记录但无 TCA 汇总：20260804'] },
      side_summary: {
        rows: [
          { key: 'buy', label: '买入', cells: { route_count: '7', order_count: '5', notional_usd: '$1.00M', weighted_pnl_vwap: '-1.10', avg_par_rate: '0.12', arrival_cost_bps: '-2.00', wagner_is_bps: '-3.00', avg_fill: '90.00%', anomaly_count: '1' } },
          { key: 'total', label: '合计', cells: { route_count: '10', order_count: '7', notional_usd: '$1.75M', weighted_pnl_vwap: '1.86', avg_par_rate: '0.17', arrival_cost_bps: '-0.30', wagner_is_bps: '1.00', avg_fill: '92.00%', anomaly_count: '1' } },
        ],
      },
      trader_summary: traderBlock,
      rankings: { gate_note: '排行门槛：组样本 n_used ≥ 5 且组成交额占比 ≥ 0.1%（门槛对象为聚合组）；被排除组：Broker 1 个、Algo 0 个。' },
      anomaly: {
        notes: [
          { kind: 'meta', text: '异常节流：阈值命中 2 条；金额下限剔除 1 条。' },
        ],
        export_ref: null,
      },
      evaluation: evaluationBlock,
      coverage: { gap_dates: ['20260803'], tca_gap_dates: ['20260804'] },
      footer: { text: '口径脚注' },
    };
    return { id, title: id, kind: id, present: true, data: dataBySection[id] ?? {} };
  }),
};

describe('报告双渲染器 parity（统一 ReportDocument）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearReportCache();
    mockFetchReportSummary.mockResolvedValue({ ...report, document });
    mockFetchRegimeDistribution.mockResolvedValue({
      success: true, rows: [], regime_dim: 'vol_regime', config_version: null,
      start_date: '2026-11-16', end_date: '2026-12-16', latest_date: '2026-12-16',
    });
  });

  it('小节清单与共享 fixture 一致', () => {
    expect([...REPORT_SECTION_IDS]).toEqual(goldenSections.section_ids);
  });

  it('按文档小节顺序渲染并补齐前后端共有内容', async () => {
    const { container } = render(
      <ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />,
    );
    await waitFor(() => expect(screen.getByText('数据可信度')).toBeInTheDocument());

    const ids = Array.from(container.querySelectorAll('section[data-section-id]'))
      .map((node) => node.getAttribute('data-section-id'));
    expect(ids).toEqual([...REPORT_SECTION_IDS.slice(0, -1), 'context_regime', 'footer']);

    // 补齐块（与 HTML 报告同源文档块）
    expect(screen.getByText('数据质量提示')).toBeInTheDocument();
    expect(screen.getByText(/区间内 1 个交易日有成交记录但无 TCA 汇总/)).toBeInTheDocument();
    expect(screen.getByText('交易员执行摘要')).toBeInTheDocument();
    expect(screen.getByText('ALICE')).toBeInTheDocument();
    expect(screen.getByText(/-7\.33 bps/)).toBeInTheDocument();
    expect(screen.getByText(/排行门槛：组样本 n_used ≥ 5/)).toBeInTheDocument();
    expect(screen.getByText('异常节流：阈值命中 2 条；金额下限剔除 1 条。')).toBeInTheDocument();
    expect(screen.getByText('算法执行质量综合评估')).toBeInTheDocument();
    expect(screen.getAllByText(/EQ-A \(-1\.20\)/).length).toBeGreaterThan(0);
    expect(screen.getByText('broker：样本偏少')).toBeInTheDocument();
    expect(screen.getByText('D1 订单内配对')).toBeInTheDocument();
    expect(screen.getByText('券商排名 v2（后验均值 + 区间）')).toBeInTheDocument();
    // 异常明细补齐委托股数列（1500 → 1.5K）
    expect(screen.getByText('委托股数')).toBeInTheDocument();
    expect(screen.getByText('1.5K')).toBeInTheDocument();
    // BDIB 附录补齐 TCA 缺失标记；覆盖率行高亮数据存在
    expect(screen.getByText('TCA 缺失')).toBeInTheDocument();
    expect(screen.getByText(/监控范围内|BDIB 缺口附录/)).toBeInTheDocument();
    // 口径脚注与页面上下文标注
    expect(screen.getAllByText(/口径 v2026\.11\.25e/).length).toBeGreaterThan(0);
    expect(screen.getByText(/市场环境上下文（固定近 30 天/)).toBeInTheDocument();
    expect(screen.getByText('Regime distribution')).toBeInTheDocument();
  });

  it('KPI 合并 Route 总数与异常路由，移除总委托股数与零成交路由卡片', async () => {
    const { container } = render(
      <ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />,
    );
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());
    const kpiSection = container.querySelector('section[data-section-id="kpi"]');
    expect(kpiSection).not.toBeNull();
    const kpi = within(kpiSection as HTMLElement);
    expect(kpi.getByText('异常路由 1 · 见下方明细')).toBeInTheDocument();
    expect(kpi.queryByText('总委托股数')).not.toBeInTheDocument();
    expect(kpi.queryByText('零成交路由')).not.toBeInTheDocument();
    expect(kpi.queryByText('异常路由')).not.toBeInTheDocument();
  });

  it('切回 Report 页复用内存缓存秒开，不重复请求', async () => {
    const first = render(
      <ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />,
    );
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());
    expect(mockFetchReportSummary).toHaveBeenCalledTimes(1);
    first.unmount();

    render(<ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />);
    // 缓存新鲜期内同步渲染，不等待网络、不再发请求
    expect(screen.getByText('Route 总数')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Regime distribution')).toBeInTheDocument());
    expect(mockFetchReportSummary).toHaveBeenCalledTimes(1);
  });

  it('health 前台 timeout skipped 的响应不写入页面缓存', async () => {
    mockFetchReportSummary.mockResolvedValue({
      ...report,
      document,
      health: { status: 'skipped', reason: 'timeout' },
    } as unknown as TcaReportSummary);
    const first = render(
      <ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />,
    );
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());
    expect(mockFetchReportSummary).toHaveBeenCalledTimes(1);
    first.unmount();

    render(<ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />);
    await waitFor(() => expect(mockFetchReportSummary).toHaveBeenCalledTimes(2));
  });

  it('异常明细下载按钮调用同参数 CSV 端点', async () => {
    mockFetchExportAnomalyCsv.mockResolvedValue('anomaly_20260803_20260803.csv');
    const user = userEvent.setup();
    render(
      <ReportView config={createDefaultCostViewConfig()} filters={DEFAULT_UNIFIED_FILTERS} />,
    );
    await waitFor(() => expect(screen.getByText('Route 总数')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '下载全量明细 CSV' }));
    await waitFor(() => expect(mockFetchExportAnomalyCsv).toHaveBeenCalled());
    expect(mockFetchExportAnomalyCsv.mock.calls[0][0]).toMatchObject({ last: 'day' });
  });
});
