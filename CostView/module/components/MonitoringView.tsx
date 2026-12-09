import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { DatabaseZap } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { fetchBdibHealth, fetchMetricCoverage } from '../services/api';
import { toMonitoringQuery } from '../lib/unified-filters';
import { ALL_TCA_METRICS, EXPECTED_NULL_METRICS, METRIC_LABELS } from '../lib/monitoring-metrics';
import { CoverageHeatmap } from './CoverageHeatmap';
import type {
  BdibHealthDateEntry,
  BdibHealthReport,
  BdibHealthStatus,
  CostViewUnifiedFilters,
  MetricCoverageReport,
} from '../types';

/** 指标列勾选的本地持久化（属视图展示偏好，不进共用筛选态）。 */
const METRICS_STORAGE_KEY = 'emsx_costview_monitoring_metrics_v1';

function loadSelectedMetrics(): string[] {
  if (typeof window === 'undefined') return [...ALL_TCA_METRICS];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(METRICS_STORAGE_KEY) ?? 'null');
    if (!Array.isArray(parsed)) return [...ALL_TCA_METRICS];
    const valid = parsed.filter(
      (metric): metric is string =>
        typeof metric === 'string' && (ALL_TCA_METRICS as readonly string[]).includes(metric),
    );
    return valid;
  } catch {
    return [...ALL_TCA_METRICS];
  }
}

function saveSelectedMetrics(metrics: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(METRICS_STORAGE_KEY, JSON.stringify(metrics));
  } catch {
    // 隐私模式 / 配额：展示偏好丢失不阻断监控主体
  }
}

const STATUS_VARIANT: Record<BdibHealthStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  ok: 'default',
  partial: 'secondary',
  missing: 'destructive',
  unrecoverable: 'outline',
};

const STATUS_LABELS: Record<BdibHealthStatus, string> = {
  ok: '完整',
  partial: '部分缺失',
  missing: '缺失·可回补',
  unrecoverable: '缺失·不可回补',
};

