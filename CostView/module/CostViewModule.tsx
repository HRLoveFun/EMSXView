import { Suspense, lazy, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, ClipboardList, FileBarChart, FileText, HeartPulse, Scale, Settings2, Trophy } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAsyncData } from '@shared/hooks/use-async-data';
import {
  hasSavedCostViewConfig,
  loadCostViewConfig,
  loadCostViewViewState,
  loadUnifiedFilters,
  saveCostViewActiveTab,
  saveCostViewConfig,
  saveUnifiedFilters,
} from './lib/storage';
import { useCostViewExport } from './hooks/use-cost-view-export';
import { useCostViewWorkspace } from './hooks/use-cost-view-workspace';
import { mergeBackendThresholds } from './lib/thresholds';
import { fetchAnomalyThresholds, fetchTraderFilterOptions } from './services/api';
import { applyCostViewClientFilters, buildWarningOnlyPage } from './lib/report-state';
import { analyzeTca, analyzeTcaOrders, fetchAllFilteredOrders } from './services/api';
import {
  DEFAULT_UNIFIED_FILTERS,
  EMPTY_FILTER_OPTIONS,
  toTcaPayload,
} from './lib/unified-filters';
import { isFieldApplicable } from './lib/filter-capabilities';
import type {
  CostViewConfig,
  CostViewModuleTab,
  CostViewUnifiedFilters,
  ExportFormat,
  ExportScope,
  FilterFieldKey,
  FilterOptionSet,
} from './types';
import { ExportDialog } from './components/ExportDialog';
import { UnifiedFilterPanel } from './components/UnifiedFilterPanel';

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

