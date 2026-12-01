import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { fetchScorecard } from '../services/api';
import {
  DEFAULT_SCORECARD_FORM_STATE,
  loadCostViewScorecardForm,
  saveCostViewScorecardForm,
} from '../lib/storage';
import type {
  CostViewConfig,
  CostViewFilterFormState,
  ScorecardCohort,
  ScorecardFormState,
  ScorecardReport,
} from '../types';
import { analysisFiltersToPayload } from '../lib/filters';
import { ScorecardTable, SummaryStat } from './scorecard/table';

interface ScorecardViewProps {
  config: CostViewConfig;
  analysisFilters: CostViewFilterFormState;
}

const COHORT_OPTIONS: Array<{ value: ScorecardCohort; label: string; hint: string }> = [
  { value: 'broker', label: 'Broker', hint: 'Compare brokers across current filter set' },
  { value: 'strategy', label: 'Strategy (algo)', hint: 'Compare broker algorithms by name' },
  { value: 'broker_strategy', label: 'Broker × Strategy', hint: 'Finest-grained broker+algo cell' },
  { value: 'asset_class', label: 'Asset class', hint: 'Derived from Bloomberg ticker suffix' },
  { value: 'time_of_day', label: 'Time of day', hint: 'Open / mid / close buckets from order start time' },
  { value: 'liquidity_adv20', label: 'Liquidity bucket', hint: 'Low / Mid / High participation vs ADV20' },
  { value: 'volatility', label: 'Volatility regime', hint: 'Calm / typical / stressed by daily volatility' },
];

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

export function ScorecardView({ config, analysisFilters }: ScorecardViewProps) {
  const [formState, setFormState] = useState<ScorecardFormState>(() => loadCostViewScorecardForm());
  const [report, setReport] = useState<ScorecardReport | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    saveCostViewScorecardForm(formState);
  }, [formState]);

  const runScorecard = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const next = await fetchScorecard({
        cohort: formState.cohort,
        filters: analysisFiltersToPayload(analysisFilters),
        min_sample_size: formState.minSampleSize,
        max_orders: formState.maxOrders,
      });
      setReport(next);
    } catch (cause) {
      setReport(null);
      setError(cause instanceof Error ? cause.message : 'Unknown scorecard error');
    } finally {
      setIsLoading(false);
    }
  }, [analysisFilters, formState]);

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

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Cohort settings</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="scorecard-cohort">Cohort dimension</Label>
            <Select
              value={formState.cohort}
              onValueChange={(value) => setFormState((current) => ({ ...current, cohort: value as ScorecardCohort }))}
            >
              <SelectTrigger id="scorecard-cohort">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COHORT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {COHORT_OPTIONS.find((option) => option.value === formState.cohort)?.hint}
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="scorecard-min-sample">Minimum sample size</Label>
            <Input
              id="scorecard-min-sample"
              type="number"
              min={1}
              max={1000}
              value={formState.minSampleSize}
              onChange={(event) =>
                setFormState((current) => ({
                  ...current,
                  minSampleSize: Math.max(1, Math.min(1000, Number(event.target.value) || 1)),
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Cohorts below this floor are flagged and sorted last to avoid unstable rankings.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="scorecard-max-orders">Max orders scanned</Label>
            <Input
              id="scorecard-max-orders"
              type="number"
              min={50}
              max={10000}
              step={50}
              value={formState.maxOrders}
              onChange={(event) =>
                setFormState((current) => ({
                  ...current,
                  maxOrders: Math.max(50, Math.min(10000, Number(event.target.value) || 2000)),
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Hard cap to bound query cost. When hit, the UI shows a coverage warning.
            </p>
          </div>
          <div className="md:col-span-3">
            <Button size="sm" variant="ghost" onClick={() => setFormState(DEFAULT_SCORECARD_FORM_STATE)}>
              Reset to defaults
            </Button>
          </div>
        </CardContent>
      </Card>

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
            Reached the max orders scanned limit ({formState.maxOrders}). Narrow the date range or raise the cap for complete coverage.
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
          <ScorecardTable config={config} report={report} cohort={formState.cohort} />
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
