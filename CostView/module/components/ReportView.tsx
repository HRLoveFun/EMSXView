import { useCallback, useState } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { FileBarChart, FileDown } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { fetchBdibHealth, fetchExportHtml, fetchTcaReportSummary } from '../services/api';
import { thresholdsToPayload } from '../lib/thresholds';
import { toReportQuery } from '../lib/unified-filters';
import {
  formatScopeLabel,
  formatScopeWarning,
} from '../lib/report-format';
import { KpiCards } from './report-view/kpi-cards';
import { SideSplitSummary } from './report-view/side-summary';
import {
  DailyTrendChart,
  MarketNotionalRankingChart,
  MarketNotionalTrendChart,
  PnlHistogram,
  PwpCurveChart,
  RankingBarChart,
} from './report-view/charts';
import { AnomalyTable } from './report/AnomalyTable';
import { BdibHealthAppendix } from './report/BdibHealthAppendix';
import { RegimeDistributionPanel } from './RegimeDistributionPanel';
import { CoverageTable } from './report/CoverageTable';
import { EvaluationSummary } from './report/EvaluationSummary';
import { ImpactBreakdownTable } from './report/ImpactBreakdownTable';
import { MarketOverviewTable } from './report/MarketOverviewTable';
import type {
  BdibHealthReport,
  CostViewConfig,
  CostViewUnifiedFilters,
  TcaReportSummary,
} from '../types';

/** 报告区间格式化：YYYYMMDD → YYYY-MM-DD */
const formatReportDate = (value: string): string => {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : value || '—';
};

interface ReportViewProps {
  config: CostViewConfig;
  /** 模块级统一筛选态（筛选 UI 由共用面板提供，本视图不再内建） */
  filters: CostViewUnifiedFilters;
}

