import { useMemo } from 'react';
import { Lock, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import {
  defaultCustomRange,
  isCompleteRange,
  localToday,
  normalizeCustomRange,
} from '../lib/date-range';
import type {
  CostViewModuleTab,
  CostViewUnifiedFilters,
  FilterFieldKey,
  FilterOptionSet,
  FilterPeriodPreset,
} from '../types';
import { DateRangeField } from './DateRangeField';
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
 * 不适用的**维度字段**视觉冻结（置灰 + 锁标 + 原因提示）且**实际不可输入**
 * —— 控件 disabled + 回调短路 + 模块级写入守卫，三重保证。
 *
 * 时间范围是唯一例外：不在当前页签消费时整组不渲染（下拉 + 日期区间），
 * 日期区间只在「本页用日期取数且当前处于自定义区间」时出现 —— 被预设接管
 * 的两个输入框常驻只会占据版面并给出两个锁标，不如让「自定义」一键展开。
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

  /**
   * 冻结字段的写入一律丢弃（视觉之外的真实阻断）。
   *
   * 适用性按**合并后**的筛选态判定：同一批 patch 内字段会互相影响
   * （如 preset→custom 之后日期才可写），按渲染时的旧值判定会把日期丢弃。
   */
  const update = (patch: Partial<CostViewUnifiedFilters>) => {
    const candidate = { ...filters, ...patch };
    const allowed: Partial<CostViewUnifiedFilters> = {};
    for (const [key, value] of Object.entries(patch) as Array<[FilterFieldKey, unknown]>) {
      if (!isFieldApplicable(activeTab, key, candidate)) continue;
      Object.assign(allowed, { [key]: value });
    }
    if (Object.keys(allowed).length) onChange(allowed);
  };

  const presetOptions: Array<SegmentedOption<string>> = presetOptionsFor(activeTab).map((value) => ({
    value,
    label: PRESET_LABELS[value],
  }));

  const today = localToday();
  // 期间只在消费预设的页签出现；日期区间只在真正用日期取数时出现
  const showPreset = presetOptions.length > 0;
  const showDateRange = applicable.startDate || applicable.endDate;
  const showGranularity = applicable.granularity;
  // 跨页签遗留的预设（如 Brief 的 today 落到 Report）不显示为已选，避免下拉空文本
  const presetValue = presetOptions.some((option) => option.value === filters.preset)
    ? filters.preset
    : '';
  const rangeRequired = filters.preset === 'custom';
  const rangeError = !showDateRange
    ? null
    : filters.startDate && filters.endDate && filters.startDate > filters.endDate
      ? '起始日期不能晚于截止日期'
      : rangeRequired && (!filters.startDate || !filters.endDate)
        ? '请同时选择起始与截止日期'
        : null;
  const rangeHint = showDateRange && !rangeRequired && !filters.startDate && !filters.endDate
    ? '留空表示不限日期'
    : null;
  const showTimeRow = showPreset || showDateRange || showGranularity;

  /** 切到「自定义」时补齐可查询区间：空区间会让 Brief 不发请求、Report 静默回落最近数据日 */
  const changePreset = (value: FilterPeriodPreset) => {
    if (value === 'custom' && !isCompleteRange(filters)) {
      update({ preset: value, ...defaultCustomRange(today) });
      return;
    }
    update({ preset: value });
  };

  /** 日期写入前统一归一化：未来日期截断到今天，起止倒置以刚改动的一端为准 */
  const changeRange = (patch: { startDate?: string; endDate?: string }) => {
    update(normalizeCustomRange(filters, patch, today));
  };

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

        {/* ── 时间范围：下拉选预设，选「自定义」后在右侧展开日期区间 ── */}
        {showTimeRow ? (
          <div className="flex flex-wrap items-start gap-3">
            {showPreset ? (
              <FrozenField fieldKey="preset" applicable={applicable.preset} activeTab={activeTab}>
                <div className="space-y-1">
                  <span id="filter-time-range-label" className="text-xs text-muted-foreground">
                    时间范围
                  </span>
                  <Select
                    value={presetValue}
                    disabled={!applicable.preset}
                    onValueChange={(value) => changePreset(value as FilterPeriodPreset)}
                  >
                    <SelectTrigger
                      aria-labelledby="filter-time-range-label"
                      className="h-9 w-44 text-xs"
                    >
                      <SelectValue placeholder="选择时间范围" />
                    </SelectTrigger>
                    <SelectContent>
                      {presetOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </FrozenField>
            ) : null}
            {showDateRange ? (
              <DateRangeField
                startValue={filters.startDate}
                endValue={filters.endDate}
                max={today}
                error={rangeError}
                hint={rangeHint}
                onChange={changeRange}
              />
            ) : null}
            {showGranularity ? (
              <div className="space-y-1">
                <span id="filter-granularity-label" className="text-xs text-muted-foreground">
                  聚合粒度
                </span>
                <Select
                  value={filters.granularity}
                  onValueChange={(value) => update({ granularity: value as 'day' | 'week' | 'month' })}
                >
                  <SelectTrigger
                    aria-labelledby="filter-granularity-label"
                    className="h-9 w-32 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {GRANULARITY_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>
        ) : null}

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
