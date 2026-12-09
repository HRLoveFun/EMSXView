import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UnifiedFilterPanel } from '../components/UnifiedFilterPanel';
import { DEFAULT_UNIFIED_FILTERS } from '../lib/unified-filters';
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
    // 适用字段仍可交互（分段控件是 role=group，其内部按钮可点击）
    const granularity = screen.getByRole('group', { name: '聚合粒度' });
    expect(within(granularity).getByRole('button', { name: '按日' })).toBeEnabled();
  });

  it('冻结字段点击不触发 onChange（不能只靠视觉）', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPanel('monitoring');

    await user.click(screen.getByRole('button', { name: '算法' }));

    expect(onChange).not.toHaveBeenCalled();
    // 弹层也不应打开
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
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

  it('日期在非自定义期间下冻结', () => {
    renderPanel('report', { preset: 'day' });
    expect(screen.getByLabelText('起始日期')).toBeDisabled();
    expect(screen.getByLabelText('截止日期')).toBeDisabled();
  });

  it('切到自定义期间后日期可编辑', () => {
    renderPanel('report', { preset: 'custom' });
    expect(screen.getByLabelText('起始日期')).toBeEnabled();
    expect(screen.getByLabelText('截止日期')).toBeEnabled();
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
