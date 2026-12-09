import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UnifiedFilterPanel } from '../components/UnifiedFilterPanel';
import { DEFAULT_UNIFIED_FILTERS } from '../lib/unified-filters';
import { toLocalDateString } from '../lib/date-range';
import type { CostViewModuleTab, CostViewUnifiedFilters } from '../types';

const OPTIONS = {
  exchanges: ['US', 'HK'],
  traders: ['HRCHEN'],
  tickers: ['AAPL US Equity'],
  strategyTypes: ['VWAP'],
  algos: ['VWAP', 'TWAP'],
  brokers: ['BrokerA'],
};

function renderPanel(
  activeTab: CostViewModuleTab,
  overrides: Partial<CostViewUnifiedFilters> = {},
) {
  const onChange = vi.fn();
  const onApply = vi.fn();
  const onReset = vi.fn();
  const { unmount } = render(
    <UnifiedFilterPanel
      activeTab={activeTab}
      filters={{ ...DEFAULT_UNIFIED_FILTERS, ...overrides }}
      options={OPTIONS}
      onChange={onChange}
      onApply={onApply}
      onReset={onReset}
    />,
  );
  return { onChange, onApply, onReset, unmount };
}

describe('UnifiedFilterPanel 冻结语义', () => {
  it('不适用字段的控件被 disabled（视觉冻结且实际不可输入）', () => {
    renderPanel('monitoring');

    // Monitoring 不消费维度筛选：下拉触发器必须 disabled
    expect(screen.getByRole('button', { name: '算法' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Broker' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '标的' })).toBeDisabled();
    // 适用字段仍可交互（时间范围与聚合粒度都是下拉）
    expect(screen.getByRole('button', { name: '时间范围' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '聚合粒度' })).toBeEnabled();
  });

  it('冻结字段点击不触发 onChange（不能只靠视觉）', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('monitoring');

    await user.click(screen.getByRole('button', { name: '算法' }));

    expect(onChange).not.toHaveBeenCalled();
    // 弹层也不应打开
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('冻结字段在容器上标记 aria-disabled 并给出原因', () => {
    renderPanel('configure');

    const field = screen.getByTestId('filter-field-algos');
    expect(field).toHaveAttribute('aria-disabled', 'true');
    expect(field).toHaveAttribute('data-frozen', 'true');
  });

  it('Configure 页全部字段冻结', () => {
    renderPanel('configure');

    for (const name of ['算法', 'Broker', '标的', '市场', '交易员']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('适用字段可正常输入', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('trader');

    await user.click(screen.getByRole('button', { name: '算法' }));
    await user.click(screen.getByRole('option', { name: 'VWAP' }));

    expect(onChange).toHaveBeenCalledWith({ algos: ['VWAP'] });
  });

  it('非自定义期间下日期区间冻结（字段仍占位）', () => {
    renderPanel('report', { preset: 'day' });
    expect(screen.getByLabelText('起始日期')).toBeDisabled();
    expect(screen.getByLabelText('截止日期')).toBeDisabled();
  });

  it('切到自定义期间后日期区间可编辑', () => {
    renderPanel('report', { preset: 'custom', startDate: '2026-12-01', endDate: '2026-12-05' });
    expect(screen.getByLabelText('起始日期')).toBeEnabled();
    expect(screen.getByLabelText('截止日期')).toBeEnabled();
  });

  it('Monitoring 只按预设取数：日期区间冻结、时间范围可用', () => {
    renderPanel('monitoring');

    expect(screen.getByRole('button', { name: '时间范围' })).toBeEnabled();
    expect(screen.getByLabelText('起始日期')).toBeDisabled();
    expect(screen.getByLabelText('截止日期')).toBeDisabled();
  });

  it('不使用预设的页签：时间范围冻结、日期区间可用', () => {
    renderPanel('analysis');

    expect(screen.getByRole('button', { name: '时间范围' })).toBeDisabled();
    expect(screen.getByLabelText('起始日期')).toBeEnabled();
    expect(screen.getByLabelText('截止日期')).toBeEnabled();
  });

  it('时间行字段集合跨页签一致（时间范围 / 日期区间 / 聚合粒度始终占位）', () => {
    for (const tab of ['brief', 'analysis', 'trader', 'scorecard', 'evaluation', 'report', 'monitoring', 'configure'] as const) {
      const { unmount } = renderPanel(tab);
      expect(screen.getByRole('button', { name: '时间范围' })).toBeInTheDocument();
      expect(screen.getByLabelText('起始日期')).toBeInTheDocument();
      expect(screen.getByLabelText('截止日期')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '聚合粒度' })).toBeInTheDocument();
      unmount();
    }
  });

  it('时间范围用下拉列表选择预设', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('report', { preset: 'day' });

    await user.click(screen.getByRole('button', { name: '时间范围' }));
    // 枚举保序：已选置顶，其余按预设顺序（不是字典序）
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      '最近数据日', '上周', '上月', '上季度', '去年', '自定义',
    ]);

    await user.click(screen.getByRole('option', { name: '上月' }));
    expect(onChange).toHaveBeenCalledWith({ preset: 'month' });
  });

  it('聚合粒度用下拉列表选择', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('monitoring', { granularity: 'day' });

    await user.click(screen.getByRole('button', { name: '聚合粒度' }));
    await user.click(await screen.findByRole('option', { name: '按周' }));

    expect(onChange).toHaveBeenCalledWith({ granularity: 'week' });
  });

  it('切到自定义期间时补齐可查询的默认区间', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('report', { preset: 'day' });

    await user.click(screen.getByRole('button', { name: '时间范围' }));
    await user.click(await screen.findByRole('option', { name: '自定义' }));

    const patch = onChange.mock.calls[0][0] as Partial<CostViewUnifiedFilters>;
    expect(patch.preset).toBe('custom');
    expect(patch.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(patch.endDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(String(patch.startDate) <= String(patch.endDate)).toBe(true);
  });

  it('日期上界为今天，且起止互相约束', () => {
    renderPanel('report', { preset: 'custom', startDate: '2026-12-01', endDate: '2026-12-05' });

    const today = toLocalDateString(new Date());
    expect(screen.getByLabelText('截止日期')).toHaveAttribute('max', today);
    expect(screen.getByLabelText('起始日期')).toHaveAttribute('max', '2026-12-05');
    expect(screen.getByLabelText('截止日期')).toHaveAttribute('min', '2026-12-01');
  });

  it('起始日期改晚于截止日期时自动收敛为同一天', () => {
    const { onChange } = renderPanel('report', {
      preset: 'custom', startDate: '2026-12-01', endDate: '2026-12-05',
    });

    fireEvent.change(screen.getByLabelText('起始日期'), { target: { value: '2026-12-08' } });

    expect(onChange).toHaveBeenCalledWith({ startDate: '2026-12-08', endDate: '2026-12-08' });
  });

  it('历史脏值造成的倒置区间给出提示', () => {
    renderPanel('report', { preset: 'custom', startDate: '2026-12-08', endDate: '2026-12-05' });
    expect(screen.getByRole('alert')).toHaveTextContent('起始日期不能晚于截止日期');
  });

  it('同一字段在不同子模块上可选值一致（算法选项不随 tab 变化）', () => {
    const { unmount } = renderPanel('trader');
    expect(screen.getByRole('button', { name: '算法' })).toBeEnabled();
    unmount();

    renderPanel('analysis');
    // Analysis 同样消费算法筛选，且不再退化为单选
    expect(screen.getByRole('button', { name: '算法' })).toBeEnabled();
  });

  it('监控指标不在共用面板（属展示偏好，已移回 Monitoring 视图）', () => {
    renderPanel('monitoring');
    expect(screen.queryByRole('button', { name: '监控指标' })).not.toBeInTheDocument();
  });

  it('排序方向并入排序控件（同一 FrozenField 内切换）', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('trader', { sort: 'date:desc' });

    await user.click(screen.getByRole('button', { name: '切换排序方向' }));
    expect(onChange).toHaveBeenCalledWith({ sort: 'date:asc' });

    const sortGroup = screen.getByRole('group', { name: '排序' });
    await user.click(within(sortGroup).getByRole('button', { name: '完成率' }));
    expect(onChange).toHaveBeenLastCalledWith({ sort: 'completion:desc' });
  });
});

describe('UnifiedFilterPanel 操作', () => {
  it('应用与重置按钮回调', async () => {
    const user = userEvent.setup();
    const { onApply, onReset } = renderPanel('analysis');

    await user.click(screen.getByRole('button', { name: 'Analyze' }));
    expect(onApply).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '清空筛选' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('Brief 变更即生效：面板不再提供重复的「生成简报」按钮', () => {
    renderPanel('brief');

    expect(screen.getByText(/变更即生效/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '生成简报' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Analyze' })).not.toBeInTheDocument();
  });

  it('Scorecard 在页内计算：面板不再提供重复的主操作按钮', () => {
    renderPanel('scorecard');

    expect(screen.getByText(/页内手动计算/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '计算评分卡' })).not.toBeInTheDocument();
  });
});