export function ReportView({ config, filters }: ReportViewProps) {
  // Regime 标签按固定 30 天窗口展示（与报告筛选无关，属市场环境上下文）。
  const regimeWindow = (() => {
    const end = new Date();
    const start = new Date();
    start.setDate(start.getDate() - 30);
    return {
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
    };
  })();
  const [report, setReport] = useState<TcaReportSummary | null>(null);
  const [health, setHealth] = useState<BdibHealthReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  // 构建查询参数（统一筛选态 → 报告端点契约；阈值随查询下发）
  const buildQuery = useCallback(() => {
    const base: Parameters<typeof fetchTcaReportSummary>[0] = {
      ...toReportQuery(filters),
      minFillCount: config.minFillCount,
      minNotionalUsd: config.minNotionalUsd,
      // 异常路由判定阈值随查询下发（后端默认阈值仅作兜底）
      thresholds: thresholdsToPayload(config.rules),
    };
    return base;
  }, [config, filters]);

  // 首屏三件事（报告 / BDIB 健康度）收敛为一个**纯取数**函数（不 setState，只返回数据）
  const fetchReportPayload = useCallback(async () => {
    const query = buildQuery();
    const [reportData, healthData] = await Promise.all([
      fetchTcaReportSummary(query),                        // 主报告：失败即整体失败
      (query.startDate && query.endDate)
        ? fetchBdibHealth({ startDate: query.startDate, endDate: query.endDate }).catch(() => null)
        : Promise.resolve(null),                           // 健康度：同时间范围，失败不阻断主报告
    ]);
    return { reportData, healthData };
  }, [buildQuery]);

  // 落到 state（首屏在 hook 的数据回调内、按钮路径在 .then 内，均为规则允许的形态）
  const applyReportPayload = useCallback((payload: Awaited<ReturnType<typeof fetchReportPayload>>) => {
    setReport(payload.reportData);
    setHealth(payload.healthData ?? null);
  }, []);

  // 首屏：loading 由 key 派生、setState 只在 Promise 回调内；key 随统一筛选态变化
  const { error: initialError } = useAsyncData(
    `report-${JSON.stringify(buildQuery())}`,
    fetchReportPayload,
    applyReportPayload,
  );
  const initialLoadError = initialError ? (initialError.message || '报告加载失败') : null;
  const loadError = error ?? initialLoadError;

  // 006: 阈值/填充笔数/金额下限统一由 buildQuery 携带（与页面报告同源判定口径）
  const handleExportHtml = useCallback(async () => {
    setIsExporting(true);
    setError(null);
    try {
      await fetchExportHtml(buildQuery());
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : 'HTML 报告导出失败');
    } finally {
      setIsExporting(false);
    }
  }, [buildQuery]);

  return (
    <div className="space-y-4">
      {/* 筛选由模块级共用面板提供；此处只留报告自身的导出操作 */}
      <div className="flex items-center gap-3">
        <Button variant="outline" onClick={() => void handleExportHtml()} disabled={isExporting}>
          <FileDown className="mr-2 h-4 w-4" />
          {isExporting ? '导出中…' : '导出 HTML 报告'}
        </Button>
      </div>

      {loadError && (
        <Alert variant="destructive">
          <AlertTitle>报告加载失败</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      {report?.data_source_warning && (
        <Alert>
          <AlertTitle>数据源提示</AlertTitle>
          <AlertDescription>{report.data_source_warning}</AlertDescription>
        </Alert>
      )}

      {report && (
        <>
          {/* 报告头：显示具体日期区间、统计范围与当前筛选条件 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-3">
            <div className="text-sm font-medium">
              报告区间：{formatReportDate(report.filters.start_date)} ~ {formatReportDate(report.filters.end_date)}
              {report.filters.as_of_date && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  数据截至 {formatReportDate(report.filters.as_of_date)}
                </span>
              )}
            </div>
            <div className="text-xs text-muted-foreground">
              {formatScopeLabel(report.filters.scope)}
              {report.filters.scope ? ' · ' : ''}
              市场：{filters.exchanges.length > 0 ? filters.exchanges.join(', ') : '全部'}
              {filters.brokers.length > 0 && ` · Broker：${filters.brokers.join(', ')}`}
              {filters.algos.length > 0 && ` · Algo：${filters.algos.join(', ')}`}
              {filters.tickers.length > 0 && ` · Symbol：${filters.tickers.join(', ')}`}
            </div>
          </div>
          {formatScopeWarning(report.filters.scope) && (
            <Alert variant="destructive">
              <AlertTitle>统计范围提示</AlertTitle>
              <AlertDescription>{formatScopeWarning(report.filters.scope)}</AlertDescription>
            </Alert>
          )}
          <KpiCards
            kpi={report.kpi}
            sideSummary={report.side_summary}
            extra={report.extra_kpis}
            anomaly={report.anomaly}
            weightCoverage={report.weight_coverage}
          />
          {/* 买卖方向拆分：与 KPI 同口径，逐方向对照规模 / 成本 / 异常 */}
          <SideSplitSummary summary={report.side_summary} />
          {/* 市场概览表（与 HTML 报告「市场概览」对齐） */}
          <MarketOverviewTable rows={report.market_notional_ranking} />
          {/* 008: 成交金额排名 + 每日趋势（单栏纵向排列） */}
          <div className="grid grid-cols-1 gap-4">
            <MarketNotionalRankingChart rows={report.market_notional_ranking} />
            <MarketNotionalTrendChart rows={report.market_notional_trend} />
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <PnlHistogram data={report.pnl_vwap_histogram} />
            <DailyTrendChart data={report.daily_series} />
            <RankingBarChart title="Broker 排行（加权 pnl_vwap）" rows={report.rankings.by_broker} />
            <RankingBarChart title="Algo 排行（加权 pnl_vwap）" rows={report.rankings.by_algo} />
          </div>
          <PwpCurveChart data={report.pwp_curve} />
          {/* 与 HTML 报告对齐：市场冲击分解 / 异常路由明细 / 综合评估 / 指标覆盖率 / BDIB 缺口附录 */}
          <ImpactBreakdownTable impact={report.impact_breakdown} coverage={report.weight_coverage} />
          <AnomalyTable anomaly={report.anomaly} />
          {/* 027：综合评估摘要（与 HTML 章节同位置、同数据源） */}
          <EvaluationSummary evaluation={report.evaluation} />
          <CoverageTable coverage={report.metric_coverage} />
          <BdibHealthAppendix health={health} />
          {/* 市场环境上下文：固定 30 天窗口，不随报告筛选变化 */}
          <RegimeDistributionPanel
            startDate={regimeWindow.startDate}
            endDate={regimeWindow.endDate}
          />

          {/* 独立 HTML 导出提示 */}
          <Card>
            <CardContent className="flex items-center gap-3 p-4 text-sm text-muted-foreground">
              <FileBarChart className="h-4 w-4 shrink-0" />
              <span>
                导出的 HTML 为自包含文件（内联样式 + SVG 图表，无外部依赖），可邮件分发/离线归档。
                命令行等价：
                <code className="mx-1 rounded bg-muted px-1.5 py-0.5 text-xs">python scripts/reports/generate_tca_report.py --last {filters.preset}</code>
              </span>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
