import { Suspense, lazy, startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, BarChart3, ClipboardList, FileBarChart, FileText, HeartPulse, Scale, Settings2, Trophy } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DEFAULT_FILTER_FORM_STATE,
  hasSavedCostViewConfig,
  loadCostViewConfig,
  loadCostViewExportState,
  loadCostViewFilters,
  loadCostViewViewState,
  saveCostViewActiveTab,
  saveCostViewConfig,
  saveCostViewExportState,
  saveCostViewFilters,
} from './lib/storage';
import { mergeBackendThresholds } from './lib/thresholds';
import { fetchAnomalyThresholds } from './services/api';
import { applyCostViewClientFilters, buildWarningOnlyPage } from './lib/report-state';
import { analyzeTca, analyzeTcaOrders, fetchAllFilteredOrders, type TcaOrderReport } from './services/api';
import type {
  CostViewConfig,
  CostViewFilterFormState,
  CostViewModuleTab,
  ExportFormat,
  ExportScope,
  TcaFilterPayload,
  TcaReport,
  TcaRouteSummary,
} from './types';
import { ExportDialog } from './components/ExportDialog';
import { OverviewView } from './components/OverviewView';

const LazyAnalysisView = lazy(async () => {
  const module = await import('./components/AnalysisView');
  return { default: module.AnalysisView };
});

const LazyConfigureView = lazy(async () => {
  const module = await import('./components/ConfigureView');
  return { default: module.ConfigureView };
});

const LazyScorecardView = lazy(async () => {
  const module = await import('./components/ScorecardView');
  return { default: module.ScorecardView };
});

const LazyEvaluationView = lazy(async () => {
  const module = await import('./components/EvaluationView');
  return { default: module.EvaluationView };
});

const LazyReportView = lazy(async () => {
  const module = await import('./components/ReportView');
  return { default: module.ReportView };
});

const LazyMonitoringView = lazy(async () => {
  const module = await import('./components/MonitoringView');
  return { default: module.MonitoringView };
});

const LazyTraderReviewView = lazy(async () => {
  const module = await import('./components/trader/TraderReviewView');
  return { default: module.TraderReviewView };
});

const LazyExecutionBriefView = lazy(async () => {
  const module = await import('./components/brief/ExecutionBriefView');
  return { default: module.ExecutionBriefView };
});

function normalizeOrderIds(value: string): string[] | undefined {
  const parts = value.split(/[\n,]+/).map((segment) => segment.trim()).filter(Boolean);
  return parts.length ? parts : undefined;
}

function formToPayload(form: CostViewFilterFormState): TcaFilterPayload {
  const payload: TcaFilterPayload = {};
  const orderIds = normalizeOrderIds(form.orderIds);
  if (orderIds?.length) payload.order_ids = orderIds;
  if (form.algo) payload.algo = form.algo;
  if (form.startDate) payload.start_date = form.startDate.replace(/-/g, '');
  if (form.endDate) payload.end_date = form.endDate.replace(/-/g, '');
  if (form.broker) payload.broker = form.broker.trim();
  if (form.symbol) payload.symbol = form.symbol.trim();
  return payload;
}

