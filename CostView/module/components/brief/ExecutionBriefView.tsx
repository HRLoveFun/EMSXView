import { useMemo, useState } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FileText, Loader2, RefreshCw } from 'lucide-react';
import {
  fetchDataFreshness,
  fetchExecutionBrief,
  fetchTraderFilterOptions,
  type ExecutionBriefQuery,
  type TcaDataFreshness,
} from '../../services/api';
import { createDefaultCostViewConfig, thresholdsToPayload } from '../../lib/thresholds';
import type { BriefPeriodPreset, CostViewConfig } from '../../types';
import { DateField } from '../DateField';
import { FilterSummaryBar, type FilterSummaryChip } from '../FilterSummaryBar';
import { SearchableSelect } from '../SearchableSelect';
import { SegmentedField } from '../SegmentedField';
import { AnomalyPanel, CompletionBucketsTable, DataAvailabilityPanel, DimensionMixTable, SideSplitTable, TopOrdersTable } from './BriefTables';
import { BriefKpiCards } from './BriefKpiCards';

const PERIOD_OPTIONS: Array<{ value: BriefPeriodPreset; label: string; title: string }> = [
  { value: 'day', label: '每日', title: '最近一个有数据的交易日' },
  { value: 'week', label: '每周', title: '上周一至上周日（与 TCA 报告同一预设）' },
  { value: 'month', label: '每月', title: '上一个自然月' },
  { value: 'quarter', label: '每季', title: '上一个自然季度' },
  { value: 'year', label: '每年', title: '去年全年' },
  { value: 'custom', label: '自定义', title: '指定起始与截止日期' },
];

const SIDE_OPTIONS = [
  { value: 'BUY', label: '买入' },
  { value: 'SELL', label: '卖出' },
];

const TOP_N_OPTIONS = [
  { value: '5', label: 'Top 5' },
  { value: '10', label: 'Top 10' },
  { value: '20', label: 'Top 20' },
];

const FRESHNESS_LABELS: Record<TcaDataFreshness['status'], string> = {
  ok: '正常',
  warn: '滞后',
  fail: '异常',
};

const FRESHNESS_TONES: Record<TcaDataFreshness['status'], string> = {
  ok: 'text-emerald-600',
  warn: 'text-amber-600',
  fail: 'text-red-600',
};

/** ``YYYYMMDD`` → ``YYYY-MM-DD``；其它值原样展示。 */
function formatFreshnessDate(value: string | null): string {
  if (!value) return '—';
  return /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : value;
}

type OrderMetric = 'by_arrival' | 'by_unfilled' | 'by_opportunity';

interface BriefFilterForm {
  traders: string[];
  tickers: string[];
  exchanges: string[];
  sides: string[];
  strategyTypes: string[];
  algos: string[];
  brokers: string[];
}

const EMPTY_FILTERS: BriefFilterForm = {
  traders: [], tickers: [], exchanges: [], sides: [],
  strategyTypes: [], algos: [], brokers: [],
};

/** 维度筛选在「已选」摘要条中的展示名与取值格式化。 */
const SIDE_LABELS: Record<string, string> = { BUY: '买入', SELL: '卖出' };

const DIMENSION_CHIPS: Array<{
  key: keyof BriefFilterForm;
  label: string;
  format?: (value: string) => string;
}> = [
  { key: 'traders', label: '交易员' },
  { key: 'tickers', label: '标的' },
  { key: 'exchanges', label: '市场' },
  { key: 'sides', label: '方向', format: (value) => SIDE_LABELS[value] ?? value },
  { key: 'strategyTypes', label: '策略类型' },
  { key: 'algos', label: 'Algo' },
  { key: 'brokers', label: 'Broker' },
];

/** 摘要条最多展示 2 个名称，其余折叠为 +N，避免长列表撑高筛选区。 */
function summarizeValues(values: string[]): string {
  const names = values.slice(0, 2).join(', ');
  return values.length > 2 ? `${names} +${values.length - 2}` : names;
}

