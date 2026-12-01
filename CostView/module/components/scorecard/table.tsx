import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useHandoffContracts } from '@shared/hooks/use-handoff-contracts';
import {
  evaluateCohortSeverity,
  formatAnomalyFlag,
  getSeverityText,
  getSeverityTone,
} from '../../lib/thresholds';
import { formatNumber } from './format';
import type {
  CostViewConfig,
  ScorecardCohort,
  ScorecardCohortMetrics,
  ScorecardReport,
} from '../../types';

export function SummaryStat({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{label}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className={`text-2xl font-semibold ${warn ? 'text-amber-600' : ''}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

export function ScorecardTable({
  config,
  report,
  cohort,
}: {
  config: CostViewConfig;
  report: ScorecardReport;
  cohort: ScorecardCohort;
}) {
  if (!report.cohorts.length) {
    return (
      <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
        No cohorts to display for the current filter set.
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1100px] text-sm">
          <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-3 text-left font-medium">Cohort</th>
              <th className="px-3 py-3 text-right font-medium" title="cohort 内路由数（不是订单数）">N</th>
              <th className="px-3 py-3 text-left font-medium">Severity</th>
              <th className="px-3 py-3 text-right font-medium" title="cohort 内 |pnl_vwap| 的简单平均（路由未加权）；衡量成本绝对幅度，不含方向">Avg |Pnl VWAP| (bps)</th>
              <th className="px-3 py-3 text-right font-medium" title="|pnl_vwap| 中位数">Median |Pnl VWAP|</th>
              <th className="px-3 py-3 text-right font-medium" title="|pnl_vwap| P95（尾部成本）">P95 |Pnl VWAP|</th>
              <th className="px-3 py-3 text-right font-medium" title="|pnl_vwap| 样本标准差（分母 m−1）">Std Dev</th>
              <th className="px-3 py-3 text-right font-medium" title="cohort 级完成率 Σfill / ΣRouteShares × 100">Fill %</th>
              <th className="px-3 py-3 text-right font-medium" title="逐路由 fill / adv_20d × 100 的简单平均；缺失 ADV 的路由不参与">Vol % ADV20</th>
              <th className="px-3 py-3 text-right font-medium" title="逐路由 par_rate_continuous × 100 的简单平均">Vol % Interval</th>
              <th className="px-3 py-3 text-right font-medium" title="逐路由 daily_volatility（年化百分比）的简单平均">Daily Vol %</th>
              <th className="px-3 py-3 text-right font-medium" title="逐路由 |p_close/p_arrival − 1| × 100 的简单平均">Price Move %</th>
              <th className="px-3 py-3 text-right font-medium" title="各指标最差样本覆盖率；悬停查看 n_used/n_total">Coverage</th>
              <th className="px-3 py-3 text-left font-medium">Flags</th>
              <th className="px-3 py-3 text-left font-medium">Handoff</th>
            </tr>
          </thead>
          <tbody>
            {report.cohorts.map((c) => (
              <CohortRow key={c.cohort_key} cohort={c} config={config} cohortDimension={cohort} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CohortRow({
  cohort,
  config,
  cohortDimension,
}: {
  cohort: ScorecardCohortMetrics;
  config: CostViewConfig;
  cohortDimension: ScorecardCohort;
}) {
  const severity = evaluateCohortSeverity(cohort, config);
  // 最差指标覆盖率与逐项明细（title）：避免把子样本均值读成全量水位
  const coverageEntries = Object.entries(cohort.metric_coverage ?? {});
  const worstCoverage = coverageEntries.reduce<{ key: string; pct: number | null; n_used: number; n_total: number } | null>(
    (worst, [key, value]) => {
      if (value.pct == null) return worst;
      if (!worst || (worst.pct != null && value.pct < worst.pct)) {
        return { key, pct: value.pct, n_used: value.n_used, n_total: value.n_total };
      }
      return worst;
    },
    null,
  );
  const coverageTitle = coverageEntries.length
    ? coverageEntries
      .map(([key, value]) => `${key}: ${value.n_used}/${value.n_total}${value.pct == null ? '' : ` (${value.pct.toFixed(1)}%)`}`)
      .join('\n')
    : '无覆盖率数据';
  const { pinRecommendationAction } = useHandoffContracts();
  const [isPinning, setIsPinning] = useState(false);
  const [pinnedTraceId, setPinnedTraceId] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);

  const onPin = async () => {
    setIsPinning(true);
    setPinError(null);
    try {
      // Derive broker / strategy / asset_class from cohort_key when possible.
      const label = cohort.cohort_label;
      const parts = label.split(/\s*[×xX]\s*|\s*\/\s*|\s*-\s*/);
      let broker: string | undefined;
      let strategy: string | undefined;
      let assetClass: string | undefined;
      if (cohortDimension === 'broker') {
        broker = label;
      } else if (cohortDimension === 'strategy') {
        strategy = label;
      } else if (cohortDimension === 'broker_strategy') {
        broker = parts[0]?.trim();
        strategy = parts.slice(1).join(' ').trim() || undefined;
      } else if (cohortDimension === 'asset_class') {
        assetClass = label;
      }
      await pinRecommendationAction({
        cohort: cohortDimension,
        broker,
        strategy,
        asset_class: assetClass,
        sample_size: cohort.sample_size,
        arrival_bps: cohort.avg_tracking_error_bps ?? null,
        implementation_bps: cohort.p95_tracking_error_bps ?? null,
        severity,
        rationale: `${cohort.cohort_label} — N=${cohort.sample_size}, avg TE ${cohort.avg_tracking_error_bps?.toFixed(1) ?? '—'} bps`,
      });
      setPinnedTraceId('pinned');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Pin failed');
    } finally {
      setIsPinning(false);
    }
  };

  return (
    <tr className={`border-t border-border/60 ${cohort.sample_size_warning ? 'bg-muted/30' : ''}`}>
      <td className="px-3 py-3 font-medium">
        <div className="flex items-center gap-2">
          {cohort.sample_size_warning ? <AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> : null}
          <span>{cohort.cohort_label}</span>
        </div>
      </td>
      <td className="px-3 py-3 text-right font-mono">{cohort.sample_size}</td>
      <td className="px-3 py-3">
        <span className={`inline-flex rounded border px-2 py-0.5 text-xs ${getSeverityTone(severity)}`}>
          {getSeverityText(severity)}
        </span>
      </td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.avg_tracking_error_bps, 1)}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.median_tracking_error_bps, 1)}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.p95_tracking_error_bps, 1)}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.stddev_tracking_error_bps, 1)}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.avg_fill_pct, 1, '%')}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.avg_volume_pct_adv20, 2, '%')}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.avg_volume_pct_interval, 2, '%')}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.avg_daily_volatility, 2, '%')}</td>
      <td className="px-3 py-3 text-right">{formatNumber(cohort.avg_price_movement_pct, 2, '%')}</td>
      <td className="px-3 py-3 text-right" title={coverageTitle}>
        {worstCoverage?.pct == null ? '—' : `${worstCoverage.pct.toFixed(1)}%`}
      </td>
      <td className="px-3 py-3">
        <div className="flex flex-wrap gap-1">
          {cohort.anomaly_flags.length ? (
            cohort.anomaly_flags.map((flag) => (
              <span key={flag} className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                {formatAnomalyFlag(flag)}
              </span>
            ))
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </div>
      </td>
      <td className="px-3 py-3">
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          disabled={isPinning}
          onClick={onPin}
          title="Pin as CostView → ExecutionView recommendation"
        >
          {isPinning ? 'Pinning…' : pinnedTraceId ? '✓ Pinned' : 'Pin →EV'}
        </Button>
        {pinError && <div className="mt-1 text-[10px] text-red-600">{pinError}</div>}
      </td>
    </tr>
  );
}

