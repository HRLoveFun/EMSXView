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
  type ExecutionBriefQuery,
  type TcaDataFreshness,
} from '../../services/api';
import { createDefaultCostViewConfig, thresholdsToPayload } from '../../lib/thresholds';
import { loadBriefAutoRefreshMs, saveBriefAutoRefreshMs } from '../../lib/storage';
import { PERIOD_OPTIONS } from '../../lib/filter-capabilities';
import { formatTradeDate } from '../../lib/report-format';
import { toBriefQuery } from '../../lib/unified-filters';
import type {
  BriefPeriodPreset,
  BriefResolution,
  CostViewConfig,
  CostViewUnifiedFilters,
} from '../../types';
import type { OrderMetric } from './form-helpers';
import { SegmentedField } from '../SegmentedField';
import { AnomalyPanel, CompletionBucketsTable, DataAvailabilityPanel, DimensionMixTable, SideSplitTable, TopOrdersTable } from './BriefTables';
import { BriefKpiCards } from './BriefKpiCards';

/** 允许盘中临时口径的时间范围；其余范围只走正式数据。 */
const SINGLE_DAY_PRESETS: readonly BriefPeriodPreset[] = ['today', 'prev', 'day', 'custom'];

/** 轻区间：数据日变化时自动重查；月/季/年/自定义区间只提示。 */
const LIGHT_PRESETS = new Set<BriefPeriodPreset>(['today', 'prev', 'day', 'week']);

/** 请求时间范围与实际解析结果的差异原因（后端 resolution.reason）。 */
const RESOLUTION_REASONS: Record<string, string> = {
  formal_requested: '按正式口径查询',
  intraday_requested: '按当日临时口径查询',
  formal_has_target_date: '正式库已有该交易日，优先正式',
  formal_missing_intraday: '正式库尚无该交易日，使用当日临时',
  range_requires_formal: '区间范围仅支持正式口径，已自动降级',
  non_trading_day: '目标日为非交易日，改为查询正式库',
  intraday_missing_past_date: '该日无盘中库，回退正式库',
};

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