export default function CostViewModule({ onNavigateToDatabase }: { onNavigateToDatabase?: () => void } = {}) {
  const [activeTab, setActiveTab] = useState<CostViewModuleTab>(() => loadCostViewViewState().activeTab);
  const [config, setConfig] = useState<CostViewConfig>(() => loadCostViewConfig());
  const [filterForm, setFilterForm] = useState<CostViewFilterFormState>(() => loadCostViewFilters());
  const [report, setReport] = useState<TcaReport | null>(null);
  const [orderReport, setOrderReport] = useState<TcaOrderReport | null>(null);
  const [viewMode, setViewMode] = useState<'routes' | 'orders'>('routes');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [exportState, setExportState] = useState(() => loadCostViewExportState());
  const [selectedRoute, setSelectedRoute] = useState<TcaRouteSummary | null>(null);
  const [fullResultReport, setFullResultReport] = useState<TcaReport | null>(null);
  const hasLoadedInitialRef = useRef(false);

  useEffect(() => {
    saveCostViewActiveTab(activeTab);
  }, [activeTab]);

  useEffect(() => {
    saveCostViewFilters(filterForm);
  }, [filterForm]);

  useEffect(() => {
    saveCostViewConfig(config);
  }, [config]);

  useEffect(() => {
    saveCostViewExportState(exportState);
  }, [exportState]);

  // 008: 首装（localStorage 无已存配置）时从后端拉取异常路由判定默认阈值，
  // 后端为唯一真相源；已有用户配置则保留，不覆盖。
  useEffect(() => {
    if (hasSavedCostViewConfig()) return;
    let cancelled = false;
    fetchAnomalyThresholds()
      .then((remote) => {
        if (cancelled) return;
        setConfig((current) => ({ ...current, rules: mergeBackendThresholds(remote.rules) }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!filterForm.warningOnly || !fullResultReport) {
      return;
    }

    startTransition(() => {
      setReport((currentReport) => buildWarningOnlyPage(
        fullResultReport,
        config,
        filterForm,
        currentReport?.offset ?? 0,
      ));
    });
  }, [config, filterForm, fullResultReport]);

  const fetchReport = useCallback(async (form: CostViewFilterFormState, offset = 0) => {
    setIsLoading(true);
    setError(null);
    try {
      if (form.warningOnly) {
        const fullReport = await fetchAllFilteredOrders({
          filters: formToPayload(form),
          aggregation: 'per_order',
          limit: Math.max(form.limit, 200),
        });
        const nextReport = buildWarningOnlyPage(fullReport, config, form, offset);
        startTransition(() => {
          setFullResultReport(fullReport);
          setReport(nextReport);
          if (selectedRoute && !nextReport.orders.some((route) => route.order_id === selectedRoute.order_id && route.route_id === selectedRoute.route_id && route.order_as_of_date === selectedRoute.order_as_of_date)) {
            setSelectedRoute(null);
          }
        });
      } else {
        const nextReport = await analyzeTca({
          filters: formToPayload(form),
          limit: form.limit,
          offset,
          aggregation: 'per_order',
        });
        startTransition(() => {
          setFullResultReport(null);
          setReport(nextReport);
          if (selectedRoute && !nextReport.orders.some((route) => route.order_id === selectedRoute.order_id && route.route_id === selectedRoute.route_id && route.order_as_of_date === selectedRoute.order_as_of_date)) {
            setSelectedRoute(null);
          }
        });
      }
    } catch (nextError) {
      // 数据未生成 / 库不可用等降级原因由后端结构化下发（见 services/api.ts readError），
      // 前端只负责原样呈现，不再自动触发跑数（触发已归独立仓库 Runner 的显式动作）。
      setError(nextError instanceof Error ? nextError.message : 'Unknown CostView error');
      setReport(null);
      setFullResultReport(null);
      setSelectedRoute(null);
    } finally {
      setIsLoading(false);
    }
  }, [config, selectedRoute]);

  const fetchOrderReport = useCallback(async (form: CostViewFilterFormState) => {
    setIsLoading(true);
    setError(null);
    try {
      const nextReport = await analyzeTcaOrders({
        filters: formToPayload(form),
        aggregation: 'aggregated',
        limit: Math.max(form.limit, 200),
        offset: 0,
      });
      startTransition(() => {
        setOrderReport(nextReport);
      });
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : 'Unknown CostView order aggregation error');
      setOrderReport(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (hasLoadedInitialRef.current) return;
    hasLoadedInitialRef.current = true;
    void fetchReport(filterForm, 0);
  }, [fetchReport, filterForm]);

  const handleOpenAnalysis = useCallback(() => {
    setActiveTab('analysis');
  }, []);

  const handleRunSearch = useCallback(() => {
    void fetchReport(filterForm, 0);
  }, [fetchReport, filterForm]);

  const handleResetFilters = useCallback(() => {
    setFilterForm(DEFAULT_FILTER_FORM_STATE);
    void fetchReport(DEFAULT_FILTER_FORM_STATE, 0);
  }, [fetchReport]);

  const handlePageChange = useCallback((offset: number) => {
    if (filterForm.warningOnly && fullResultReport) {
      const nextReport = buildWarningOnlyPage(fullResultReport, config, filterForm, offset);
      startTransition(() => {
        setReport(nextReport);
        if (selectedRoute && !nextReport.orders.some((route) => route.order_id === selectedRoute.order_id && route.route_id === selectedRoute.route_id && route.order_as_of_date === selectedRoute.order_as_of_date)) {
          setSelectedRoute(null);
        }
      });
      return;
    }

    void fetchReport(filterForm, offset);
  }, [config, fetchReport, filterForm, fullResultReport, selectedRoute]);

  const handleExport = useCallback(async (format: ExportFormat, scope: ExportScope) => {
    if (!report) {
      setError('Run analysis before exporting CostView data.');
      return false;
    }

    setIsExporting(true);
    try {
      const { exportCostViewReport } = await import('./lib/export');

      let sourceReport = report;
      if (scope === 'all-filtered') {
        const backendReport = fullResultReport ?? await fetchAllFilteredOrders({
          filters: formToPayload(filterForm),
          aggregation: 'per_order',
          limit: Math.max(filterForm.limit, 200),
        });

        sourceReport = filterForm.warningOnly
          ? applyCostViewClientFilters(backendReport, config, filterForm)
          : backendReport;
      }

      await exportCostViewReport({
        format,
        scope,
        report: sourceReport,
        config,
        selectedOrder: selectedRoute,
      });

      setExportState({
        lastExportAt: new Date().toISOString(),
        lastExportFormat: format,
        lastExportScope: scope,
      });
      return true;
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : 'CostView export failed');
      return false;
    } finally {
      setIsExporting(false);
    }
  }, [config, filterForm, fullResultReport, report, selectedRoute]);

  return (
    <div className="space-y-4">
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as CostViewModuleTab)}>
        <TabsList className="grid h-auto w-full grid-cols-4 gap-2 rounded-xl bg-muted/60 p-1 lg:w-fit lg:grid-cols-9">
          <TabsTrigger value="overview"><Activity className="h-4 w-4" />Overview</TabsTrigger>
          <TabsTrigger value="brief"><FileText className="h-4 w-4" />Brief</TabsTrigger>
          <TabsTrigger value="analysis"><BarChart3 className="h-4 w-4" />Analysis</TabsTrigger>
          <TabsTrigger value="trader"><ClipboardList className="h-4 w-4" />Trader</TabsTrigger>
          <TabsTrigger value="scorecard"><Trophy className="h-4 w-4" />Scorecard</TabsTrigger>
          <TabsTrigger value="evaluation"><Scale className="h-4 w-4" />Evaluation</TabsTrigger>
          <TabsTrigger value="report"><FileBarChart className="h-4 w-4" />Report</TabsTrigger>
          <TabsTrigger value="monitoring"><HeartPulse className="h-4 w-4" />Monitoring</TabsTrigger>
          <TabsTrigger value="configure"><Settings2 className="h-4 w-4" />Configure</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <OverviewView
            config={config}
            error={error}
            exportState={exportState}
            filterForm={filterForm}
            isLoading={isLoading}
            report={report}
            onClearFilters={handleResetFilters}
            onGoToAnalysis={handleOpenAnalysis}
            onOpenExport={() => setIsExportDialogOpen(true)}
            onRefresh={() => void fetchReport(filterForm, 0)}
            onNavigateToDatabase={onNavigateToDatabase}
          />
        </TabsContent>

        <TabsContent value="brief" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading execution brief…</div>}>
            <LazyExecutionBriefView config={config} />
          </Suspense>
        </TabsContent>

        <TabsContent value="analysis" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading analysis workspace…</div>}>
            <LazyAnalysisView
              config={config}
              error={error}
              filterForm={filterForm}
              isLoading={isLoading}
              report={report}
              orderReport={orderReport}
              viewMode={viewMode}
              selectedRoute={selectedRoute}
              onFilterChange={setFilterForm}
              onOpenExport={() => setIsExportDialogOpen(true)}
              onPageChange={handlePageChange}
              onRefresh={() => void fetchReport(filterForm, 0)}
              onResetFilters={handleResetFilters}
              onRunSearch={handleRunSearch}
              onSelectRoute={(route) => setSelectedRoute(route)}
              onViewModeChange={(mode) => {
                setViewMode(mode);
                if (mode === 'orders') {
                  void fetchOrderReport(filterForm);
                }
              }}
            />
          </Suspense>
        </TabsContent>

        <TabsContent value="trader" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading trader review workspace…</div>}>
            <LazyTraderReviewView config={config} onNavigateTab={setActiveTab} />
          </Suspense>
        </TabsContent>

        <TabsContent value="scorecard" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading scorecard workspace…</div>}>
            <LazyScorecardView config={config} analysisFilters={filterForm} />
          </Suspense>
        </TabsContent>

        <TabsContent value="evaluation" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading evaluation workspace…</div>}>
            <LazyEvaluationView analysisFilters={filterForm} />
          </Suspense>
        </TabsContent>

        <TabsContent value="report" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading report workspace…</div>}>
            <LazyReportView />
          </Suspense>
        </TabsContent>

        <TabsContent value="monitoring" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading monitoring workspace…</div>}>
            <LazyMonitoringView />
          </Suspense>
        </TabsContent>

        <TabsContent value="configure" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading configuration panel…</div>}>
            {/* key: config 变更（保存/重新加载）时重挂载，使 ConfigureView 的草稿重置——
                替代原先在组件内用 effect 同步 state 的写法（React 推荐用 key 重置 state） */}
            <LazyConfigureView key={config.updatedAt} config={config} onSave={setConfig} />
          </Suspense>
        </TabsContent>
      </Tabs>

      <ExportDialog
        config={config}
        isExporting={isExporting}
        open={isExportDialogOpen}
        selectedOrderAvailable={Boolean(selectedRoute)}
        onExport={handleExport}
        onOpenChange={setIsExportDialogOpen}
      />
    </div>
  );
}