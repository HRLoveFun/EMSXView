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
  API_BASE_URL,
  fetchWithTimeout,
  buildMonitoringUrl,
  downloadResponse,
  fetchMonitoringJson,
  getAuthHeaders,
  joinFilter,
  readError,
} from './client';
import type { ExportHtmlThresholdPayload, MonitoringQuery } from './client';

export async function analyzeTca(request: TcaAnalyzeRequest): Promise<TcaReport> {
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/tca/analyze`, { timeoutMs: 600_000,
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as TcaReport;
}

/** 003-tca-core-benchmarks: Order 级 TCA 聚合查询 */
export interface TcaOrderReport {
  filters: TcaAnalyzeRequest['filters'] & { aggregation: string; limit: number; offset: number };
  total_orders: number;
  offset: number;
  limit: number;
  generated_at: string;
  orders: TcaOrderAggregate[];
  /** P0 降级可见性：false 表示订单级聚合未启用（TCA_ORDER_AGG_ENABLED=0），
   *  orders 为空不代表无匹配数据；缺省视为 true（旧后端兼容） */
  order_agg_enabled?: boolean;
}

export async function analyzeTcaOrders(request: TcaAnalyzeRequest): Promise<TcaOrderReport> {
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/tca/analyze-orders`, { timeoutMs: 600_000,
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as TcaOrderReport;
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
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/tca/scorecard`, { timeoutMs: 600_000,
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as ScorecardReport;
}

/** 027：综合评估报告（POST /api/tca/evaluation/report）。
 *
 *  唯一输入是时间范围与作用域过滤 —— 比较维度、基准、检验方法均**不由调用方选择**
 *  （026 的「选维度 / 选基准 / 选方法」形态已按需求修正移除，其端点一并废弃）。
 *  服务端返回覆盖七个比较维度与六个内容领域的完整报告。
 */
export async function fetchEvaluationReport(
  payload: EvaluationReportRequest,
): Promise<EvaluationReport> {
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/tca/evaluation/report`, { timeoutMs: 600_000,
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as EvaluationReport;
}

// -- Monitoring（BDIB 健康 / 指标覆盖率 / 报告聚合）----------------------------

/** 监控查询公共参数：last 预设与 start/end 显式区间二选一（YYYYMMDD） */

export async function fetchBdibHealth(query: MonitoringQuery): Promise<BdibHealthReport> {
  return fetchMonitoringJson<BdibHealthReport>(
    buildMonitoringUrl('/api/tca/monitoring/bdib-health', query),
  );
}

export async function fetchMetricCoverage(
  query: MonitoringQuery,
  metrics?: string[],
  groupByExchange = false,
  granularity?: Granularity,
): Promise<MetricCoverageReport> {
  const extra: Record<string, string> = {};
  if (metrics?.length) extra.metrics = metrics.join(',');
  if (groupByExchange) extra.group_by_exchange = 'true';
  if (granularity) extra.granularity = granularity;
  return fetchMonitoringJson<MetricCoverageReport>(
    buildMonitoringUrl('/api/tca/monitoring/metric-coverage', query, extra),
  );
}

interface ReportSummaryQuery extends MonitoringQuery {
  broker?: string | string[];
  algo?: string | string[];
  symbol?: string | string[];
  exchange?: string | string[];
  metrics?: string[];
  /** 008: 异常路由判定阈值覆盖（与后端 ThresholdRules 契约对齐，页面明细与导出 HTML 同源） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
  minFillCount?: number;
  minNotionalUsd?: number;
  /** 026: 聚合粒度（day/week/month；不传则由后端按 day 取默认） */
  granularity?: Granularity;
}

/** 将单值/数组筛选参数序列化为逗号分隔串 */

export async function fetchTcaReportSummary(query: ReportSummaryQuery): Promise<TcaReportSummary> {
  const extra: Record<string, string> = {};
  const broker = joinFilter(query.broker);
  const algo = joinFilter(query.algo);
  const symbol = joinFilter(query.symbol);
  const exchange = joinFilter(query.exchange);
  if (broker) extra.broker = broker;
  if (algo) extra.algo = algo;
  if (symbol) extra.symbol = symbol;
  if (exchange) extra.exchange = exchange;
  if (query.metrics?.length) extra.metrics = query.metrics.join(',');
  if (query.minFillCount != null) extra.min_fill_count = String(query.minFillCount);
  if (query.minNotionalUsd != null) extra.min_notional_usd = String(query.minNotionalUsd);
  if (query.granularity) extra.granularity = query.granularity;
  // 008: 阈值覆盖随查询下发（JSON 串，与 export-html 端点同契约）
  if (query.thresholds && Object.keys(query.thresholds).length) {
    extra.thresholds = JSON.stringify(query.thresholds);
  }
  return fetchMonitoringJson<TcaReportSummary>(
    buildMonitoringUrl('/api/tca/monitoring/report-summary', query, extra),
  );
}

/** 006/014: 阈值规则 → 导出端点 thresholds 查询参数（与后端 ThresholdRules 契约对齐）。
/** 异常路由判定默认阈值（后端 anomaly-thresholds 端点返回） */
interface AnomalyThresholdsResponse {
  rules: Record<string, ExportHtmlThresholdPayload>;
  rule_meta: Record<string, { label: string; metric_field: string; scale: number }>;
}

/** 008: 拉取后端异常路由判定默认阈值（后端为唯一真相源，前端 Reset/首装从此取） */
export async function fetchAnomalyThresholds(): Promise<AnomalyThresholdsResponse> {
  return fetchMonitoringJson<AnomalyThresholdsResponse>(
    buildMonitoringUrl('/api/tca/monitoring/anomaly-thresholds', {}),
  );
}

/** `/api/tca/data-freshness`：tca_route_summary 新鲜度分级（与管道 SLA 同口径）。
 *
 *  独立于任何 TCA 查询，因此可作为 Brief 的数据就绪标识，不必继承 Analysis 筛选。 */
export interface TcaDataFreshness {
  latest_date: string | null;
  lag_business_days: number | null;
  status: 'ok' | 'warn' | 'fail';
  thresholds: { warn: number; fail: number };
  checked_at: string;
  /** 当日盘中库可用性（决定是否展示「当日临时」入口） */
  intraday?: {
    available: boolean;
    trade_date: string;
    as_of: string | null;
  };
}

export async function fetchDataFreshness(): Promise<TcaDataFreshness> {
  return fetchMonitoringJson<TcaDataFreshness>('/api/tca/data-freshness');
}

interface ExportHtmlQuery extends MonitoringQuery {
  broker?: string | string[];
  algo?: string | string[];
  symbol?: string | string[];
  exchange?: string | string[];
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
  minFillCount?: number;
  minNotionalUsd?: number;
  /** 026: 聚合粒度（与页面视图同参数，导出报告与页面口径一致） */
  granularity?: Granularity;
}

/** 报告/导出类端点共用的筛选参数序列化（含阈值/下限/粒度） */
function buildExportParams(query: ExportHtmlQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.startDate && query.endDate) {
    params.set('start_date', query.startDate);
    params.set('end_date', query.endDate);
  } else if (query.last) {
    params.set('last', query.last);
  }
  for (const [key, value] of Object.entries({
    broker: joinFilter(query.broker), algo: joinFilter(query.algo),
    symbol: joinFilter(query.symbol), exchange: joinFilter(query.exchange),
  })) {
    if (value) params.set(key, value);
  }
  if (query.thresholds && Object.keys(query.thresholds).length) {
    params.set('thresholds', JSON.stringify(query.thresholds));
  }
  if (query.minFillCount != null) {
    params.set('min_fill_count', String(query.minFillCount));
  }
  if (query.minNotionalUsd != null) {
    params.set('min_notional_usd', String(query.minNotionalUsd));
  }
  if (query.granularity) {
    params.set('granularity', query.granularity);
  }
  return params;
}

/** 006: 一键导出 HTML 报告（附件下载）。返回下载文件名。 */
export async function fetchExportHtml(query: ExportHtmlQuery): Promise<string> {
  const params = buildExportParams(query);
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/tca/monitoring/export-html?${params.toString()}`,
    { timeoutMs: 600_000, headers: getAuthHeaders() },
  );
  return downloadResponse(
    response,
    `tca_report_${new Date().toISOString().slice(0, 10)}.html`,
  );
}

/** 下载当前筛选下的异常路由全量 CSV（与页面/HTML 导出同参数）。 */
export async function fetchExportAnomalyCsv(query: ExportHtmlQuery): Promise<string> {
  const params = buildExportParams(query);
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/tca/monitoring/export-anomaly-csv?${params.toString()}`,
    { timeoutMs: 600_000, headers: getAuthHeaders() },
  );
  return downloadResponse(
    response,
    `anomaly_${new Date().toISOString().slice(0, 10)}.csv`,
  );
}

