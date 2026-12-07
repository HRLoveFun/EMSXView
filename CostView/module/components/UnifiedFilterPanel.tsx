import { useMemo } from 'react';
import { Lock, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@shared/lib/utils';
import { ALL_TCA_METRICS } from '../lib/monitoring-metrics';
import {
  APPLY_LABELS,
  FILTER_FIELD_META,
  TAB_LABELS,
  frozenReason,
  isFieldApplicable,
  isImmediateTab,
  presetOptionsFor,
} from '../lib/filter-capabilities';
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

const COMPLETION_OPTIONS: Array<SegmentedOption<string>> = [
  { value: '', label: '全部' },
  { value: 'lt50', label: '<50%' },
  { value: '50to80', label: '50–80%' },
  { value: '80to100', label: '80–100%' },
  { value: 'eq100', label: '=100%' },
  { value: 'gt100', label: '>100%' },
];

const QUALITY_OPTIONS: Array<SegmentedOption<string>> = [
  { value: 'all', label: '全部' },
  { value: 'clean', label: '干净' },
  { value: 'overfill', label: '超成交' },
  { value: 'cost_missing', label: '成本缺失' },
  { value: 'par_suspect', label: '参与率存疑' },
  { value: 'single_fill', label: '单笔成交' },
];

const SORT_OPTIONS: Array<SegmentedOption<string>> = [
  { value: 'date', label: '日期' },
  { value: 'completion', label: '完成率' },
  { value: 'arrival_bps', label: 'arrival' },
  { value: 'opp_cost', label: '机会成本' },
  { value: 'notional', label: '金额' },
  { value: 'route_count', label: '路由数' },
];

// 对比维度标签用中文，避免与「Broker」维度筛选同名造成同名控件歧义
const COHORT_OPTIONS: Array<SegmentedOption<string>> = [
  { value: 'broker', label: '按券商' },
  { value: 'strategy', label: '按策略' },
  { value: 'broker_strategy', label: '券商 × 策略' },
  { value: 'asset_class', label: '资产类别' },
  { value: 'time_of_day', label: '交易时段' },
  { value: 'liquidity_adv20', label: '流动性' },
  { value: 'volatility', label: '波动率' },
];

const LIMIT_OPTIONS: Array<SegmentedOption<string>> = [
  { value: '25', label: '25' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
  { value: '200', label: '200' },
];

const TOP_N_OPTIONS: Array<SegmentedOption<string>> = [
  { value: '5', label: 'Top 5' },
  { value: '10', label: 'Top 10' },
  { value: '20', label: 'Top 20' },
];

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

  const presetValues = presetOptionsFor(activeTab);
  const presetOptions: Array<SegmentedOption<string>> = presetValues.map((value) => ({
    value,
    label: PRESET_LABELS[value],
  }));

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">
            筛选条件
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              当前子模块：{TAB_LABELS[activeTab]}
              {isImmediateTab(activeTab) ? '（变更即生效）' : '（点击应用后生效）'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onReset}>
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
              清空筛选
            </Button>
            <Button size="sm" onClick={onApply} disabled={isLoading}>
              <RefreshCw className={cn('mr-1 h-3.5 w-3.5', isLoading && 'animate-spin')} />
              {APPLY_LABELS[activeTab]}
            </Button>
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

        {/* ── 订单号与规模 ── */}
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
          <FrozenField fieldKey="limit" applicable={applicable.limit} activeTab={activeTab}>
            <SegmentedField
              label="每页条数"
              ariaLabel="每页条数"
              options={LIMIT_OPTIONS}
              value={String(filters.limit)}
              disabled={!applicable.limit}
              onChange={(value) => update({ limit: Number(value) })}
            />
          </FrozenField>
          <FrozenField fieldKey="topN" applicable={applicable.topN} activeTab={activeTab}>
            <SegmentedField
              label="重点订单条数"
              ariaLabel="重点订单条数"
              options={TOP_N_OPTIONS}
              value={String(filters.topN)}
              disabled={!applicable.topN}
              onChange={(value) => update({ topN: Number(value) })}
            />
          </FrozenField>
          <FrozenField fieldKey="warningOnly" applicable={applicable.warningOnly} activeTab={activeTab}>
            <label className="flex h-9 items-center gap-2 text-xs">
              <input
                type="checkbox"
                aria-label="仅看异常"
                checked={filters.warningOnly}
                disabled={!applicable.warningOnly}
                onChange={(event) => update({ warningOnly: event.target.checked })}
              />
              仅看异常
            </label>
          </FrozenField>
          <FrozenField fieldKey="metrics" applicable={applicable.metrics} activeTab={activeTab}>
            <SearchableSelect
              label="监控指标"
              options={ALL_TCA_METRICS}
              value={filters.metrics}
              disabled={!applicable.metrics}
              onChange={(values) => update({ metrics: values })}
              placeholder="搜索或选择指标…"
              emptyLabel="全部指标"
              columns={3}
              triggerClassName="w-56"
            />
          </FrozenField>
        </div>

        {/* ── 子模块专属 ── */}
        <div className="flex flex-wrap items-end gap-3 border-t border-muted pt-3">
          <FrozenField fieldKey="completionBucket" applicable={applicable.completionBucket} activeTab={activeTab}>
            <SegmentedField
              label="完成率区间"
              ariaLabel="完成率区间"
              options={COMPLETION_OPTIONS}
              value={filters.completionBucket}
              disabled={!applicable.completionBucket}
              onChange={(value) => update({ completionBucket: value as CostViewUnifiedFilters['completionBucket'] })}
            />
          </FrozenField>
          <FrozenField fieldKey="quality" applicable={applicable.quality} activeTab={activeTab}>
            <SegmentedField
              label="质量筛选"
              ariaLabel="质量筛选"
              options={QUALITY_OPTIONS}
              value={filters.quality}
              disabled={!applicable.quality}
              onChange={(value) => update({ quality: value as CostViewUnifiedFilters['quality'] })}
            />
          </FrozenField>
          <FrozenField fieldKey="sort" applicable={applicable.sort} activeTab={activeTab}>
            <SegmentedField
              label="排序"
              ariaLabel="排序"
              options={SORT_OPTIONS}
              value={filters.sort}
              disabled={!applicable.sort}
              onChange={(value) => update({ sort: value as CostViewUnifiedFilters['sort'] })}
            />
          </FrozenField>
          <FrozenField fieldKey="cohort" applicable={applicable.cohort} activeTab={activeTab}>
            <SegmentedField
              label="对比维度"
              ariaLabel="对比维度"
              options={COHORT_OPTIONS}
              value={filters.cohort}
              disabled={!applicable.cohort}
              onChange={(value) => update({ cohort: value as CostViewUnifiedFilters['cohort'] })}
            />
          </FrozenField>
          <FrozenField fieldKey="minSampleSize" applicable={applicable.minSampleSize} activeTab={activeTab}>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">最小样本量</Label>
              <Input
                aria-label="最小样本量"
                type="number"
                className="h-9 w-28 text-xs"
                value={filters.minSampleSize}
                disabled={!applicable.minSampleSize}
                onChange={(event) => update({ minSampleSize: Number(event.target.value) || 1 })}
              />
            </div>
          </FrozenField>
          <FrozenField fieldKey="maxOrders" applicable={applicable.maxOrders} activeTab={activeTab}>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">扫描订单上限</Label>
              <Input
                aria-label="扫描订单上限"
                type="number"
                className="h-9 w-32 text-xs"
                value={filters.maxOrders}
                disabled={!applicable.maxOrders}
                onChange={(event) => update({ maxOrders: Number(event.target.value) || 2000 })}
              />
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
