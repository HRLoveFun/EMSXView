import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';
import { TOKEN_CHANGED_EVENT } from '@shared/services/token-service';
import { FileBarChart, FileDown } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { fetchExportAnomalyCsv, fetchExportHtml, fetchTcaReportSummary } from '../services/api';
import { thresholdsToPayload } from '../lib/thresholds';
import { toReportQuery } from '../lib/unified-filters';
import { isReportCacheFresh, readReportCache, writeReportCache } from '../lib/report-cache';
import {
  formatScopeLabel,
  formatScopeWarning,
  formatTradeDate,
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
import { CredibilityBanner } from './report/CredibilityBanner';
import { CoverageTable } from './report/CoverageTable';
import { DataQualityWarnings } from './report/DataQualityWarnings';
import { EvaluationSummary } from './report/EvaluationSummary';
import { ImpactBreakdownTable } from './report/ImpactBreakdownTable';
import { MarketOverviewTable } from './report/MarketOverviewTable';
import { PwpSmallMultiples } from './report/PwpSmallMultiples';
import { TraderSummaryTable } from './report/TraderSummaryTable';
import { RegimeDistributionPanel } from './RegimeDistributionPanel';
import { REPORT_SECTION_IDS } from '../lib/report-sections';
import type {
  BdibHealthReport,
  CostViewConfig,
  CostViewUnifiedFilters,
  TcaCredibilityBlock,
  TcaEvaluationSummaryBlock,
  TcaReportDocumentSection,
  TcaReportSummary,
  TcaSideSummaryRow,
  TcaTraderSummaryBlock,
} from '../types';

/** 报告区间格式化：YYYYMMDD → YYYY-MM-DD（与后端 fmt_trade_date 同规则） */
const formatReportDate = (value: string): string => formatTradeDate(value);

const fallbackPresent = (report: TcaReportSummary, id: string): boolean => {
  switch (id) {
    case 'header':
    case 'kpi':
    case 'rankings':
    case 'market_charts':
    case 'charts':
    case 'footer':
      return true;
    case 'credibility':
    case 'data_quality':
    case 'trader_summary':
      // 这些小节由后端 ReportDocument 共享块提供；无 document 的旧 payload 不渲染空壳
      return false;
    case 'market_overview':
      return (report.market_notional_ranking?.length ?? 0) > 0
        || (report.markets?.length ?? 0) > 0;
    case 'side_summary':
      return Boolean(report.side_summary);
    case 'impact':
      return Boolean(report.impact_breakdown);
    case 'anomaly':
      return report.anomaly != null;
    case 'evaluation':
      return Boolean(report.evaluation?.sections?.dimensions?.length);
    case 'coverage':
      return Boolean(report.metric_coverage?.rows?.length);
    case 'health_appendix':
      return Boolean(report.health);
    default:
      return false;
  }
};

const healthGapDates = (health: BdibHealthReport | null | undefined): string[] => {
  if (!health || health.status === 'skipped') return [];
  return health.dates.filter((entry) => entry.status !== 'ok').map((entry) => entry.date);
};

interface ReportViewProps {
  config: CostViewConfig;
  /** 模块级统一筛选态（筛选 UI 由共用面板提供，本视图不再内建） */
  filters: CostViewUnifiedFilters;
}

export function ReportView({ config, filters }: ReportViewProps) {
  // Regime 标签按固定 30 天窗口展示（页面上下文，不属于报告导出内容）。
  const regimeWindow = (() => {
    const end = new Date();
    const start = new Date();
    start.setDate(start.getDate() - 30);
    return {
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
    };
  })();
  // 构建查询参数（统一筛选态 → 报告端点契约；阈值随查询下发）
  const buildQuery = useCallback(() => ({
    ...toReportQuery(filters),
    minFillCount: config.minFillCount,
    minNotionalUsd: config.minNotionalUsd,
    // 异常路由判定阈值随查询下发（后端默认阈值仅作兜底）
    thresholds: thresholdsToPayload(config.rules),
  }), [config, filters]);
  // 查询键同时作为页面级结果缓存 key（与 useAsyncData 取数键同源）
  const queryKey = `report-${JSON.stringify(buildQuery())}`;

  // 首次进入/切回 Report 页先用内存缓存秒开；筛选切换时同步切到新 key 的缓存，
  // 不沿用上一筛选条件的旧报告（缓存过期后由取数层 revalidate）
  const cachedForQuery = readReportCache(queryKey)?.data ?? null;
  const [reportState, setReportState] = useState<{
    key: string;
    data: TcaReportSummary | null;
  }>(() => ({ key: queryKey, data: cachedForQuery }));
  const report = reportState.key === queryKey ? reportState.data : cachedForQuery;
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingCsv, setIsExportingCsv] = useState(false);

  useEffect(() => {
    const handleTokenChanged = () => {
      setReportState({ key: queryKey, data: null });
    };
    window.addEventListener(TOKEN_CHANGED_EVENT, handleTokenChanged);
    return () => window.removeEventListener(TOKEN_CHANGED_EVENT, handleTokenChanged);
  }, [queryKey]);

  // 主报告与健康扫描/统一文档一次取回（后端 report-summary 内同源装配，避免前后端两套 scope/range）
  const fetchReportPayload = useCallback(async () => {
    const cached = readReportCache(queryKey);
    if (cached && isReportCacheFresh(cached)) return cached.data;
    const payload = await fetchTcaReportSummary(buildQuery());
    // 前台超时的 health skipped 不写入页面缓存，下次挂载重新拉取等待后台回填结果
    const healthSkippedByTimeout = payload.health?.status === 'skipped'
      && payload.health?.reason === 'timeout';
    if (!healthSkippedByTimeout) writeReportCache(queryKey, payload);
    return payload;
  }, [buildQuery, queryKey]);
  const applyReportPayload = useCallback((payload: TcaReportSummary) => {
    setReportState({ key: queryKey, data: payload });
  }, [queryKey]);

  const { error: initialError } = useAsyncData(
    queryKey,
    fetchReportPayload,
    applyReportPayload,
  );
  const initialLoadError = initialError ? (initialError.message || '报告加载失败') : null;
  const loadError = error ?? initialLoadError;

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

  const handleExportAnomalyCsv = useCallback(async () => {
    setIsExportingCsv(true);
    setError(null);
    try {
      await fetchExportAnomalyCsv(buildQuery());
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : '异常明细 CSV 导出失败');
    } finally {
      setIsExportingCsv(false);
    }
  }, [buildQuery]);

  const renderSection = (section: TcaReportDocumentSection, current: TcaReportSummary): ReactNode => {
    const document = current.document;
    const data = section.data ?? {};
    switch (section.id) {
      case 'credibility':
        return (
          <CredibilityBanner
            block={(data as TcaCredibilityBlock) && Object.keys(data).length ? (data as TcaCredibilityBlock) : null}
          />
        );
      case 'market_overview': {
        const rows = (data as { rows?: TcaReportSummary['market_notional_ranking'] }).rows
          ?? current.market_notional_ranking
          ?? current.markets;
        return <MarketOverviewTable rows={rows} />;
      }
      case 'kpi':
        return (
          <KpiCards
            kpi={current.kpi}
            sideSummary={current.side_summary}
            extra={current.extra_kpis}
            anomaly={current.anomaly}
            weightCoverage={current.weight_coverage}
          />
        );
      case 'data_quality':
        return <DataQualityWarnings warnings={(data as { warnings?: string[] }).warnings} />;
      case 'side_summary':
        return <SideSplitSummary summary={current.side_summary} rows={(data as { rows?: TcaSideSummaryRow[] }).rows} />;
      case 'trader_summary':
        return (
          <TraderSummaryTable
            block={Object.keys(data).length ? (data as TcaTraderSummaryBlock) : null}
          />
        );
      case 'rankings': {
        const gate = (data as { gate_note?: string }).gate_note;
        return (
          <div className="space-y-3">
            {gate ? <div className="text-xs text-muted-foreground">{gate}</div> : null}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <RankingBarChart title="Broker 排行（加权 pnl_vwap）" rows={current.rankings.by_broker} />
              <RankingBarChart title="Algo 排行（加权 pnl_vwap）" rows={current.rankings.by_algo} />
              {current.rankings.by_broker_worst?.length ? (
                <RankingBarChart title="Broker 最差排行（加权 pnl_vwap）" rows={current.rankings.by_broker_worst} />
              ) : null}
              {current.rankings.by_algo_worst?.length ? (
                <RankingBarChart title="Algo 最差排行（加权 pnl_vwap）" rows={current.rankings.by_algo_worst} />
              ) : null}
            </div>
          </div>
        );
      }
      case 'market_charts':
        return (
          <div className="grid grid-cols-1 gap-4">
            <MarketNotionalRankingChart rows={current.market_notional_ranking} />
            <MarketNotionalTrendChart rows={current.market_notional_trend} />
          </div>
        );
      case 'charts':
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <PnlHistogram data={current.pnl_vwap_histogram} />
              <DailyTrendChart data={current.daily_series} />
            </div>
            <PwpCurveChart data={current.pwp_curve} />
            <PwpSmallMultiples markets={current.pwp_by_exchange} />
          </div>
        );
      case 'impact':
        return <ImpactBreakdownTable impact={current.impact_breakdown} coverage={current.weight_coverage} />;
      case 'anomaly': {
        const notes = (data as { notes?: Array<{ kind: string; text: string }> }).notes;
        return (
          <AnomalyTable
            anomaly={current.anomaly}
            notes={notes}
            onDownloadCsv={() => void handleExportAnomalyCsv()}
            isDownloadingCsv={isExportingCsv}
          />
        );
      }
      case 'evaluation':
        return (
          <EvaluationSummary
            evaluation={current.evaluation}
            summary={Object.keys(data).length ? (data as TcaEvaluationSummaryBlock) : undefined}
          />
        );
      case 'coverage': {
        const gapDates = (data as { gap_dates?: string[] }).gap_dates
          ?? healthGapDates(current.health);
        const tcaGapDates = (data as { tca_gap_dates?: string[] }).tca_gap_dates
          ?? current.health?.tca_gap_dates ?? [];
        return (
          <CoverageTable
            coverage={current.metric_coverage}
            gapDates={gapDates}
            tcaGapDates={tcaGapDates}
          />
        );
      }
      case 'health_appendix':
        return <BdibHealthAppendix health={current.health} />;
      case 'footer':
        return (
          <Card>
            <CardContent className="flex flex-col gap-1 p-4 text-sm text-muted-foreground">
              <div className="flex items-center gap-3">
                <FileBarChart className="h-4 w-4 shrink-0" />
                <span>
                  导出的 HTML 为自包含文件（内联样式 + SVG 图表，无外部依赖），可邮件分发/离线归档。
                  命令行等价：
                  <code className="mx-1 rounded bg-muted px-1.5 py-0.5 text-xs">
                    python scripts/reports/generate_tca_report.py --last {filters.preset}
                  </code>
                </span>
              </div>
              {document?.meta.footnote ? (
                <div className="text-[10px]">{document.meta.footnote}</div>
              ) : null}
            </CardContent>
          </Card>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4">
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
          <section data-section-id="header">
            {/* 报告头：显示解析后的区间/作用域与筛选（与导出报告同一 payload） */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-3">
              <div className="text-sm font-medium">
                报告区间：{formatReportDate(report.filters.start_date)} ~ {formatReportDate(report.filters.end_date)}
                {report.filters.as_of_date && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    数据截至 {formatReportDate(report.filters.as_of_date)}
                  </span>
                )}
                {report.filters.preset && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    last={report.filters.preset}
                  </span>
                )}
                {report.filters.granularity && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    粒度：{report.filters.granularity}
                  </span>
                )}
              </div>
              <div className="text-xs text-muted-foreground">
                {formatScopeLabel(report.filters.scope)}
                {report.filters.scope ? ' · ' : ''}
                市场：{report.filters.exchange || '全部'}
                {report.filters.broker && ` · Broker：${report.filters.broker}`}
                {report.filters.algo && ` · Algo：${report.filters.algo}`}
                {report.filters.symbol && ` · Symbol：${report.filters.symbol}`}
              </div>
            </div>
            {formatScopeWarning(report.filters.scope) && (
              <Alert variant="destructive" className="mt-2">
                <AlertTitle>统计范围提示</AlertTitle>
                <AlertDescription>{formatScopeWarning(report.filters.scope)}</AlertDescription>
              </Alert>
            )}
          </section>

          {(report.document?.sections ?? REPORT_SECTION_IDS.map((id) => ({
            id, title: id, kind: id, present: fallbackPresent(report, id), data: {},
          }))).filter((section) => section.present && section.id !== 'header' && section.id !== 'footer')
            .map((section) => (
              <section key={section.id} data-section-id={section.id}>
                {renderSection(section, report)}
              </section>
            ))}

          {/* 市场环境上下文：固定 30 天窗口，不随报告筛选变化（页面上下文，非导出报告内容） */}
          <section data-section-id="context_regime" className="space-y-1">
            <div className="text-xs text-muted-foreground">
              市场环境上下文（固定近 30 天，不随报告筛选变化，不属于导出报告内容）
            </div>
            <RegimeDistributionPanel
              startDate={regimeWindow.startDate}
              endDate={regimeWindow.endDate}
            />
          </section>

          {(report.document?.sections ?? REPORT_SECTION_IDS.map((id) => ({
            id, title: id, kind: id, present: fallbackPresent(report, id), data: {},
          }))).filter((section) => section.present && section.id === 'footer')
            .map((section) => (
              <section key={section.id} data-section-id={section.id}>
                {renderSection(section, report)}
              </section>
            ))}
        </>
      )}
    </div>
  );
}
