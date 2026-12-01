import { useCallback, useState } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { fetchEvaluationReport } from '../services/api';
import { SegmentedField } from './SegmentedField';
import { analysisFiltersToPayload } from '../lib/filters';
import { DimensionPanel, ReportOverview } from './evaluation/overview-panels';
import {
  BrokerScoresPanel,
  PairingPanel,
  RankingPanel,
  RiskAndMarketPanel,
  TrendPanel,
} from './evaluation/analysis-panels';
import type {
  CostViewFilterFormState,
  EvaluationReport,
  EvaluationReportRequest,
  Granularity,
} from '../types';

/** 算法执行质量综合评估（027）。
 *
 *  **唯一输入是时间范围**（与 Report 同一筛选状态）—— 比较维度、基准、检验方法
 *  均不由用户选择：维度遍历七个、基准与方法全部并列。026 的「选维度 / 选基准 /
 *  选方法」形态已按需求修正移除。
 *
 *  「不可比」不再是终止态：组间比较在控制维度的**共同层内**进行并按层样本量加权
 *  合并，层覆盖率与置信度随行披露。
 */

/** 趋势与稳定性的聚合粒度（与后端 report_measure.GRANULARITIES 同契约） */
const GRANULARITY_OPTIONS: Array<{ value: Granularity; label: string }> = [
  { value: 'day', label: '按日' },
  { value: 'week', label: '按周（ISO 周）' },
  { value: 'month', label: '按月' },
];

interface EvaluationViewProps {
  analysisFilters: CostViewFilterFormState;
}

export function EvaluationView({ analysisFilters }: EvaluationViewProps) {
  const [granularity, setGranularity] = useState<Granularity>('week');
  const [report, setReport] = useState<EvaluationReport | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const buildRequest = useCallback(
    (): EvaluationReportRequest => ({
      filters: analysisFiltersToPayload(analysisFilters),
      granularity,
    }),
    [analysisFilters, granularity],
  );

  const applyReport = useCallback((data: EvaluationReport) => setReport(data), []);

  // 进入视图即按当前时间范围自动评估（无需先做任何选择）
  const { isLoading: isInitialLoading, error: initialError } = useAsyncData(
    'evaluation-initial',
    () => fetchEvaluationReport(buildRequest()),
    applyReport,
  );

  const runEvaluation = useCallback(async () => {
    setIsRunning(true);
    setRunError(null);
    try {
      setReport(await fetchEvaluationReport(buildRequest()));
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : '评估失败');
    } finally {
      setIsRunning(false);
    }
  }, [buildRequest]);

  const busy = isRunning || isInitialLoading;
  const error = runError ?? (initialError ? initialError.message || '评估加载失败' : null);
  const disabled = report != null && !report.enabled;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold">算法执行质量综合评估</h2>
          <p className="text-sm text-muted-foreground">
            按当前时间范围自动评估全部比较维度与基准。组间比较在控制维度（市场 / 时段 /
            流动性 / 波动率）的<b>共同层内</b>进行并按层样本量加权合并，层覆盖率与置信度
            随行披露 —— 构成差异为披露项，不阻断结论。
          </p>
        </div>
        <div className="flex items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">趋势粒度</Label>
            <SegmentedField
              ariaLabel="趋势粒度"
              options={GRANULARITY_OPTIONS}
              value={granularity}
              onChange={(value) => setGranularity(value as Granularity)}
            />
          </div>
          <Button variant="outline" onClick={() => void runEvaluation()} disabled={busy}>
            <RefreshCw className={`mr-2 h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            重新评估
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>评估失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {disabled ? (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>评估层未启用</AlertTitle>
          <AlertDescription>
            TCA_EVAL_ENABLED=0；sections 为空<b>不代表</b>无数据，且不提供未校验的均值比较作为回退。
          </AlertDescription>
        </Alert>
      ) : null}

      {report?.enabled && report.sections ? (
        <>
          <ReportOverview report={report} />
          {report.sections.dimensions.map((block) => (
            <DimensionPanel key={block.dimension} block={block} />
          ))}
          <TrendPanel report={report} />
          <RiskAndMarketPanel report={report} />
          <PairingPanel report={report} />
          <RankingPanel report={report} />
          <BrokerScoresPanel report={report} />
        </>
      ) : null}
    </div>
  );
}