export default function CostViewModule() {
  const [activeTab, setActiveTab] = useState<CostViewModuleTab>(() => loadCostViewViewState().activeTab);
  const [config, setConfig] = useState<CostViewConfig>(() => loadCostViewConfig());
  // 模块级统一筛选态：整个 CostView 共用一块面板，各子视图只消费它
  const [filters, setFilters] = useState<CostViewUnifiedFilters>(() => loadUnifiedFilters());
  const {
    report, setReport,
    orderReport, setOrderReport,
    viewMode, setViewMode,
    error, setError,
    isLoading, setIsLoading,
    selectedRoute, setSelectedRoute,
    fullResultReport, setFullResultReport,
  } = useCostViewWorkspace();
  const {
    isExporting, setIsExporting,
    isExportDialogOpen, setIsExportDialogOpen,
    exportState, setExportState,
  } = useCostViewExport();
  const hasLoadedInitialRef = useRef(false);

  // 维度选项统一取自 /api/tca/trader/filter-options（唯一来源，避免各子模块口径分叉）
  const optionsData = useAsyncData('costview-filter-options', () => fetchTraderFilterOptions());
  const options: FilterOptionSet = useMemo(() => {
    const data = optionsData.data;
    if (!data) return EMPTY_FILTER_OPTIONS;
    return {
      exchanges: data.exchanges ?? [],
      traders: data.traders ?? [],
      tickers: data.symbols ?? [],
      strategyTypes: data.strategy_types ?? [],
      algos: data.algos ?? [],
      brokers: data.brokers ?? [],
    };
  }, [optionsData.data]);

  useEffect(() => {
    saveCostViewActiveTab(activeTab);
  }, [activeTab]);

  useEffect(() => {
    saveUnifiedFilters(filters);
  }, [filters]);

  useEffect(() => {
    saveCostViewConfig(config);
  }, [config]);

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
    if (!filters.warningOnly || !fullResultReport) {
      return;
    }

    startTransition(() => {
      setReport((currentReport) => buildWarningOnlyPage(
        fullResultReport,
        config,
        filters,
        currentReport?.offset ?? 0,
      ));
    });
  }, [config, filters, fullResultReport]);

  const fetchReport = useCallback(async (current: CostViewUnifiedFilters, offset = 0) => {
    setIsLoading(true);
    setError(null);
    try {
      if (current.warningOnly) {
        const fullReport = await fetchAllFilteredOrders({
          filters: toTcaPayload(current),
          aggregation: 'per_order',
          limit: Math.max(current.limit, 200),
        });
        const nextReport = buildWarningOnlyPage(fullReport, config, current, offset);
        startTransition(() => {
          setFullResultReport(fullReport);
          setReport(nextReport);
          if (selectedRoute && !nextReport.orders.some((route) => route.order_id === selectedRoute.order_id && route.route_id === selectedRoute.route_id && route.order_as_of_date === selectedRoute.order_as_of_date)) {
            setSelectedRoute(null);
          }
        });
      } else {
        const nextReport = await analyzeTca({
          filters: toTcaPayload(current),
          limit: current.limit,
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

  const fetchOrderReport = useCallback(async (current: CostViewUnifiedFilters) => {
    setIsLoading(true);
    setError(null);
    try {
      const nextReport = await analyzeTcaOrders({
        filters: toTcaPayload(current),
        aggregation: 'aggregated',
        limit: Math.max(current.limit, 200),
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
    void fetchReport(filters, 0);
  }, [fetchReport, filters]);

  /**
   * 统一筛选态写入守卫：不适用字段一律丢弃。
   *
   * 与面板的视觉冻结同源（`isFieldApplicable`），保证「看起来冻结」与
   * 「实际写不进去」不会各写一套而漂移。
   */
  const handleFilterChange = useCallback((patch: Partial<CostViewUnifiedFilters>) => {
    setFilters((current) => {
      const next = { ...current };
      for (const [key, value] of Object.entries(patch) as Array<[FilterFieldKey, unknown]>) {
        if (!isFieldApplicable(activeTab, key, current)) continue;
        Object.assign(next, { [key]: value });
      }
      return next;
    });
  }, [activeTab]);

  const handleApply = useCallback(() => {
    if (activeTab === 'analysis') void fetchReport(filters, 0);
  }, [activeTab, fetchReport, filters]);

  const handleResetFilters = useCallback(() => {
    setFilters(DEFAULT_UNIFIED_FILTERS);
    void fetchReport(DEFAULT_UNIFIED_FILTERS, 0);
  }, [fetchReport]);

  const handlePageChange = useCallback((offset: number) => {
    if (filters.warningOnly && fullResultReport) {
      const nextReport = buildWarningOnlyPage(fullResultReport, config, filters, offset);
      startTransition(() => {
        setReport(nextReport);
        if (selectedRoute && !nextReport.orders.some((route) => route.order_id === selectedRoute.order_id && route.route_id === selectedRoute.route_id && route.order_as_of_date === selectedRoute.order_as_of_date)) {
          setSelectedRoute(null);
        }
      });
      return;
    }

    void fetchReport(filters, offset);
  }, [config, fetchReport, filters, fullResultReport, selectedRoute]);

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
          filters: toTcaPayload(filters),
          aggregation: 'per_order',
          limit: Math.max(filters.limit, 200),
        });

        sourceReport = filters.warningOnly
          ? applyCostViewClientFilters(backendReport, config, filters)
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
  }, [config, filters, fullResultReport, report, selectedRoute]);

  return (
    <div className="space-y-4">
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as CostViewModuleTab)}>
        <TabsList className="grid h-auto w-full grid-cols-4 gap-2 rounded-xl bg-muted/60 p-1 lg:w-fit lg:grid-cols-8">
          <TabsTrigger value="brief"><FileText className="h-4 w-4" />Brief</TabsTrigger>
          <TabsTrigger value="analysis"><BarChart3 className="h-4 w-4" />Analysis</TabsTrigger>
          <TabsTrigger value="trader"><ClipboardList className="h-4 w-4" />Trader</TabsTrigger>
          <TabsTrigger value="scorecard"><Trophy className="h-4 w-4" />Scorecard</TabsTrigger>
          <TabsTrigger value="evaluation"><Scale className="h-4 w-4" />Evaluation</TabsTrigger>
          <TabsTrigger value="report"><FileBarChart className="h-4 w-4" />Report</TabsTrigger>
          <TabsTrigger value="monitoring"><HeartPulse className="h-4 w-4" />Monitoring</TabsTrigger>
          <TabsTrigger value="configure"><Settings2 className="h-4 w-4" />Configure</TabsTrigger>
        </TabsList>

        {/* 整个模块共用的一块筛选面板：不适用的字段按当前子模块冻结 */}
        <div className="mt-4">
          <UnifiedFilterPanel
            activeTab={activeTab}
            filters={filters}
            options={options}
            isLoading={isLoading}
            onChange={handleFilterChange}
            onApply={handleApply}
            onReset={handleResetFilters}
          />
        </div>

        <TabsContent value="brief" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading execution brief…</div>}>
            <LazyExecutionBriefView config={config} filters={filters} />
          </Suspense>
        </TabsContent>

        <TabsContent value="analysis" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading analysis workspace…</div>}>
            <LazyAnalysisView
              config={config}
              error={error}
              filters={filters}
              isLoading={isLoading}
              report={report}
              orderReport={orderReport}
              viewMode={viewMode}
              selectedRoute={selectedRoute}
              onOpenExport={() => setIsExportDialogOpen(true)}
              onPageChange={handlePageChange}
              onRefresh={() => void fetchReport(filters, 0)}
              onSelectRoute={(route) => setSelectedRoute(route)}
              onViewModeChange={(mode) => {
                setViewMode(mode);
                if (mode === 'orders') {
                  void fetchOrderReport(filters);
                }
              }}
            />
          </Suspense>
        </TabsContent>

        <TabsContent value="trader" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading trader review workspace…</div>}>
            <LazyTraderReviewView config={config} filters={filters} onNavigateTab={setActiveTab} />
          </Suspense>
        </TabsContent>

        <TabsContent value="scorecard" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading scorecard workspace…</div>}>
            <LazyScorecardView config={config} filters={filters} />
          </Suspense>
        </TabsContent>

        <TabsContent value="evaluation" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading evaluation workspace…</div>}>
            <LazyEvaluationView filters={filters} />
          </Suspense>
        </TabsContent>

        <TabsContent value="report" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading report workspace…</div>}>
            <LazyReportView config={config} filters={filters} />
          </Suspense>
        </TabsContent>

        <TabsContent value="monitoring" className="mt-4">
          <Suspense fallback={<div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">Loading monitoring workspace…</div>}>
            <LazyMonitoringView filters={filters} />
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
        lastExport={exportState}
        open={isExportDialogOpen}
        selectedOrderAvailable={Boolean(selectedRoute)}
        onExport={handleExport}
        onOpenChange={setIsExportDialogOpen}
      />
    </div>
  );
}