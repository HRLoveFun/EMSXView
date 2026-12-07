import { useEffect, useMemo, useRef, useState } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { useAutoRefresh } from '@shared/hooks/use-auto-refresh';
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
import { loadBriefAutoRefreshMs, saveBriefAutoRefreshMs } from '../../lib/storage';
import type { BriefPeriodPreset, BriefResolution, CostViewConfig } from '../../types';
import {
  DIMENSION_CHIPS,
  EMPTY_FILTERS,
  filtersToQuery,
  sameValues,
  summarizeValues,
  type BriefFilterForm,
  type OrderMetric,
} from './form-helpers';
import { DateField } from '../DateField';
import { FilterSummaryBar, type FilterSummaryChip } from '../FilterSummaryBar';
import { SearchableSelect } from '../SearchableSelect';
import { SegmentedField } from '../SegmentedField';
import { AnomalyPanel, CompletionBucketsTable, DataAvailabilityPanel, DimensionMixTable, SideSplitTable, TopOrdersTable } from './BriefTables';
import { BriefKpiCards } from './BriefKpiCards';

const PERIOD_OPTIONS: Array<{ value: BriefPeriodPreset; label: string; title: string }> = [
  { value: 'today', label: '当天', title: '所选市场的当天（市场本地日期；盘中为临时口径）' },
  { value: 'prev', label: '上一交易日', title: '所选市场的上一交易日（正式优先；正式未生成时可用当日临时）' },
  { value: 'day', label: '最近数据日', title: '正式库最近一个有数据的交易日' },
  { value: 'week', label: '每周', title: '上周一至上周日（与 TCA 报告同一预设）' },
  { value: 'month', label: '每月', title: '上一个自然月' },
  { value: 'quarter', label: '每季', title: '上一个自然季度' },
  { value: 'year', label: '每年', title: '去年全年' },
  { value: 'custom', label: '自定义', title: '指定起始与截止日期' },
];

/** 允许盘中临时口径的期间；其余期间只走正式数据。 */
const SINGLE_DAY_PRESETS: readonly BriefPeriodPreset[] = ['today', 'prev', 'day', 'custom'];

/** 轻区间：数据日变化时自动重查；月/季/年/自定义区间只提示。 */
const LIGHT_PRESETS = new Set<BriefPeriodPreset>(['today', 'prev', 'day', 'week']);

/** 请求期间 → 目标日期的差异原因（后端 resolution.reason）。 */
const RESOLUTION_REASONS: Record<string, string> = {
  formal_requested: '按正式口径查询',
  intraday_requested: '按当日临时口径查询',
  formal_has_target_date: '正式库已有该交易日，优先正式',
  formal_missing_intraday: '正式库尚无该交易日，使用当日临时',
  range_requires_formal: '区间期间仅支持正式口径，已自动降级',
  non_trading_day: '目标日为非交易日，改为查询正式库',
  intraday_missing_past_date: '该日无盘中库，回退正式库',
};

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

const REFRESH_OPTIONS = [
  { value: '60000', label: '1 分钟' },
  { value: '300000', label: '5 分钟' },
  { value: '0', label: '关闭' },
];

/** 探测结果：基线（首次）→ 无变化 / 大区间跳过 / 已重取 */
type ProbeStatus = 'baseline' | 'unchanged' | 'skipped' | 'updated';

const PROBE_LABELS: Record<ProbeStatus, string> = {
  baseline: '已就绪',
  unchanged: '数据无新版本',
  skipped: '数据已更新（大区间请手动刷新）',
  updated: '检测到新数据，已重新取数',
};

/** ``YYYYMMDD`` → ``YYYY-MM-DD``；其它值原样展示。 */
function formatFreshnessDate(value: string | null): string {
  if (!value) return '—';
  return /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : value;
}

/** 时间戳或 ISO 字符串 → 本地 ``HH:mm:ss``；非法值显示占位。 */
function formatClock(value: number | string | null): string {
  if (value === null || value === '') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString();
}

/** ``YYYYMMDD`` / ``YYYY-MM-DD`` → 日期输入框需要的 ``YYYY-MM-DD``。 */
function toDateInput(value?: string | null): string {
  if (!value) return '';
  return /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : value;
}

