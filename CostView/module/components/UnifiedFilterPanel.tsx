import { useMemo } from 'react';
import { Lock, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@shared/lib/utils';
import {
  FILTER_FIELD_META,
  TAB_LABELS,
  filterApplyMode,
  frozenReason,
  isFieldApplicable,
  panelActionLabel,
  presetOptionsFor,
  type FilterApplyMode,
} from '../lib/filter-capabilities';
import { parseSort } from '../lib/unified-filters';
import type {
  CostViewModuleTab,
  CostViewUnifiedFilters,
  FilterFieldKey,
  FilterOptionSet,
  FilterPeriodPreset,
} from '../types';
import { DateField } from './DateField';
import { SearchableSelect } from './SearchableSelect';
import { SegmentedField, type SegmentedOption } from './SegmentedField';

const PRESET_LABELS: Record<FilterPeriodPreset, string> = {
  today: '当天',
  prev: '上一交易日',
  day: '最近数据日',
  week: '上周',
  month: '上月',
  quarter: '上季度',
  year: '去年',
  custom: '自定义',
};

const GRANULARITY_OPTIONS: Array<SegmentedOption<'day' | 'week' | 'month'>> = [
  { value: 'day', label: '按日' },
  { value: 'week', label: '按周' },
  { value: 'month', label: '按月' },
];

const SIDE_OPTIONS: Array<SegmentedOption<string>> = [
  { value: 'BUY', label: '买入' },
  { value: 'SELL', label: '卖出' },
];

/** 排序键（方向并入同一控件的切换按钮，不再单独成字段）。 */
const SORT_KEY_OPTIONS: Array<SegmentedOption<string>> = [
  { value: 'date', label: '日期' },
  { value: 'completion', label: '完成率' },
  { value: 'arrival_bps', label: 'arrival' },
  { value: 'opp_cost', label: '机会成本' },
  { value: 'notional', label: '金额' },
  { value: 'route_count', label: '路由数' },
];

/** 各生效方式在面板标题旁的提示。 */
const APPLY_HINTS: Record<FilterApplyMode, string> = {
  immediate: '变更即生效',
  panel: '点击 Analyze 后生效',
  view: '修改后在页内手动计算',
  none: '本页不使用筛选条件',
};

interface UnifiedFilterPanelProps {
  activeTab: CostViewModuleTab;
  filters: CostViewUnifiedFilters;
  options: FilterOptionSet;
  isLoading?: boolean;
  /** 写入统一筛选态；冻结字段的写入会被面板与模块守卫双重拒绝 */
  onChange: (patch: Partial<CostViewUnifiedFilters>) => void;
  onApply: () => void;
  onReset: () => void;
}

/**
 * 模块级共用筛选面板：整个 CostView 只有这一块筛选区。
 *
 * 字段是否可用完全由 `isFieldApplicable` 判定（唯一能力矩阵）：
 * 不适用的字段视觉冻结（置灰 + 锁标 + 原因提示）且**实际不可输入**
 * —— 控件 disabled + 回调短路 + 模块级写入守卫，三重保证。
 *
 * 只放跨子模块通用的筛选；单子模块专属能力已移除（见 filter-capabilities）。
 */
export function UnifiedFilterPanel({
  activeTab,
  filters,
  options,
  isLoading = false,
  onChange,
  onApply,
  onReset,
}: UnifiedFilterPanelProps) {
  const applicable = useMemo(() => {
    const map = {} as Record<FilterFieldKey, boolean>;
    for (const key of Object.keys(FILTER_FIELD_META) as FilterFieldKey[]) {
      map[key] = isFieldApplicable(activeTab, key, filters);
    }
    return map;
  }, [activeTab, filters]);

  /** 冻结字段的写入一律丢弃：视觉之外的真实阻断 */
  const update = (patch: Partial<CostViewUnifiedFilters>) => {
    const allowed: Partial<CostViewUnifiedFilters> = {};
    for (const [key, value] of Object.entries(patch) as Array<[FilterFieldKey, unknown]>) {
      if (!applicable[key]) continue;
      Object.assign(allowed, { [key]: value });
    }
    if (Object.keys(allowed).length) onChange(allowed);
  };

  const presetOptions: Array<SegmentedOption<string>> = presetOptionsFor(activeTab).map((value) => ({
    value,
    label: PRESET_LABELS[value],
  }));

  const sort = parseSort(filters.sort);
  const setSort = (key: string, dir: 'asc' | 'desc') => update({ sort: `${key}:${dir}` });

  const applyMode = filterApplyMode(activeTab);
  const actionLabel = panelActionLabel(activeTab);

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">
            筛选条件
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              当前子模块：{TAB_LABELS[activeTab]}（{APPLY_HINTS[applyMode]}）
            </span>
          </div>
          <div className="flex items-center gap-2">
            {applyMode !== 'none' && (
              <Button variant="outline" size="sm" onClick={onReset}>
                <RotateCcw className="mr-1 h-3.5 w-3.5" />
                清空筛选
              </Button>
            )}
            {actionLabel && (
              <Button size="sm" onClick={onApply} disabled={isLoading}>
                <RefreshCw className={cn('mr-1 h-3.5 w-3.5', isLoading && 'animate-spin')} />
                {actionLabel}
              </Button>
            )}
          </div>
        </div>

        {/* ── 时间范围 ── */}
        <div className="flex flex-wrap items-end gap-3">
          <FrozenField fieldKey="preset" applicable={applicable.preset} activeTab={activeTab}>
            <SegmentedField
              label="期间"
              ariaLabel="期间"
              options={presetOptions}
              value={filters.preset}
              disabled={!applicable.preset}
              onChange={(value) => update({ preset: value as FilterPeriodPreset })}
            />
          </FrozenField>
          <FrozenField fieldKey="startDate" applicable={applicable.startDate} activeTab={activeTab}>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">起始日期</Label>
              <DateField
                label="起始日期"
                value={filters.startDate}
                disabled={!applicable.startDate}
                onChange={(value) => update({ startDate: value })}
              />
            </div>
          </FrozenField>
          <FrozenField fieldKey="endDate" applicable={applicable.endDate} activeTab={activeTab}>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">截止日期</Label>
              <DateField
                label="截止日期"
                value={filters.endDate}
                disabled={!applicable.endDate}
                onChange={(value) => update({ endDate: value })}
              />
            </div>
          </FrozenField>
          <FrozenField fieldKey="granularity" applicable={applicable.granularity} activeTab={activeTab}>
            <SegmentedField
              label="聚合粒度"
              ariaLabel="聚合粒度"
              options={GRANULARITY_OPTIONS}
              value={filters.granularity}
              disabled={!applicable.granularity}
              onChange={(value) => update({ granularity: value as 'day' | 'week' | 'month' })}
            />
          </FrozenField>
        </div>

        {/* ── 维度筛选（同一字段跨子模块逻辑与可选值统一） ── */}
        <div className="grid grid-cols-2 items-end gap-3 border-t border-muted pt-3 md:grid-cols-4 xl:grid-cols-7">
          <FrozenField fieldKey="exchanges" applicable={applicable.exchanges} activeTab={activeTab}>
            <SearchableSelect
              label="市场"
              options={options.exchanges}
              value={filters.exchanges}
              disabled={!applicable.exchanges}
              onChange={(values) => update({ exchanges: values })}
              recentScope="unified.exchanges"
              placeholder="全部市场"
              emptyLabel="全部市场"
            />
          </FrozenField>
          <FrozenField fieldKey="traders" applicable={applicable.traders} activeTab={activeTab}>
            <SearchableSelect
              label="交易员"
              options={options.traders}
              value={filters.traders}
              disabled={!applicable.traders}
              onChange={(values) => update({ traders: values })}
              recentScope="unified.traders"
            />
          </FrozenField>
          <FrozenField fieldKey="tickers" applicable={applicable.tickers} activeTab={activeTab}>
            <SearchableSelect
              label="标的"
              options={options.tickers}
              value={filters.tickers}
              disabled={!applicable.tickers}
              onChange={(values) => update({ tickers: values })}
              allowCustom
              recentScope="unified.tickers"
              placeholder="搜索或输入标的…"
              emptyLabel="全部标的"
            />
          </FrozenField>
          <FrozenField fieldKey="algos" applicable={applicable.algos} activeTab={activeTab}>
            <SearchableSelect
              label="算法"
              options={options.algos}
              value={filters.algos}
              disabled={!applicable.algos}
              onChange={(values) => update({ algos: values })}
              recentScope="unified.algos"
            />
          </FrozenField>
          <FrozenField fieldKey="brokers" applicable={applicable.brokers} activeTab={activeTab}>
            <SearchableSelect
              label="Broker"
              options={options.brokers}
              value={filters.brokers}
              disabled={!applicable.brokers}
              onChange={(values) => update({ brokers: values })}
              recentScope="unified.brokers"
              columns={2}
            />
          </FrozenField>
          <FrozenField fieldKey="strategyTypes" applicable={applicable.strategyTypes} activeTab={activeTab}>
            <SearchableSelect
              label="策略类型"
              options={options.strategyTypes}
              value={filters.strategyTypes}
              disabled={!applicable.strategyTypes}
              onChange={(values) => update({ strategyTypes: values })}
              recentScope="unified.strategyTypes"
            />
          </FrozenField>
          <FrozenField fieldKey="sides" applicable={applicable.sides} activeTab={activeTab}>
            <SegmentedField
              label="方向"
              ariaLabel="方向"
              options={SIDE_OPTIONS}
              value={filters.sides}
              multiple
              disabled={!applicable.sides}
              onChange={(value) => update({ sides: Array.isArray(value) ? value : [value] })}
            />
          </FrozenField>
        </div>

        {/* ── 订单号与排序 ── */}
        <div className="flex flex-wrap items-end gap-3 border-t border-muted pt-3">
          <FrozenField fieldKey="orderIds" applicable={applicable.orderIds} activeTab={activeTab}>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">订单号</Label>
              <Input
                aria-label="订单号"
                className="h-9 w-56 text-xs"
                placeholder="12345, 67890"
                value={filters.orderIds}
                disabled={!applicable.orderIds}
                onChange={(event) => update({ orderIds: event.target.value })}
              />
            </div>
          </FrozenField>
          <FrozenField fieldKey="sort" applicable={applicable.sort} activeTab={activeTab}>
            <div className="flex items-end gap-2">
              <SegmentedField
                label="排序"
                ariaLabel="排序"
                options={SORT_KEY_OPTIONS}
                value={sort.key}
                disabled={!applicable.sort}
                onChange={(value) => setSort(value as string, sort.dir)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 px-2"
                aria-label="切换排序方向"
                disabled={!applicable.sort}
                onClick={() => setSort(sort.key, sort.dir === 'asc' ? 'desc' : 'asc')}
              >
                {sort.dir === 'asc' ? '升序' : '降序'}
              </Button>
            </div>
          </FrozenField>
        </div>
      </CardContent>
    </Card>
  );
}

interface FrozenFieldProps {
  fieldKey: FilterFieldKey;
  applicable: boolean;
  activeTab: CostViewModuleTab;
  children: React.ReactNode;
}

/**
 * 冻结容器：视觉置灰 + 锁标 + 原因提示，并标记 aria-disabled / data-frozen
 * 供测试与辅助技术识别。控件自身的 disabled 与回调短路由各控件负责。
 */
function FrozenField({ fieldKey, applicable, activeTab, children }: FrozenFieldProps) {
  const reason = applicable ? undefined : frozenReason(activeTab, fieldKey);
  const reasonId = `frozen-reason-${fieldKey}`;
  return (
    <div
      data-testid={`filter-field-${fieldKey}`}
      data-frozen={applicable ? 'false' : 'true'}
      aria-disabled={applicable ? undefined : true}
      title={reason}
      className={cn('min-w-0', !applicable && 'opacity-55')}
    >
      {!applicable ? (
        <Lock className="mb-1 h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      ) : null}
      {children}
      {/* 原因用 aria-describedby 关联，不放进可访问名（避免与控件名重复造成歧义） */}
      {reason ? <span id={reasonId} className="sr-only">{reason}</span> : null}
    </div>
  );
}
