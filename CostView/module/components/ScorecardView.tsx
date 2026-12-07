import { useCallback, useMemo, useState } from 'react';
import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { fetchScorecard } from '../services/api';
import { toScorecardPayload } from '../lib/unified-filters';
import type {
  CostViewConfig,
  CostViewUnifiedFilters,
  ScorecardReport,
} from '../types';
import { ScorecardTable, SummaryStat } from './scorecard/table';

interface ScorecardViewProps {
  config: CostViewConfig;
  /** 模块级统一筛选态（cohort / 样本量等专属字段由共用面板提供） */
  filters: CostViewUnifiedFilters;
}

function toCsv(report: ScorecardReport): string {
  const headers = [
    'cohort',
    'sample_size',
    'avg_tracking_error_bps',
    'median_tracking_error_bps',
    'p95_tracking_error_bps',
    'stddev_tracking_error_bps',
    'avg_fill_pct',
    'avg_volume_pct_adv20',
    'avg_volume_pct_interval',
    'avg_daily_volatility',
    'avg_price_movement_pct',
    'data_quality_ratio',
    'sample_size_warning',
    'anomaly_flags',
  ];
  const rows = report.cohorts.map((cohort) =>
    [
      cohort.cohort_label,
      cohort.sample_size,
      cohort.avg_tracking_error_bps,
      cohort.median_tracking_error_bps,
      cohort.p95_tracking_error_bps,
      cohort.stddev_tracking_error_bps,
      cohort.avg_fill_pct,
      cohort.avg_volume_pct_adv20,
      cohort.avg_volume_pct_interval,
      cohort.avg_daily_volatility,
      cohort.avg_price_movement_pct,
      cohort.data_quality_ratio,
      cohort.sample_size_warning,
      cohort.anomaly_flags.join('|'),
    ]
      .map((value) => (value == null ? '' : String(value).replace(/"/g, '""')))
      .map((value) => (value.includes(',') ? `"${value}"` : value))
      .join(','),
  );
  return [headers.join(','), ...rows].join('\n');
}

function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function ScorecardView({ config, filters }: ScorecardViewProps) {
  const [report, setReport] = useState<ScorecardReport | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runScorecard = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      setReport(await fetchScorecard(toScorecardPayload(filters)));
    } catch (cause) {
      setReport(null);
      setError(cause instanceof Error ? cause.message : 'Unknown scorecard error');
    } finally {
      setIsLoading(false);
    }
  }, [filters]);

  const handleExport = useCallback(() => {
    if (!report) return;
    const name = `costview-scorecard-${report.cohort}-${new Date().toISOString().slice(0, 10)}.csv`;
    downloadCsv(name, toCsv(report));
  }, [report]);

  const eligibleCohorts = useMemo(
    () => report?.cohorts.filter((cohort) => !cohort.sample_size_warning) ?? [],
    [report],
  );
  const underpoweredCohorts = useMemo(
    () => report?.cohorts.filter((cohort) => cohort.sample_size_warning) ?? [],
    [report],
  );

  // 026 阶段二：环境变量可得率披露（仅环境 cohort 由后端返回）—— 降级必须可见
  const envCoverageNote = useMemo(() => {
    const coverage = report?.filters.env_coverage;
    if (!coverage) return null;
    const labelOf: Record<string, string> = {
      time_of_day: '交易时段',
      liquidity_adv20: 'ADV20 占比',
      volatility: '日波动率',
    };
    const parts = Object.entries(coverage.pct).map(([dim, pct]) => {
      const name = labelOf[dim] ?? dim;
      return `${name} ${pct == null ? '—' : `${pct.toFixed(1)}%`}`;
    });
    return `环境变量可得率：${parts.join(' · ')}（不可得的维度回退既有代理口径）`;
  }, [report]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Broker & Strategy Scorecard</h2>
          <p className="text-sm text-muted-foreground">
            Aggregated TCA statistics by cohort. Inherits the Analysis tab filters (date range, broker, algo, symbol).
          </p>
          {envCoverageNote ? (
            <p className="mt-1 text-xs text-muted-foreground">{envCoverageNote}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={runScorecard} disabled={isLoading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            {report ? 'Rerun' : 'Compute Scorecard'}
          </Button>
          <Button variant="outline" onClick={handleExport} disabled={!report}>
            <Download className="mr-2 h-4 w-4" />Export CSV
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Scorecard request failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {report?.data_source_warning ? (
        <Alert>
          <AlertTitle>Pipeline data incomplete</AlertTitle>
          <AlertDescription>{report.data_source_warning}</AlertDescription>
        </Alert>
      ) : null}

      {report?.total_orders_capped ? (
        <Alert>
          <AlertTitle>Order scan capped</AlertTitle>
          <AlertDescription>
            Reached the max orders scanned limit ({filters.maxOrders}). Narrow the date range or raise the cap for complete coverage.
          </AlertDescription>
        </Alert>
      ) : null}

      {report ? (
        <>
          <div className="grid gap-3 md:grid-cols-4">
            <SummaryStat label="Cohorts (eligible)" value={String(eligibleCohorts.length)} />
            <SummaryStat label="Cohorts (small sample)" value={String(underpoweredCohorts.length)} warn={underpoweredCohorts.length > 0} />
            <SummaryStat label="Orders scanned" value={String(report.total_orders_considered)} />
            <SummaryStat label="Generated" value={new Date(report.generated_at).toLocaleString()} />
          </div>
          <ScorecardTable config={config} report={report} cohort={filters.cohort} />
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          <BarChart3 className="mx-auto mb-3 h-6 w-6 opacity-60" />
          Run the scorecard to compare broker/strategy execution across the selected cohort dimension.
        </div>
      )}
    </div>
  );
}

export default ScorecardView;