/** 浏览器本地日期的 ``YYYY-MM-DD``（仅用于日期输入上界，不作交易日解析）。 */
function todayInputValue(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

/** 把 resolution.requested 还原为可读的「请求期间」。 */
function describeRequested(resolution: BriefResolution): string {
  const { last, trade_date, start_date, end_date } = resolution.requested;
  if (last) {
    return PERIOD_OPTIONS.find((option) => option.value === last)?.label ?? last;
  }
  if (trade_date) return `指定交易日 ${formatFreshnessDate(trade_date)}`;
  if (start_date && end_date) {
    return `${formatFreshnessDate(start_date)} ~ ${formatFreshnessDate(end_date)}`;
  }
  return '未指定';
}

/** 执行简报主视图（230）：期间选择 + 订单级摘要 + 重点订单 + 数据缺口。 */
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
    ...filtersToQuery(EMPTY_FILTERS),
  });
  const [metric, setMetric] = useState<OrderMetric>('by_arrival');
  const [formError, setFormError] = useState<string | null>(null);

  const options = useAsyncData('brief-filter-options', () => fetchTraderFilterOptions());

  const [sourceMode, setSourceMode] = useState<'auto' | 'formal' | 'intraday'>('auto');
  const [refreshMs, setRefreshMs] = useState(() => loadBriefAutoRefreshMs());
  const [probeStatus, setProbeStatus] = useState<ProbeStatus>('baseline');
  // 上一次见到的数据日与简报重取函数：在 onData 回调里比对，避免渲染期读 ref
  const lastLatestDateRef = useRef<string | null | undefined>(undefined);
  const briefReloadRef = useRef<() => void>(() => {});

  // 数据就绪标识：走独立的新鲜度端点，不继承 Analysis 的筛选条件。
  // 探测优先：只有数据日变化、且当前是轻区间（day/week）时才重取简报。
  const freshness = useAsyncData(
    'tca-data-freshness',
    () => fetchDataFreshness(),
    (data) => {
      // 显式盘中口径的数据日恒为上一交易日，靠 latest_date 比对永远不会重取；
      // 该模式下由定时器直接 reload（读单表，成本低）。
      if (sourceMode === 'intraday') return;
      const previous = lastLatestDateRef.current;
      lastLatestDateRef.current = data.latest_date;
      if (previous === undefined) {
        setProbeStatus('baseline');
        return;
      }
      if (previous === data.latest_date) {
        setProbeStatus('unchanged');
        return;
      }
      // 月/季/年为数十秒级同步聚合，自动重查会与用户操作抢后端信号量
      if (!LIGHT_PRESETS.has(applied.preset)) {
        setProbeStatus('skipped');
        return;
      }
      briefReloadRef.current();
      setProbeStatus('updated');
    },
  );
  const intradayAvailable = freshness.data?.intraday?.available === true;
  const singleDayPreset = SINGLE_DAY_PRESETS.includes(preset);
  // 自定义期间只有起止相同（单日）时才支持临时口径；区间走正式。
  const singleDayDraft = preset === 'custom'
    ? Boolean(startDate && endDate && startDate === endDate)
    : singleDayPreset;
  const activeQuery: ExecutionBriefQuery = { ...applied, source: sourceMode };
  const queryKey = applied.preset === 'custom'
    && (!applied.startDate || !applied.endDate)
    ? null
    : JSON.stringify(activeQuery);
  const brief = useAsyncData(queryKey, () => fetchExecutionBrief(activeQuery));

  // effect 内只同步引用、不触发渲染（brief 声明在 freshness 之后，用 ref 打破顺序）
  useEffect(() => {
    briefReloadRef.current = brief.reload;
  });

  // 临时口径或「当天/上一交易日」的自动口径需要不断重取简报；
  // 其余期间只探测正式库数据日，数据日变化时才重查（大区间只提示）。
  const shouldReloadBrief = brief.data?.provisional
    || sourceMode === 'intraday'
    || (sourceMode === 'auto' && (applied.preset === 'today' || applied.preset === 'prev'));
  const { lastTickAt } = useAutoRefresh({
    intervalMs: refreshMs,
    enabled: refreshMs > 0,
    onTick: shouldReloadBrief ? brief.reload : freshness.reload,
  });

  const changeRefresh = (value: string | string[]) => {
    const raw = Array.isArray(value) ? value[0] : value;
    const next = Number(raw ?? 0);
    setRefreshMs(next);
    saveBriefAutoRefreshMs(next);
  };

  const changeSource = (value: string) => {
    const next = value === 'intraday' ? 'intraday' : value === 'formal' ? 'formal' : 'auto';
    // 临时口径仅支持单日；不可用时保持原选择，避免进入无法回退的状态。
    if (next === 'intraday' && (!intradayAvailable || !singleDayDraft)) return;
    setSourceMode(next);
    setFormError(null);
  };

  const changeStartDate = (value: string) => {
    setStartDate(value);
    if (sourceMode === 'intraday' && endDate && value !== endDate) setSourceMode('auto');
  };

  const changeEndDate = (value: string) => {
    setEndDate(value);
    if (sourceMode === 'intraday' && startDate && value !== startDate) setSourceMode('auto');
  };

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

  const buildQuery = (): ExecutionBriefQuery => ({
    preset,
    startDate: preset === 'custom' ? startDate : undefined,
    endDate: preset === 'custom' ? endDate : undefined,
    topN,
    thresholds: thresholdsToPayload(rules),
    // 表单用复数键（traders/tickers…），请求契约用单数键（trader/ticker…），
    // 必须经 filtersToQuery 显式映射；直接展开 filters 会把筛选静默丢掉。
    ...filtersToQuery(filters),
  });

  const changePreset = (value: BriefPeriodPreset) => {
    setPreset(value);
    setFormError(null);
    // 区间期间不支持临时口径：把口径切回「自动」，避免请求 422。
    if (value !== 'custom' && sourceMode === 'intraday'
      && !SINGLE_DAY_PRESETS.includes(value)) {
      setSourceMode('auto');
    }
    // 自定义区间首次打开时用「最近数据日 → 今天」预填，避免两个空日期无从下手。
    if (value === 'custom' && !startDate && !endDate) {
      const seed = toDateInput(
        applied.startDate
        ?? brief.data?.period.end_date
        ?? freshness.data?.latest_date
        ?? '',
      ) || todayInputValue();
      setStartDate(seed);
      setEndDate(seed);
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
    const next = buildQuery();
    // 参数未变时按钮语义是「刷新」而不是「应用」：reload 才会真正发请求。
    if (JSON.stringify(next) === JSON.stringify(applied)) {
      brief.reload();
      return;
    }
    setApplied(next);
  };

  const data = brief.data;
  // 筛选下拉是可选增强：其加载不阻塞主查询（否则选项接口慢会卡住「生成简报」）
  const loading = brief.isLoading;
  const todayStr = todayInputValue();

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
                订单级执行摘要：概览、完成、成本、重点订单与数据缺口。期间可选当天 / 上一交易日 / 最近数据日 / 每周 / 每月 / 每季 / 每年或自定义区间。
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">数据新鲜度</span>
                {freshness.isLoading && !freshness.data ? (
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
                    <span>· 检查于 {formatClock(freshness.data.checked_at)}</span>
                  </>
                )}
                <span className="mx-1 text-border">|</span>
                <span className="font-medium text-foreground">口径</span>
                <SegmentedField
                  ariaLabel="简报数据口径"
                  options={[
                    { value: 'auto', label: '自动' },
                    { value: 'formal', label: '正式' },
                    {
                      value: 'intraday',
                      label: '当日临时',
                      disabled: !intradayAvailable || !singleDayDraft,
                    },
                  ]}
                  value={sourceMode}
                  onChange={(value) => changeSource(
                    Array.isArray(value) ? value[0] : value,
                  )}
                />
                {!singleDayDraft ? (
                  <span>（区间期间仅正式）</span>
                ) : !intradayAvailable ? (
                  <span>（盘中库不可用）</span>
                ) : null}
                <span className="mx-1 text-border">|</span>
                <span className="font-medium text-foreground">自动检查</span>
                <SegmentedField
                  ariaLabel="简报自动刷新间隔"
                  options={REFRESH_OPTIONS}
                  value={String(refreshMs)}
                  onChange={changeRefresh}
                />
                <span>
                  {refreshMs > 0
                    ? `每 ${refreshMs / 60000} 分钟 · 最近 ${formatClock(lastTickAt ?? freshness.data?.checked_at ?? null)} · ${PROBE_LABELS[probeStatus]}`
                    : '已关闭'}
                </span>
              </div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Button onClick={generate} disabled={!data && loading}>
                <RefreshCw className={`mr-2 h-4 w-4 ${brief.isLoading ? 'animate-spin' : ''}`} />
                生成简报
              </Button>
              {filtersDirty && (
                <span className="text-[11px] text-amber-600">条件已修改，生成后生效</span>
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
                  <DateField
                    label="起始日期"
                    value={startDate}
                    onChange={changeStartDate}
                    max={endDate || todayStr}
                  />
                </div>
                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">截止日期</span>
                  <DateField
                    label="截止日期"
                    value={endDate}
                    onChange={changeEndDate}
                    min={startDate}
                    max={todayStr}
                  />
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

      {loading && data && (
        <div className="text-xs text-amber-600">
          正在按新条件生成，当前展示的是上一次结果…
        </div>
      )}

      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
            <div className="text-sm font-medium text-foreground">
              {data.period.label} · {formatFreshnessDate(data.period.start_date)} ~ {formatFreshnessDate(data.period.end_date)}
              {data.provisional && (
                <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                  临时
                </span>
              )}
              {data.period.data_as_of && (
                <span className="ml-2 text-xs font-normal">
                  期间最新成交日 {formatFreshnessDate(data.period.data_as_of)}
                </span>
              )}
            </div>
            <div>
              口径 v{data.spec_version} · 简报生成于 {formatClock(data.generated_at)} · 订单 {data.coverage.orders.toLocaleString()} · 标的 {data.coverage.symbols.toLocaleString()}
              {data.coverage.fx_missing_orders > 0 && (
                <span className="ml-2 text-amber-600">
                  · USD 未换算 {data.coverage.fx_missing_orders} 单
                </span>
              )}
            </div>
          </div>

          {data.resolution && (
            <div className="rounded-lg border border-border bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">期间解析</span>
              <span className="ml-2">请求：{describeRequested(data.resolution)}</span>
              <span className="mx-1">→</span>
              <span>
                实际：{data.resolution.resolved.label}
                {data.resolution.resolved.trade_date && (
                  <> {formatFreshnessDate(data.resolution.resolved.trade_date)}</>
                )}
              </span>
              <span className="ml-2">
                来源：{data.resolution.source === 'intraday' ? '当日临时' : '正式'}
              </span>
              <span className="ml-2">
                · {RESOLUTION_REASONS[data.resolution.reason] ?? data.resolution.reason}
              </span>
              <span className="ml-2">
                · 市场今天 {formatFreshnessDate(data.resolution.market_today)}
              </span>
            </div>
          )}

          {data.data_source_warning && (
            <Alert>
              <AlertTitle>数据源提示</AlertTitle>
              <AlertDescription>{data.data_source_warning}</AlertDescription>
            </Alert>
          )}

          {data.data_status === 'no_data' && (
            <Alert>
              <AlertTitle>所选期间无数据</AlertTitle>
              <AlertDescription>
                {data.available_range
                  ? `正式库可用区间 ${formatFreshnessDate(data.available_range.start)} ~ ${formatFreshnessDate(data.available_range.end)}；`
                  : '正式库当前没有可用交易日；'}
                本次查询未用其它日期替代，请调整期间或等待数据生成。
              </AlertDescription>
            </Alert>
          )}

          {data.provisional && (
            <Alert>
              <AlertTitle>临时口径（盘中）</AlertTitle>
              <AlertDescription>
                采集于 {formatClock(data.as_of ?? null)} · 与次日日更正式数据可能有差异；
                排名与对外结论只用正式数据。IS / 机会成本 / 延迟成本盘中不可得，详见数据缺口。
              </AlertDescription>
            </Alert>
          )}

          {data.stale_minutes != null && data.stale_minutes > 15 && (
            <Alert>
              <AlertTitle>盘中快照滞后</AlertTitle>
              <AlertDescription>
                快照滞后 {Math.round(data.stale_minutes)} 分钟，可能未反映最新成交。
              </AlertDescription>
            </Alert>
          )}

          {data.data_status === 'no_trades' && (
            <Alert>
              <AlertTitle>当日无订单</AlertTitle>
              <AlertDescription>
                当前筛选范围在该交易日没有订单或成交（临时口径），不会回退到前一交易日的正式数据。
                如需查看上一交易日，请把期间切到「上一交易日」并把口径切到「正式」。
              </AlertDescription>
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
