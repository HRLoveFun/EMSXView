import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { OverviewView } from '../components/OverviewView';
import { describeActiveQuery } from '../lib/overview-query';
import { createDefaultCostViewConfig } from '../lib/thresholds';
import type { CostViewFilterFormState, TcaReport } from '../types';

// RegimeDistributionPanel 自带取数副作用；本文件只验证 Overview 的空结果诊断。
vi.mock('../components/RegimeDistributionPanel', () => ({
  RegimeDistributionPanel: () => null,
}));

const BASE_FORM: CostViewFilterFormState = {
  orderIds: '',
  algo: '',
  startDate: '',
  endDate: '',
  broker: '',
  symbol: '',
  warningOnly: false,
  limit: 50,
};

const EMPTY_REPORT: TcaReport = {
  filters: {
    aggregation: 'per_order',
    limit: 50,
    offset: 0,
    start_date: '20261128',
    end_date: '20261129',
  },
  total_orders: 0,
  offset: 0,
  limit: 50,
  generated_at: '2026-11-30T00:00:00',
  orders: [],
};

function renderOverview(
  overrides: Partial<CostViewFilterFormState> = {},
  report: TcaReport = EMPTY_REPORT,
) {
  const onClearFilters = vi.fn();
  render(
    <OverviewView
      config={createDefaultCostViewConfig()}
      error={null}
      exportState={{ lastExportAt: null, lastExportFormat: null, lastExportScope: null }}
      filterForm={{ ...BASE_FORM, ...overrides }}
      isLoading={false}
      report={report}
      onClearFilters={onClearFilters}
      onGoToAnalysis={vi.fn()}
      onOpenExport={vi.fn()}
      onRefresh={vi.fn()}
    />,
  );
  return { onClearFilters };
}

describe('describeActiveQuery', () => {
  it('把后端解析日期与前端筛选拼成可读条件', () => {
    expect(describeActiveQuery(BASE_FORM, EMPTY_REPORT)).toEqual([
      '日期 2026-11-28 ~ 2026-11-29',
    ]);
    expect(describeActiveQuery(
      { ...BASE_FORM, broker: 'CITI', warningOnly: true, orderIds: '1, 2\n3' },
      EMPTY_REPORT,
    )).toEqual([
      '日期 2026-11-28 ~ 2026-11-29',
      '订单号 3 个',
      '券商 CITI',
      '仅看告警订单',
    ]);
  });
});

describe('OverviewView 空结果诊断', () => {
  it('零命中时展示生效筛选与 Clear filters，并可清除', () => {
    const { onClearFilters } = renderOverview({ broker: 'CITI' });

    const message = screen.getByText(/当前筛选条件未命中任何路由/);
    expect(message.textContent).toContain('券商 CITI');
    expect(message.textContent).toContain('2026-11-28');

    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]);
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it('warningOnly 导致的空结果给出针对性文案', () => {
    renderOverview({ warningOnly: true });

    expect(screen.getByText(/当前启用了「仅看告警订单」/)).toBeInTheDocument();
  });

  it('只有后端回填日期、没有用户筛选时不显示清除入口', () => {
    renderOverview({}, { ...EMPTY_REPORT, total_orders: 10, orders: [] });

    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    expect(screen.getByText(/当前查询：日期 2026-11-28/)).toBeInTheDocument();
  });
});