/** 概览统计卡片 */
const SummaryCards = ({ health, coverage }: { health: BdibHealthReport; coverage: MetricCoverageReport | null }) => {
  const { summary } = health;
  // 与后端 overall.coverage 同源（Σ非空路由 / Σ总路由 的微平均）；
  // 旧后端无 overall 时才回退按行简单平均，避免把两种口径混读。
  const avgCoverage = coverage?.overall?.coverage
    ?? (coverage?.rows.length
      ? coverage.rows.reduce((acc, row) => {
          const values = Object.values(row.coverage).filter((v): v is number => v != null);
          return acc + values.reduce((a, b) => a + b, 0) / (values.length || 1);
        }, 0) / coverage.rows.length
      : null);
  const cards = [
    { label: '监控交易日', value: String(summary.total_dates) },
    { label: '缺口日（可回补）', value: String(summary.recoverable_gap_dates) },
    { label: '缺口日（不可回补）', value: String(summary.unrecoverable_dates) },
    { label: '整体覆盖率（微平均）', value: avgCoverage == null ? '—' : `${avgCoverage.toFixed(1)}%` },
    { label: '最近缺口日期', value: summary.latest_gap_date ?? '无' },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
      {cards.map((card) => (
        <Card key={card.label}>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">{card.label}</div>
            <div className="mt-1 text-xl font-semibold">{card.value}</div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
};

/** BDIB 健康日期表（点击行下钻） */
const BdibHealthTable = ({ dates, selectedDate, onSelect }: {
  dates: BdibHealthDateEntry[];
  selectedDate: string | null;
  onSelect: (date: string) => void;
}) => (
  <div className="max-h-72 overflow-y-auto">
    <table className="w-full text-xs">
      <thead className="sticky top-0 bg-card">
        <tr className="text-left text-muted-foreground">
          <th className="px-2 py-1.5">日期</th>
          <th className="px-2 py-1.5">状态</th>
          <th className="px-2 py-1.5 text-right">覆盖率</th>
          <th className="px-2 py-1.5 text-right">成交 ticker</th>
          <th className="px-2 py-1.5 text-right">缺口 ticker</th>
          <th className="px-2 py-1.5 text-right">SQLite 行数</th>
          <th className="px-2 py-1.5 text-right">Parquet 行数</th>
          <th className="px-2 py-1.5 text-right">窗口剩余(天)</th>
        </tr>
      </thead>
      <tbody>
        {dates.map((d) => (
          <tr
            key={d.date}
            className={`cursor-pointer border-t border-border/40 hover:bg-muted/40 ${selectedDate === d.date ? 'bg-muted/60' : ''}`}
            onClick={() => onSelect(d.date)}
          >
            <td className="px-2 py-1 font-mono">{d.date}</td>
            <td className="px-2 py-1"><Badge variant={STATUS_VARIANT[d.status]}>{STATUS_LABELS[d.status]}</Badge></td>
            <td className="px-2 py-1 text-right tabular-nums">{d.coverage_pct.toFixed(1)}%</td>
            <td className="px-2 py-1 text-right tabular-nums">{d.fill_tickers}</td>
            <td className="px-2 py-1 text-right tabular-nums">{d.missing_ticker_count}</td>
            <td className="px-2 py-1 text-right tabular-nums">{d.sqlite_rows.toLocaleString()}</td>
            <td className="px-2 py-1 text-right tabular-nums">{d.parquet_rows.toLocaleString()}</td>
            <td className="px-2 py-1 text-right tabular-nums">{d.retention_days_left}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** 选中日期缺口明细 */
const GapDetail = ({ entry }: { entry: BdibHealthDateEntry }) => (
  <div className="space-y-2 text-sm">
    <div className="flex items-center gap-2">
      <DatabaseZap className="h-4 w-4 text-muted-foreground" />
      <span className="font-mono">{entry.date}</span>
      <Badge variant={STATUS_VARIANT[entry.status]}>{STATUS_LABELS[entry.status]}</Badge>
      <span className="text-muted-foreground">缺失 {entry.missing_ticker_count} 个 ticker</span>
    </div>
    <div className="flex flex-wrap gap-1.5">
      {entry.missing_tickers.map((ticker) => (
        <Badge key={ticker} variant="outline" className="font-mono text-xs">{ticker}</Badge>
      ))}
      {entry.missing_ticker_count > entry.missing_tickers.length && (
        <span className="text-xs text-muted-foreground">…共 {entry.missing_ticker_count} 个</span>
      )}
    </div>
    {entry.status !== 'unrecoverable' && entry.missing_ticker_count > 0 && (
      <p className="text-xs text-muted-foreground">
        在保留窗口内，可运行 <code className="rounded bg-muted px-1">python scripts/ops/backfill_bdib_by_market.py</code> 回补。
      </p>
    )}
  </div>
);

/**
 * 指标列开关：决定热力图显示哪些指标列（展示偏好，非数据筛选，故不进共用面板）。
 */
const MetricTogglePanel = ({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (next: string[]) => void;
}) => {
  const toggle = (metric: string, checked: boolean) => {
    onChange(checked
      ? [...selected, metric]
      : selected.filter((item) => item !== metric));
  };
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>指标开关（{selected.length}/{ALL_TCA_METRICS.length}）</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onChange([...ALL_TCA_METRICS])}
            >
              全选
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onChange([])}
            >
              清空
            </Button>
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="max-h-64 overflow-y-auto">
        <div className="grid grid-cols-3 gap-x-4 gap-y-2 md:grid-cols-6">
          {ALL_TCA_METRICS.map((metric) => (
            <label key={metric} className="flex items-center gap-1.5 text-xs" title={METRIC_LABELS[metric]}>
              <Checkbox
                checked={selected.includes(metric)}
                onCheckedChange={(checked) => toggle(metric, checked === true)}
              />
              <span className="truncate">{metric}</span>
              {EXPECTED_NULL_METRICS.has(metric) && (
                <span className="text-[9px] text-slate-500">期望内</span>
              )}
            </label>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};

export function MonitoringView({ filters }: { filters: CostViewUnifiedFilters }) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  // 指标列开关是「显示哪些列」而非数据筛选，不占共用面板位置，留在本视图内
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>(() => loadSelectedMetrics());

  useEffect(() => {
    saveSelectedMetrics(selectedMetrics);
  }, [selectedMetrics]);

  // 取数走 useAsyncData：以统一筛选态派生 key（预设 / 粒度 / 指标勾选变化即重取），
  // loading 由 key 派生、setState 只在 Promise 回调内
  const loadMonitoring = useCallback(async () => {
    const [healthData, coverageData] = await Promise.all([
      fetchBdibHealth(toMonitoringQuery(filters)),
      fetchMetricCoverage(
        toMonitoringQuery(filters),
        selectedMetrics,
        false,
        filters.granularity,
      ),
    ]);
    return { health: healthData, coverage: coverageData };
  }, [filters, selectedMetrics]);

  const {
    data: monitoringData,
    error: monitoringError,
  } = useAsyncData(
    `${filters.preset}|${filters.granularity}|${selectedMetrics.join(',')}`,
    loadMonitoring,
  );

  const health = monitoringData?.health ?? null;
  const coverage = monitoringData?.coverage ?? null;
  const error = monitoringError ? (monitoringError.message || '监控数据加载失败') : null;

  const bdibStatusByDate = useMemo(
    () => new Map((health?.dates ?? []).map((d) => [d.date, d.status])),
    [health],
  );
  const selectedEntry = health?.dates.find((d) => d.date === selectedDate) ?? null;
  const filteredCoverage = useMemo(() => {
    if (!coverage) return null;
    return { ...coverage, metrics: coverage.metrics.filter((m) => selectedMetrics.includes(m)) };
  }, [coverage, selectedMetrics]);

  return (
    <div className="space-y-4">
      {error && (
        <Alert variant="destructive">
          <AlertTitle>监控数据加载失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {health && (
        <>
          <SummaryCards health={health} coverage={filteredCoverage} />
          <MetricTogglePanel selected={selectedMetrics} onChange={setSelectedMetrics} />
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">指标覆盖率热力图</CardTitle>
            </CardHeader>
            <CardContent>
              <CoverageHeatmap
                rows={filteredCoverage?.rows ?? []}
                metrics={filteredCoverage?.metrics ?? []}
                bdibStatusByDate={bdibStatusByDate}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">BDIB 健康明细（点击行查看缺口 ticker）</CardTitle>
            </CardHeader>
            <CardContent>
              <BdibHealthTable dates={health.dates} selectedDate={selectedDate} onSelect={setSelectedDate} />
              {selectedEntry && (
                <div className="mt-4 rounded-lg border border-border p-3">
                  <GapDetail entry={selectedEntry} />
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