const FRESHNESS_DOTS: Record<TcaDataFreshness['status'], string> = {
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  fail: 'bg-red-500',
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

/** 时间戳或 ISO 字符串 → 本地 ``HH:mm:ss``；非法值显示占位。 */
function formatClock(value: number | string | null): string {
  if (value === null || value === '') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString();
}

/** 把 resolution.requested 还原为可读的「请求范围」。 */
function describeRequested(resolution: BriefResolution): string {
  const { last, trade_date, start_date, end_date } = resolution.requested;
  if (last) {
    return PERIOD_OPTIONS.find((option) => option.value === last)?.label ?? last;
  }
  if (trade_date) return `指定交易日 ${formatTradeDate(trade_date)}`;
  if (start_date && end_date) {
    return `${formatTradeDate(start_date)} ~ ${formatTradeDate(end_date)}`;
  }
  return '未指定';
}

/** 执行简报主视图（230）：订单级摘要 + 重点订单 + 数据缺口（筛选由共用面板提供）。 */
export function ExecutionBriefView({
  config,
  filters,
}: {
  config?: CostViewConfig;
  filters: CostViewUnifiedFilters;
}) {
  const rules = useMemo(
    () => config?.rules ?? createDefaultCostViewConfig().rules,
    [config?.rules],
  );
  const [metric, setMetric] = useState<OrderMetric>('by_arrival');
  // 统计面板粒度：订单级 / Route 级共用同一组面板（避免左右两栏重复字段）
  const [statsLevel, setStatsLevel] = useState<'order' | 'route'>('order');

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
      if (!LIGHT_PRESETS.has(filters.preset as BriefPeriodPreset)) {
        setProbeStatus('skipped');
        return;
      }
      briefReloadRef.current();
      setProbeStatus('updated');
    },
  );
  const intradayAvailable = freshness.data?.intraday?.available === true;
  const singleDayPreset = SINGLE_DAY_PRESETS.includes(filters.preset as BriefPeriodPreset);
  // 自定义时间范围只有起止相同（单日）时才支持临时口径；区间走正式。
  const singleDayDraft = filters.preset === 'custom'
    ? Boolean(filters.startDate && filters.endDate && filters.startDate === filters.endDate)
    : singleDayPreset;
  // 时间范围切到区间时临时口径不再合法：派生回退「自动」，避免请求 422
  // （派生而非 effect 内 setState，避免级联渲染）
  const effectiveSourceMode = sourceMode === 'intraday' && !singleDayDraft ? 'auto' : sourceMode;
  const activeQuery: ExecutionBriefQuery = {
    ...toBriefQuery(filters),
    thresholds: thresholdsToPayload(rules),
    source: effectiveSourceMode,
  };
  // 自定义区间缺日期或起止倒置时不发请求（避免后端 422 / 无意义查询），由提示引导补全
  const isCustom = filters.preset === 'custom';
  const hasInvalidRange = isCustom && (
    !filters.startDate
    || !filters.endDate
    || filters.startDate > filters.endDate
  );
  const queryKey = hasInvalidRange ? null : JSON.stringify(activeQuery);
  const brief = useAsyncData(queryKey, () => fetchExecutionBrief(activeQuery));

  // effect 内只同步引用、不触发渲染（brief 声明在 freshness 之后，用 ref 打破顺序）
  useEffect(() => {
    briefReloadRef.current = brief.reload;
  });

  // 临时口径或「当天/上一交易日」的自动口径需要不断重取简报；
  // 其余范围只探测正式库数据日，数据日变化时才重查（大区间只提示）。
  const shouldReloadBrief = brief.data?.provisional
    || effectiveSourceMode === 'intraday'
    || (effectiveSourceMode === 'auto' && (filters.preset === 'today' || filters.preset === 'prev'));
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
  };

  // 自定义区间缺日期 / 起止倒置时给出可操作提示（派生值，无 setState）
  const formError = filters.preset === 'custom'
    ? (!filters.startDate || !filters.endDate
      ? '自定义区间需同时选择起始日期与截止日期。'
      : filters.startDate > filters.endDate
        ? '起始日期不能晚于截止日期。'
        : null)
    : null;

  const data = brief.data;
  const loading = brief.isLoading;
  const routeStats = data?.route_stats;
  const routeStatsAvailable = Boolean(
    routeStats?.available && routeStats.sides && routeStats.overview,
  );
  // 选中 Route 但当前口径没有逐 route 明细（如盘中临时）时派生回落订单级，避免空面板。
  const activeLevel: 'order' | 'route' = statsLevel === 'route' && routeStatsAvailable
    ? 'route'
    : 'order';
  const orderStats = data ? {
    sides: data.sides,
    total: data.overview,
    buckets: data.completion_buckets,
    algo: data.algo_mix,
    traders: data.top_traders,
    brokers: data.broker_mix,
  } : null;
  const activeStats = activeLevel === 'route'
    && routeStats?.sides && routeStats.overview
    ? {
        sides: routeStats.sides,
        total: routeStats.overview,
        buckets: routeStats.completion_buckets ?? [],
        algo: routeStats.algo_mix ?? [],
        traders: routeStats.top_traders ?? [],
        brokers: routeStats.broker_mix ?? [],
      }
    : orderStats;
  const shareMetric = activeLevel === 'route' ? 'routes' as const : 'orders' as const;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <FileText className="h-4 w-4" />
                执行简报
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                订单级执行摘要：概览、完成、成本、重点订单与数据缺口；筛选条件变更后自动重新生成。
              </p>
            </div>
            <Button
              className="shrink-0"
              onClick={brief.reload}
              disabled={!data && loading}
              title="按当前筛选条件重新生成简报"
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>

          <div className="flex flex-wrap items-start gap-x-8 gap-y-3 border-t pt-3">
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">数据新鲜度</div>
              <div className="flex h-[30px] flex-wrap items-center gap-2 text-xs">
                {freshness.isLoading && !freshness.data ? (
                  <span>加载中…</span>
                ) : freshness.error || !freshness.data ? (
                  <span className="text-amber-600">不可用</span>
                ) : (
                  <>
                    <span className={`inline-block h-2 w-2 rounded-full ${FRESHNESS_DOTS[freshness.data.status]}`} />
                    <span className={`font-medium ${FRESHNESS_TONES[freshness.data.status]}`}>
                      {FRESHNESS_LABELS[freshness.data.status]}
                    </span>
                    <span className="text-muted-foreground">最新 {formatTradeDate(freshness.data.latest_date)}</span>
                    <span className="text-muted-foreground">滞后 {freshness.data.lag_business_days ?? '—'} 个交易日</span>
                  </>
                )}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {freshness.data ? `检查于 ${formatClock(freshness.data.checked_at)}` : '尚未检查'}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">数据口径</div>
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
                value={effectiveSourceMode}
                onChange={(value) => changeSource(
                  Array.isArray(value) ? value[0] : value,
                )}
              />
              <div className="text-[11px] text-muted-foreground">
                {!singleDayDraft
                  ? '区间范围仅正式口径'
                  : !intradayAvailable
                    ? '盘中库不可用，仅正式口径'
                    : '单日可按当日临时口径查看'}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">自动检查</div>
              <SegmentedField
                ariaLabel="简报自动刷新间隔"
                options={REFRESH_OPTIONS}
                value={String(refreshMs)}
                onChange={changeRefresh}
              />
              <div className="text-[11px] text-muted-foreground">
                {refreshMs > 0
                  ? `每 ${refreshMs / 60000} 分钟 · 最近 ${formatClock(lastTickAt ?? freshness.data?.checked_at ?? null)} · ${PROBE_LABELS[probeStatus]}`
                  : '已关闭 · 需手动刷新'}
              </div>
            </div>
          </div>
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
              {data.period.label} · {formatTradeDate(data.period.start_date)} ~ {formatTradeDate(data.period.end_date)}
              {data.provisional && (
                <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                  临时
                </span>
              )}
              {data.period.data_as_of && (
                <span className="ml-2 text-xs font-normal">
                  范围内最新成交日 {formatTradeDate(data.period.data_as_of)}
                </span>
              )}
            </div>
            <div>
              口径 v{data.spec_version} · 简报生成于 {formatClock(data.generated_at)} · 订单 {data.coverage.orders.toLocaleString()} · 标的 {data.coverage.symbols.toLocaleString()}
              <span className="ml-2">
                · 币种 {data.coverage.currencies.length > 0 ? data.coverage.currencies.join(' / ') : '—'}
                {data.coverage.currencies.length > 1 && '（多币种，本币不可加总）'}
              </span>
              {data.coverage.fx_missing_orders > 0 && (
                <span className="ml-2 text-amber-600">
                  · USD 未换算 {data.coverage.fx_missing_orders} 单
                </span>
              )}
            </div>
          </div>

          {data.resolution && (
            <div className="rounded-lg border border-border bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">时间范围</span>
              <span className="ml-2">请求：{describeRequested(data.resolution)}</span>
              <span className="mx-1">→</span>
              <span>
                实际：{data.resolution.resolved.label}
                {data.resolution.resolved.trade_date && (
                  <> {formatTradeDate(data.resolution.resolved.trade_date)}</>
                )}
              </span>
              <span className="ml-2">
                来源：{data.resolution.source === 'intraday' ? '当日临时' : '正式'}
              </span>
              <span className="ml-2">
                · {RESOLUTION_REASONS[data.resolution.reason] ?? data.resolution.reason}
              </span>
              <span className="ml-2">
                · 市场今天 {formatTradeDate(data.resolution.market_today)}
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
              <AlertTitle>所选范围无数据</AlertTitle>
              <AlertDescription>
                {data.available_range
                  ? `正式库可用区间 ${formatTradeDate(data.available_range.start)} ~ ${formatTradeDate(data.available_range.end)}；`
                  : '正式库当前没有可用交易日；'}
                本次查询未用其它日期替代，请调整时间范围或等待数据生成。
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
                如需查看上一交易日，请把时间范围切到「上一交易日」并把口径切到「正式」。
              </AlertDescription>
            </Alert>
          )}

          <BriefKpiCards brief={data} />

          {activeStats && (
            <>
              <Card>
                <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-muted-foreground">统计粒度</span>
                    <SegmentedField
                      ariaLabel="统计粒度"
                      options={[
                        { value: 'order', label: '订单级' },
                        {
                          value: 'route',
                          label: 'Route 级',
                          disabled: !routeStatsAvailable,
                        },
                      ]}
                      value={activeLevel}
                      onChange={(value) => setStatsLevel(
                        (Array.isArray(value) ? value[0] : value) === 'route' ? 'route' : 'order',
                      )}
                    />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {activeLevel === 'route'
                      ? '按 route 逐行统计；订单级为任一路由命中即保留整单'
                      : routeStatsAvailable
                        ? '按订单汇总；金额与完成率合计与 Route 级一致，差异在完成分桶与维度归属'
                        : (routeStats?.reason ?? '当前口径没有 Route 级明细')}
                  </div>
                </CardContent>
              </Card>

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <SideSplitTable sides={activeStats.sides} total={activeStats.total} />
                <CompletionBucketsTable
                  buckets={activeStats.buckets}
                  shareMetric={shareMetric}
                />
                <DimensionMixTable
                  title="算法分布" rows={activeStats.algo} shareMetric={shareMetric}
                />
                <DimensionMixTable
                  title="交易员分布" rows={activeStats.traders} shareMetric={shareMetric}
                />
                <DimensionMixTable
                  title="券商分布" rows={activeStats.brokers} shareMetric={shareMetric}
                />
              </div>
            </>
          )}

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