/** 两个筛选值集合是否等价（顺序无关）。 */
function sameValues(left?: readonly string[], right?: readonly string[]): boolean {
  const a = [...(left ?? [])].sort();
  const b = [...(right ?? [])].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** 表单复数键 → 请求单数键：筛选序列化只保留这一份实现。 */
function filtersToQuery(filters: BriefFilterForm): Pick<
  ExecutionBriefQuery,
  'trader' | 'ticker' | 'exchange' | 'side' | 'strategyType' | 'algo' | 'broker'
> {
  return {
    trader: filters.traders,
    ticker: filters.tickers,
    exchange: filters.exchanges,
    side: filters.sides,
    strategyType: filters.strategyTypes,
    algo: filters.algos,
    broker: filters.brokers,
  };
}

/** 执行简报主视图（230）：期间选择 + 订单级摘要 + 待处理订单 + 数据缺口。 */
export function ExecutionBriefView({ config }: { config?: CostViewConfig } = {}) {
  const rules = useMemo(
    () => config?.rules ?? createDefaultCostViewConfig().rules,
    [config?.rules],
  );
  const [preset, setPreset] = useState<BriefPeriodPreset>('day');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [filters, setFilters] = useState<BriefFilterForm>(EMPTY_FILTERS);
  const [topN, setTopN] = useState(10);
  const [applied, setApplied] = useState<ExecutionBriefQuery>({
    preset: 'day', topN: 10, thresholds: thresholdsToPayload(rules),
  });
  const [metric, setMetric] = useState<OrderMetric>('by_arrival');
  const [formError, setFormError] = useState<string | null>(null);

  const options = useAsyncData('brief-filter-options', () => fetchTraderFilterOptions());
  // 数据就绪标识：走独立的新鲜度端点，不继承 Analysis 的筛选条件。
  const freshness = useAsyncData('tca-data-freshness', () => fetchDataFreshness());
  const queryKey = applied.preset === 'custom'
    && (!applied.startDate || !applied.endDate)
    ? null
    : JSON.stringify(applied);
  const brief = useAsyncData(queryKey, () => fetchExecutionBrief(applied));

  const patch = (update: Partial<BriefFilterForm>) =>
    setFilters((current) => ({ ...current, ...update }));

  // 「已选」摘要条：标签集中展示在筛选区底部，不再逐个堆在下拉框下方挤动布局。
  const filterChips: FilterSummaryChip[] = DIMENSION_CHIPS.flatMap(({ key, label, format }) => {
    const values = filters[key];
    if (!values.length) return [];
    return [{
      key,
      label: `${label}：${summarizeValues(values.map((value) => format?.(value) ?? value))}`,
      onRemove: () => patch({ [key]: [] } as Partial<BriefFilterForm>),
    }];
  });

  // 草稿与已生效口径不一致时提示：筛选需点击「生成简报」才作用于结果。
  const filtersDirty = preset !== applied.preset
    || (preset === 'custom'
      && (startDate !== (applied.startDate ?? '') || endDate !== (applied.endDate ?? '')))
    || topN !== applied.topN
    || !sameValues(filters.traders, applied.trader)
    || !sameValues(filters.tickers, applied.ticker)
    || !sameValues(filters.exchanges, applied.exchange)
    || !sameValues(filters.sides, applied.side)
    || !sameValues(filters.strategyTypes, applied.strategyType)
    || !sameValues(filters.algos, applied.algo)
    || !sameValues(filters.brokers, applied.broker);

  const changePreset = (value: BriefPeriodPreset) => {
    setPreset(value);
    setFormError(null);
    if (value !== 'custom') {
      // 相对期间无需额外输入：直接生效，保持「选每日/每周即刷新」的直觉。
      // 同时并入当前维度草稿与条数，避免「已选」摘要条与结果口径不一致。
      setApplied((current) => ({
        ...current,
        preset: value,
        startDate: undefined,
        endDate: undefined,
        topN,
        ...filtersToQuery(filters),
      }));
    }
  };

  const generate = () => {
    if (preset === 'custom') {
      if (!startDate || !endDate) {
        setFormError('自定义区间需同时选择起始日期与截止日期。');
        return;
      }
      if (startDate > endDate) {
        setFormError('起始日期不能晚于截止日期。');
        return;
      }
    }
    setFormError(null);
    setApplied({
      preset,
      startDate: preset === 'custom' ? startDate : undefined,
      endDate: preset === 'custom' ? endDate : undefined,
      topN,
      thresholds: thresholdsToPayload(rules),
      // 表单用复数键（traders/tickers…），请求契约用单数键（trader/ticker…），
      // 必须经 filtersToQuery 显式映射；直接展开 filters 会把筛选静默丢掉。
      ...filtersToQuery(filters),
    });
  };

  const data = brief.data;
  // 筛选下拉是可选增强：其加载不阻塞主查询（否则选项接口慢会卡住「生成简报」）
  const loading = brief.isLoading;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <FileText className="h-4 w-4" />
                执行简报
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                订单级执行摘要：概览、完成、成本、待处理订单与数据缺口。期间可选每日 / 每周 / 每月 / 每季 / 每年或自定义区间。
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">数据新鲜度</span>
                {freshness.isLoading ? (
                  <span>加载中…</span>
                ) : freshness.error || !freshness.data ? (
                  <span className="text-amber-600">不可用</span>
                ) : (
                  <>
                    <span className={FRESHNESS_TONES[freshness.data.status]}>
                      {FRESHNESS_LABELS[freshness.data.status]}
                    </span>
                    <span>最新 {formatFreshnessDate(freshness.data.latest_date)}</span>
                    <span>滞后 {freshness.data.lag_business_days ?? '—'} 个交易日</span>
                    <span>· 检查于 {new Date(freshness.data.checked_at).toLocaleTimeString()}</span>
                  </>
                )}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Button onClick={generate} disabled={loading}>
                <RefreshCw className={`mr-2 h-4 w-4 ${brief.isLoading ? 'animate-spin' : ''}`} />
                生成简报
              </Button>
              {filtersDirty && (
                <span className="text-[11px] text-amber-600">筛选已修改，生成后生效</span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <SegmentedField
              label="期间"
              ariaLabel="执行简报期间"
              options={PERIOD_OPTIONS}
              value={preset}
              onChange={(value) => changePreset(value as BriefPeriodPreset)}
            />
            {preset === 'custom' && (
              <>
                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">起始日期</span>
                  <DateField label="起始日期" value={startDate} onChange={setStartDate} />
                </div>
                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">截止日期</span>
                  <DateField label="截止日期" value={endDate} onChange={setEndDate} />
                </div>
              </>
            )}
            <SegmentedField
              label="方向"
              ariaLabel="方向筛选"
              options={SIDE_OPTIONS}
              value={filters.sides}
              multiple
              onChange={(value) => patch({ sides: Array.isArray(value) ? value : [value] })}
            />
            <SegmentedField
              label="条数"
              ariaLabel="Top 订单条数"
              options={TOP_N_OPTIONS}
              value={String(topN)}
              onChange={(value) => setTopN(Number(value))}
            />
          </div>

          <div className="flex flex-wrap items-end gap-3 border-t border-muted pt-3">
            <SearchableSelect
              label="交易员"
              showSelectedChips={false}
              options={options.data?.traders ?? []}
              value={filters.traders}
              onChange={(values) => patch({ traders: values })}
              triggerClassName="w-44"
            />
            <SearchableSelect
              label="标的"
              showSelectedChips={false}
              options={options.data?.symbols ?? []}
              value={filters.tickers}
              onChange={(values) => patch({ tickers: values })}
              allowCustom
              triggerClassName="w-56"
            />
            <SearchableSelect
              label="市场"
              showSelectedChips={false}
              options={options.data?.exchanges ?? []}
              value={filters.exchanges}
              onChange={(values) => patch({ exchanges: values })}
              triggerClassName="w-40"
            />
            <SearchableSelect
              label="策略类型"
              showSelectedChips={false}
              options={options.data?.strategy_types ?? []}
              value={filters.strategyTypes}
              onChange={(values) => patch({ strategyTypes: values })}
              triggerClassName="w-44"
            />
            <SearchableSelect
              label="Algo"
              showSelectedChips={false}
              options={options.data?.algos ?? []}
              value={filters.algos}
              onChange={(values) => patch({ algos: values })}
              triggerClassName="w-44"
            />
            <SearchableSelect
              label="Broker"
              showSelectedChips={false}
              options={options.data?.brokers ?? []}
              value={filters.brokers}
              onChange={(values) => patch({ brokers: values })}
              triggerClassName="w-44"
            />
          </div>

          <FilterSummaryBar
            chips={filterChips}
            onClearAll={filterChips.length ? () => setFilters(EMPTY_FILTERS) : undefined}
            emptyLabel={
              filtersDirty
                ? '未设置维度筛选（点击「生成简报」后恢复全部数据）'
                : '未设置维度筛选（默认全部数据）'
            }
          />
        </CardContent>
      </Card>

      {formError && (
        <Alert variant="destructive">
          <AlertTitle>筛选条件不完整</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}

      {brief.error && (
        <Alert variant="destructive">
          <AlertTitle>执行简报加载失败</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{brief.error.message}</span>
            <Button variant="outline" size="sm" onClick={brief.reload}>重试</Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && !data && (
        <div className="flex h-32 items-center justify-center gap-2 rounded-xl border border-dashed text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在生成执行简报…
        </div>
      )}

      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
            <div className="text-sm font-medium text-foreground">
              {data.period.label} · {data.period.start_date} ~ {data.period.end_date}
              {data.period.as_of_date && (
                <span className="ml-2 text-xs font-normal">数据截至 {data.period.as_of_date}</span>
              )}
            </div>
            <div>
              口径 v{data.spec_version} · 订单 {data.coverage.orders.toLocaleString()} · 标的 {data.coverage.symbols.toLocaleString()}
              {data.coverage.fx_missing_orders > 0 && (
                <span className="ml-2 text-amber-600">
                  · USD 未换算 {data.coverage.fx_missing_orders} 单
                </span>
              )}
            </div>
          </div>

          {data.data_source_warning && (
            <Alert>
              <AlertTitle>数据源提示</AlertTitle>
              <AlertDescription>{data.data_source_warning}</AlertDescription>
            </Alert>
          )}

          <BriefKpiCards brief={data} />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <SideSplitTable sides={data.sides} total={data.overview} />
            <CompletionBucketsTable buckets={data.completion_buckets} />
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <DimensionMixTable title="策略类型分布" rows={data.strategy_mix} />
            <DimensionMixTable title="算法分布" rows={data.algo_mix} />
            <DimensionMixTable title="交易员分布" rows={data.top_traders} />
            <DimensionMixTable title="券商分布" rows={data.broker_mix} />
          </div>

          <TopOrdersTable
            topOrders={data.top_orders}
            metric={metric}
            onMetricChange={setMetric}
          />

          <AnomalyPanel anomaly={data.anomaly} />
          <DataAvailabilityPanel items={data.data_availability} notes={data.notes} />
        </>
      )}
    </div>
  );
}
