import { BarChart3, Database, Download, RefreshCw, ShieldAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { describeActiveQuery, formatYmd } from '../lib/overview-query';
import { countAlertOrders } from '../lib/thresholds';
import type {
  CostViewConfig,
  CostViewExportState,
  CostViewFilterFormState,
  TcaReport,
} from '../types';
import { RegimeDistributionPanel } from './RegimeDistributionPanel';

interface OverviewViewProps {
  config: CostViewConfig;
  error: string | null;
  exportState: CostViewExportState;
  filterForm: CostViewFilterFormState;
  isLoading: boolean;
  report: TcaReport | null;
  onClearFilters: () => void;
  onGoToAnalysis: () => void;
  onOpenExport: () => void;
  onRefresh: () => void;
  onNavigateToDatabase?: () => void;
}

function formatRelativeTime(value: string | null): string | null {
  if (!value) return null;

  const deltaMs = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(deltaMs) || deltaMs < 0) {
    return null;
  }

  const seconds = Math.round(deltaMs / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}

export function OverviewView({ config, error, exportState, filterForm, isLoading, report, onClearFilters, onGoToAnalysis, onOpenExport, onRefresh, onNavigateToDatabase }: OverviewViewProps) {
  const alertCount = report ? countAlertOrders(report.orders, config) : 0;
  const activeQuery = describeActiveQuery(filterForm, report);
  const activeQueryLabel = activeQuery.length
    ? activeQuery.join(' · ')
    : '默认查询（最近交易日）';
  // 后端总会回填解析后的日期，因此「日期」本身不算用户筛选；
  // 只有订单号/算法/券商/标的/仅看告警 才需要提供清除入口。
  const hasClientFilters = Boolean(
    filterForm.orderIds.trim()
    || filterForm.algo
    || filterForm.broker.trim()
    || filterForm.symbol.trim()
    || filterForm.warningOnly,
  );
  const rangeLabel = (() => {
    const start = formatYmd(report?.filters?.start_date);
    const end = formatYmd(report?.filters?.end_date);
    return start || end ? `${start ?? '…'} ~ ${end ?? '…'}` : '默认区间';
  })();
  const latestOrderDate = report?.orders.reduce<string | null>((acc, route) => {
    const d = route.order_as_of_date;
    if (!d) return acc;
    return !acc || d > acc ? d : acc;
  }, null) ?? null;
  const generatedAge = formatRelativeTime(report?.generated_at ?? null);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold">CostView Overview</h2>
          <p className="text-sm text-muted-foreground">Data readiness, alert state, and market regime context.</p>
          <p className="mt-1 text-xs text-muted-foreground">
            当前查询：{activeQueryLabel}
            {hasClientFilters ? (
              <button
                type="button"
                onClick={onClearFilters}
                className="ml-2 font-medium text-primary hover:underline"
              >
                Clear filters
              </button>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={onRefresh} disabled={isLoading}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>
          <Button variant="outline" onClick={onGoToAnalysis}><BarChart3 className="mr-2 h-4 w-4" />Open Analysis</Button>
          <Button variant="outline" onClick={onOpenExport}><Download className="mr-2 h-4 w-4" />Export</Button>
          {onNavigateToDatabase && (
            <Button variant="outline" onClick={onNavigateToDatabase}>
              <Database className="mr-2 h-4 w-4" />Manage Data
            </Button>
          )}
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Analysis error</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {/* 零匹配（后端 200 + total_orders=0）与"数据未生成"（503）语义不同，
          须显式区分，否则空结果会被读成"没有数据" */}
      {!error && report && report.total_orders === 0 ? (
        <Alert>
          <AlertTitle>
            {filterForm.warningOnly ? 'No alert routes in this query' : 'No matching routes'}
          </AlertTitle>
          <AlertDescription className="space-y-2">
            <p>
              {filterForm.warningOnly
                ? `当前启用了「仅看告警订单」，本次查询（${rangeLabel}）内没有命中阈值的订单。可关闭该筛选或清除筛选后重试。`
                : `当前筛选条件未命中任何路由（${activeQueryLabel}）。库内数据可用——请放宽日期范围或清除筛选后重试。`}
            </p>
            <Button size="sm" variant="outline" onClick={onClearFilters}>Clear filters</Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Data Freshness</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold font-mono">{latestOrderDate ?? '—'}</div>
            <p className="mt-2 text-xs text-muted-foreground">
              Latest order date in the loaded result set
              {generatedAge ? ` · fetched ${generatedAge}` : ''}.
            </p>
            {onNavigateToDatabase && (
              <button
                type="button"
                onClick={onNavigateToDatabase}
                className="mt-2 text-xs font-medium text-primary hover:underline"
              >
                Open Database module →
              </button>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Coverage</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{report?.total_orders ?? 0}</div>
            <p className="mt-2 text-xs text-muted-foreground">Routes in the latest loaded result set.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Alert Routes</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{alertCount}</div>
            <p className="mt-2 text-xs text-muted-foreground">Routes currently breaching local threshold rules.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Last Export</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-sm font-medium">{exportState.lastExportFormat ? `${exportState.lastExportFormat.toUpperCase()} · ${exportState.lastExportScope}` : 'None yet'}</div>
            <p className="mt-2 text-xs text-muted-foreground">{exportState.lastExportAt ? new Date(exportState.lastExportAt).toLocaleString() : 'No export has been run in this browser.'}</p>
          </CardContent>
        </Card>
      </div>

      <RegimeDistributionPanel
        startDate={(() => {
          const d = new Date();
          d.setDate(d.getDate() - 30);
          return d.toISOString().slice(0, 10);
        })()}
        endDate={new Date().toISOString().slice(0, 10)}
      />
    </div>
  );
}