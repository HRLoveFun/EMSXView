import type {
  BdibHealthReport,
  EvaluationReport,
  EvaluationReportRequest,
  Granularity,
  MetricCoverageReport,
  ScorecardReport,
  ScorecardRequestPayload,
  TcaAnalyzeRequest,
  TcaOrderAggregate,
  TcaReport,
  TcaReportSummary,
} from '../../types';
import {
  downloadResponse,
  fetchApi,
  requestJson,
  type QueryParams,
} from '@shared/services/http-client';
import { toTimeRangeParams } from './client';
import type { ExportHtmlThresholdPayload, MonitoringQuery } from './client';

const TCA_TIMEOUT_MS = 600_000;

export async function analyzeTca(request: TcaAnalyzeRequest): Promise<TcaReport> {
  return requestJson<TcaReport>('/api/tca/analyze', {
    method: 'POST',
    body: request,
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

/** 003-tca-core-benchmarks: Order → TCA 聚合 */
export interface TcaOrderReport {
  filters: TcaAnalyzeRequest['filters'] & { aggregation: string; limit: number; offset: number };
  total_orders: number;
  offset: number;
  limit: number;
  generated_at: string;
  orders: TcaOrderAggregate[];
  /** P0 降级：false 时返回未聚合订单（TCA_ORDER_AGG_ENABLED=0），orders 与 per-order 同义；默认 true（聚合口径） */
  order_agg_enabled?: boolean;
}

export async function analyzeTcaOrders(request: TcaAnalyzeRequest): Promise<TcaOrderReport> {
  return requestJson<TcaOrderReport>('/api/tca/analyze-orders', {
    method: 'POST',
    body: request,
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

export async function fetchAllFilteredOrders(
  request: Omit<TcaAnalyzeRequest, 'offset' | 'limit'> & { limit?: number },
): Promise<TcaReport> {
  const pageSize = request.limit ?? 200;
  let offset = 0;
  let totalOrders = 0;
  let generatedAt = new Date().toISOString();
  let filters: TcaReport['filters'] = {
    aggregation: request.aggregation ?? 'per_order',
    limit: pageSize,
    offset: 0,
    ...request.filters,
  };
  const orders: TcaReport['orders'] = [];

  do {
    const page = await analyzeTca({
      ...request,
      limit: pageSize,
      offset,
    });

    totalOrders = page.total_orders;
    generatedAt = page.generated_at;
    filters = page.filters;
    orders.push(...page.orders);
    offset += page.limit;
  } while (orders.length < totalOrders);

  return {
    filters: {
      ...filters,
      limit: orders.length || pageSize,
      offset: 0,
    },
    total_orders: totalOrders,
    offset: 0,
    limit: orders.length || pageSize,
    generated_at: generatedAt,
    orders,
  };
}

export async function fetchScorecard(payload: ScorecardRequestPayload): Promise<ScorecardReport> {
  return requestJson<ScorecardReport>('/api/tca/scorecard', {
    method: 'POST',
    body: payload,
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

/** 027: 算法执行质量评估（POST /api/tca/evaluation/report） */
export async function fetchEvaluationReport(
  payload: EvaluationReportRequest,
): Promise<EvaluationReport> {
  return requestJson<EvaluationReport>('/api/tca/evaluation/report', {
    method: 'POST',
    body: payload,
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

// ── Monitoring（BDIB 健康 / 指标覆盖 / 报告聚合）────────────────────────

/** 指标覆盖查询：last 或 start/end（YYYYMMDD） */
export async function fetchBdibHealth(query: MonitoringQuery): Promise<BdibHealthReport> {
  return requestJson<BdibHealthReport>('/api/tca/monitoring/bdib-health', {
    query: toTimeRangeParams(query),
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

export async function fetchMetricCoverage(
  query: MonitoringQuery,
  metrics?: string[],
  groupByExchange = false,
  granularity?: Granularity,
): Promise<MetricCoverageReport> {
  const params: QueryParams = {
    ...toTimeRangeParams(query),
    metrics,
    group_by_exchange: groupByExchange ? 'true' : undefined,
    granularity,
  };
  return requestJson<MetricCoverageReport>('/api/tca/monitoring/metric-coverage', {
    query: params,
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

interface ReportSummaryQuery extends MonitoringQuery {
  broker?: string | string[];
  algo?: string | string[];
  symbol?: string | string[];
  exchange?: string | string[];
  metrics?: string[];
  /** 008: 前端阈值配置（仅随请求带业务阈值，不落库；HTML 导出同参数） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
  minFillCount?: number;
  minNotionalUsd?: number;
  /** 026: 粒度（day/week/month；报告聚合以日为单位） */
  granularity?: Granularity;
}

function reportQueryParams(query: ReportSummaryQuery): QueryParams {
  return {
    ...toTimeRangeParams(query),
    broker: query.broker,
    algo: query.algo,
    symbol: query.symbol,
    exchange: query.exchange,
    metrics: query.metrics,
    min_fill_count: query.minFillCount,
    min_notional_usd: query.minNotionalUsd,
    granularity: query.granularity,
    thresholds: query.thresholds && Object.keys(query.thresholds).length
      ? JSON.stringify(query.thresholds)
      : undefined,
  };
}

/** 报告聚合查询（与 HTML 导出共用查询参数） */
export async function fetchTcaReportSummary(query: ReportSummaryQuery): Promise<TcaReportSummary> {
  return requestJson<TcaReportSummary>('/api/tca/monitoring/report-summary', {
    query: reportQueryParams(query),
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

/** 006/014: 异常路由阈值（后端内置默认值，前端首装同步） */
interface AnomalyThresholdsResponse {
  rules: Record<string, ExportHtmlThresholdPayload>;
  rule_meta: Record<string, { label: string; metric_field: string; scale: number }>;
}

export async function fetchAnomalyThresholds(): Promise<AnomalyThresholdsResponse> {
  return requestJson<AnomalyThresholdsResponse>('/api/tca/monitoring/anomaly-thresholds', {
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

/** `/api/tca/data-freshness`: tca_route_summary 数据新鲜度 */
export interface TcaDataFreshness {
  latest_date: string | null;
  lag_business_days: number | null;
  status: 'ok' | 'warn' | 'fail';
  thresholds: { warn: number; fail: number };
  checked_at: string;
  /** 盘中可用性（当天数据仍待落库时） */
  intraday?: {
    available: boolean;
    trade_date: string;
    as_of: string | null;
  };
}

export async function fetchDataFreshness(): Promise<TcaDataFreshness> {
  return requestJson<TcaDataFreshness>('/api/tca/data-freshness', {
    timeoutMs: TCA_TIMEOUT_MS,
  });
}

interface ExportHtmlQuery extends MonitoringQuery {
  broker?: string | string[];
  algo?: string | string[];
  symbol?: string | string[];
  exchange?: string | string[];
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
  minFillCount?: number;
  minNotionalUsd?: number;
  /** 026: 粒度（与页面报告同参数） */
  granularity?: Granularity;
}

/** 导出查询参数（与 report-summary 同口径） */
function buildExportQuery(query: ExportHtmlQuery): QueryParams {
  return {
    ...toTimeRangeParams(query),
    broker: query.broker,
    algo: query.algo,
    symbol: query.symbol,
    exchange: query.exchange,
    thresholds: query.thresholds && Object.keys(query.thresholds).length
      ? JSON.stringify(query.thresholds)
      : undefined,
    min_fill_count: query.minFillCount,
    min_notional_usd: query.minNotionalUsd,
    granularity: query.granularity,
  };
}

/** 006: 下载 HTML 报告（触发浏览器保存） */
export async function fetchExportHtml(query: ExportHtmlQuery): Promise<string> {
  const response = await fetchApi('/api/tca/monitoring/export-html', {
    query: buildExportQuery(query),
    timeoutMs: TCA_TIMEOUT_MS,
  });
  return downloadResponse(
    response,
    `tca_report_${new Date().toISOString().slice(0, 10)}.html`,
  );
}

/** 下载异常路由明细 CSV（与页面/HTML 同筛选参数） */
export async function fetchExportAnomalyCsv(query: ExportHtmlQuery): Promise<string> {
  const response = await fetchApi('/api/tca/monitoring/export-anomaly-csv', {
    query: buildExportQuery(query),
    timeoutMs: TCA_TIMEOUT_MS,
  });
  return downloadResponse(
    response,
    `anomaly_${new Date().toISOString().slice(0, 10)}.csv`,
  );
}
