import type {
  BdibHealthReport,
  BriefPeriodPreset,
  EvaluationReport,
  EvaluationReportRequest,
  ExecutionBriefPayload,
  Granularity,
  LastPreset,
  MetricCoverageReport,
  ScorecardReport,
  ScorecardRequestPayload,
  TcaAnalyzeRequest,
  TcaOrderAggregate,
  TcaReport,
  TcaReportSummary,
  ThresholdRule,
  TraderFilterOptions,
  TraderListPayload,
  TraderOrderDetail,
  TraderPeerStats,
} from '../types';
import { downloadBlob } from '../lib/export';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
const TOKEN_KEY = 'emsx_token';

// 010-extract-pipeline: 数据更新维护已迁独立项目 EMSXDataPipeline Runner。
// 跑数触发是**运维显式动作**（POST /api/tca/runner/run，或独立仓库的 Runner），
// 前端不自动触发：自动跑数会消耗 Bloomberg 配额，且与「数据更新由独立仓库
// 独占写入」的架构决定冲突。数据未生成时后端返回结构化 503 data_not_ready，
// 前端按可操作文案展示（见 readError）。

function getAuthHeaders(): HeadersInit {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    (headers as Record<string, string>).Authorization = `Bearer ${token}`;
  }
  return headers;
}

/** 把错误载荷渲染为可读文案：支持字符串与结构化 `{code, message}`。
 *
 *  后端错误载荷有两种形态（同一份端点代码、两种部署方式）：
 *   · 合并模式 :3000 —— ApiResponse 信封，错误在 `error` 字段；
 *   · CostView standalone :8002 —— 原始 FastAPI，错误在 `detail` 字段。
 *  业务降级（data_not_ready / query_timeout / ...）统一渲染为
 *  `[<code>] <message>`，与后端 backend/api/errors.py 的放行格式一致。 */
function formatErrorPayload(payload: unknown): string | null {
  if (typeof payload === 'string') return payload.trim() ? payload : null;
  if (payload && typeof payload === 'object') {
    const { code, message } = payload as { code?: unknown; message?: unknown };
    if (typeof message === 'string' && message.trim()) {
      return typeof code === 'string' && code ? `[${code}] ${message}` : message;
    }
  }
  return null;
}

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({}));
  // error 优先于 detail：合并模式下自定义异常处理器把 detail 写入 ApiResponse.error，
  // `detail` 恒为 undefined —— 此前先读 detail 导致结构化降级文案全部丢失，
  // 只剩兜底的 "Internal server error"。
  return formatErrorPayload(body?.error)
    ?? formatErrorPayload(body?.detail)
    ?? `Request failed: ${response.status}`;
}

export async function analyzeTca(request: TcaAnalyzeRequest): Promise<TcaReport> {
  const response = await fetch(`${API_BASE_URL}/api/tca/analyze`, {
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
  const response = await fetch(`${API_BASE_URL}/api/tca/analyze-orders`, {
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
  const response = await fetch(`${API_BASE_URL}/api/tca/scorecard`, {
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
  const response = await fetch(`${API_BASE_URL}/api/tca/evaluation/report`, {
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
interface MonitoringQuery {
  last?: LastPreset;
  startDate?: string;
  endDate?: string;
}

/** 组装监控端点查询串（时间范围互斥：显式区间优先忽略 last 由调用方保证） */
function buildMonitoringUrl(path: string, query: MonitoringQuery, extra?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (query.startDate && query.endDate) {
    params.set('start_date', query.startDate);
    params.set('end_date', query.endDate);
  } else if (query.last) {
    params.set('last', query.last);
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value) params.set(key, value);
  }
  const qs = params.toString();
  return `${API_BASE_URL}${path}${qs ? `?${qs}` : ''}`;
}

/** GET JSON 并解包 {success, data, message} 响应 */
async function fetchMonitoringJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: getAuthHeaders() });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  const json = await response.json();
  return json.data as T;
}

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
function joinFilter(value: string | string[] | undefined): string | undefined {
  if (!value) return undefined;
  if (Array.isArray(value)) return value.filter(Boolean).join(',') || undefined;
  return value;
}

/** 报告筛选选项（时间无关、不受当前 exchange 过滤）；替代首屏二次 report-summary。 */
export interface ReportFilterOptions {
  brokers: string[];
  algos: string[];
  symbols: string[];
  exchanges?: string[];
}

export async function fetchReportFilterOptions(): Promise<ReportFilterOptions> {
  return fetchMonitoringJson<ReportFilterOptions>(
    `${API_BASE_URL}/api/tca/monitoring/report-filter-options`,
  );
}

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
 *  双档（ADR-0018）：warning 决定是否入清单，critical 仅用于分级标注。
 *  mode 直接复用 ThresholdRule 的联合类型，避免模式枚举在多处各写一份。 */
export interface ExportHtmlThresholdPayload {
  mode: ThresholdRule['mode'];
  warning: number;
  critical: number;
  enabled: boolean;
}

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

/** 006: 一键导出 HTML 报告（附件下载）。返回下载文件名。 */
export async function fetchExportHtml(query: ExportHtmlQuery): Promise<string> {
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

  const response = await fetch(
    `${API_BASE_URL}/api/tca/monitoring/export-html?${params.toString()}`,
    { headers: getAuthHeaders() },
  );
  return downloadResponse(
    response,
    `tca_report_${new Date().toISOString().slice(0, 10)}.html`,
  );
}

/** 附件下载公共实现：错误渲染 + Content-Disposition 文件名 + 触发浏览器保存。
 *  006 export-html 与 210 PR-10 trader CSV 共用，避免两份下载代码漂移。 */
async function downloadResponse(response: Response, fallbackName: string): Promise<string> {
  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const fileName = match?.[1] ?? fallbackName;
  downloadBlob(blob, fileName);
  return fileName;
}

// -- Trader review（210 PR-1/2/3）----------------------------------------------

/** 交易员复盘台列表查询参数（多值维度后端按「任一路由命中」过滤） */
export interface TraderListQuery {
  startDate?: string;
  endDate?: string;
  trader?: string[];
  ticker?: string[];
  exchange?: string[];
  side?: string[];
  strategyType?: string[];
  algo?: string[];
  broker?: string[];
  completionBucket?: string;
  quality?: string;
  sort?: string;
  sortDir?: string;
  limit?: number;
  offset?: number;
  /** Configure 阈值覆盖（与 Report 同契约；缺省用后端默认） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
}

/** 组装 /api/tca/trader/* 查询串（多值维度逗号拼接，与后端 parse_multi 对齐）。
 *  ``extra`` 承载端点专有参数（导出：kind / order_id），筛选序列化只有一份实现。 */
function buildTraderUrl(
  path: string,
  query: TraderListQuery & { tickerPrefix?: string },
  extra?: Record<string, string | undefined>,
): string {
  const params = new URLSearchParams();
  if (query.startDate) params.set('start_date', query.startDate);
  if (query.endDate) params.set('end_date', query.endDate);
  for (const [key, value] of Object.entries({
    trader: joinFilter(query.trader),
    ticker: joinFilter(query.ticker),
    exchange: joinFilter(query.exchange),
    side: joinFilter(query.side),
    strategy_type: joinFilter(query.strategyType),
    algo: joinFilter(query.algo),
    broker: joinFilter(query.broker),
  })) {
    if (value) params.set(key, value);
  }
  if (query.completionBucket) params.set('completion_bucket', query.completionBucket);
  if (query.quality && query.quality !== 'all') params.set('quality', query.quality);
  if (query.sort) params.set('sort', query.sort);
  if (query.sortDir) params.set('sort_dir', query.sortDir);
  if (query.limit != null) params.set('limit', String(query.limit));
  if (query.offset != null) params.set('offset', String(query.offset));
  if (query.tickerPrefix) params.set('ticker_prefix', query.tickerPrefix);
  if (query.thresholds && Object.keys(query.thresholds).length) {
    params.set('thresholds', JSON.stringify(query.thresholds));
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value) params.set(key, value);
  }
  const qs = params.toString();
  return `${API_BASE_URL}${path}${qs ? `?${qs}` : ''}`;
}

/** 210 §3.4.1：订单列表（服务端分页/排序 + KPI + 质量探针 + 当前页逐笔补列） */
export async function fetchTraderOrders(query: TraderListQuery): Promise<TraderListPayload> {
  return fetchMonitoringJson<TraderListPayload>(buildTraderUrl('/api/tca/trader/orders', query));
}

/**
 * 210 §3.4.2：订单详情（routes / 逐笔 / 时间线逐桶 / 成本分解 / 质量徽章）。
 *
 * 跨日订单必须带 ``orderAsOfDate``（后端 (OrderId, 日期) 唯一定位，缺失时按库内
 * 日期回退）；``bucketMin`` 仅接受后端白名单（5 / 15），非法值后端返回 422。
 */
export async function fetchTraderOrderDetail(params: {
  orderId: string;
  orderAsOfDate?: string;
  bucketMin?: number;
}): Promise<TraderOrderDetail> {
  const search = new URLSearchParams();
  if (params.orderAsOfDate) search.set('order_as_of_date', params.orderAsOfDate);
  if (params.bucketMin != null) search.set('bucket_min', String(params.bucketMin));
  const qs = search.toString();
  return fetchMonitoringJson<TraderOrderDetail>(
    `${API_BASE_URL}/api/tca/trader/orders/${encodeURIComponent(params.orderId)}${qs ? `?${qs}` : ''}`,
  );
}

/**
 * 210 §3.4.3：同类 peer 分位（8 维指纹 + 两级口径 + 延迟 p90）。
 *
 * 与详情分离懒加载：peer 要聚合 180 天同类样本，不应阻塞详情首屏；
 * 服务端按「订单 + 数据最新日期」缓存 10 分钟，重复选中同一订单很快返回。
 */
export async function fetchTraderPeerStats(params: {
  orderId: string;
  orderAsOfDate?: string;
}): Promise<TraderPeerStats> {
  const search = new URLSearchParams();
  if (params.orderAsOfDate) search.set('order_as_of_date', params.orderAsOfDate);
  const qs = search.toString();
  return fetchMonitoringJson<TraderPeerStats>(
    `${API_BASE_URL}/api/tca/trader/orders/${encodeURIComponent(params.orderId)}/peer`
    + (qs ? `?${qs}` : ''),
  );
}

/** 210 §3.4.4：CSV 导出类型（订单汇总 / 成交明细） */
export type TraderExportKind = 'orders' | 'fills';

/**
 * 210 §3.4.4：交易员 CSV 导出（服务端生成，与列表同一筛选，不含分页）。
 *
 * 后端上限 orders 50,000 / fills 500,000，超出返回 422；调用方把错误文案
 * 直接展示，并提示缩小日期范围或加筛选条件。`orderId` 用于导出单笔成交。
 */
export async function exportTraderCsv(
  kind: TraderExportKind,
  query: TraderListQuery,
  orderId?: string,
): Promise<string> {
  const filters: TraderListQuery = { ...query };
  delete filters.limit;
  delete filters.offset;
  const url = buildTraderUrl('/api/tca/trader/export', filters, {
    kind,
    order_id: orderId,
  });
  const response = await fetch(url, { headers: getAuthHeaders() });
  return downloadResponse(
    response,
    `trader_${kind}_${new Date().toISOString().slice(0, 10)}.csv`,
  );
}

/** 210 §3.4.5：筛选下拉（traders/strategy_types 逐查询，其余复用维度表） */
export async function fetchTraderFilterOptions(params?: {
  startDate?: string;
  endDate?: string;
  tickerPrefix?: string;
}): Promise<TraderFilterOptions> {
  return fetchMonitoringJson<TraderFilterOptions>(
    buildTraderUrl('/api/tca/trader/filter-options', {
      startDate: params?.startDate,
      endDate: params?.endDate,
      tickerPrefix: params?.tickerPrefix,
    }),
  );
}

// -- Execution brief（230）-----------------------------------------------------

/** 执行简报查询参数（期间预设或自定义区间；维度多值逗号拼接）。 */
export interface ExecutionBriefQuery {
  preset: BriefPeriodPreset;
  /** custom 模式必填（YYYY-MM-DD 或 YYYYMMDD） */
  startDate?: string;
  endDate?: string;
  trader?: string[];
  ticker?: string[];
  exchange?: string[];
  side?: string[];
  strategyType?: string[];
  algo?: string[];
  broker?: string[];
  topN?: number;
  /** Configure 阈值覆盖（与 Report 同契约；缺省用后端默认） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
}

/** GET /api/tca/brief：订单级执行摘要（概览 / 买卖 / 完成分桶 / 成本 / 异常）。 */
export async function fetchExecutionBrief(
  query: ExecutionBriefQuery,
): Promise<ExecutionBriefPayload> {
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries({
    trader: joinFilter(query.trader),
    ticker: joinFilter(query.ticker),
    exchange: joinFilter(query.exchange),
    side: joinFilter(query.side),
    strategy_type: joinFilter(query.strategyType),
    algo: joinFilter(query.algo),
    broker: joinFilter(query.broker),
  })) {
    if (value) extra[key] = value;
  }
  if (query.topN != null) extra.top_n = String(query.topN);
  if (query.thresholds && Object.keys(query.thresholds).length) {
    extra.thresholds = JSON.stringify(query.thresholds);
  }
  const period = query.preset === 'custom'
    ? {
        startDate: query.startDate?.replace(/-/g, ''),
        endDate: query.endDate?.replace(/-/g, ''),
      }
    : { last: query.preset as LastPreset };
  return fetchMonitoringJson<ExecutionBriefPayload>(
    buildMonitoringUrl('/api/tca/brief', period, extra),
  );
}

// -- Regime distribution ------------------------------------------------------

export interface RegimeDistributionRow {
  date: string;
  market_code: string;
  low: number;
  normal: number;
  high: number;
  extreme: number;
  none: number;
  total: number;
}

interface RegimeDistributionResponse {
  success: boolean;
  rows: RegimeDistributionRow[];
  regime_dim: string;
  config_version: string | null;
  start_date: string;
  end_date: string;
  /** regime 标签的最新交易日（YYYY-MM-DD）；区间无数据时用于披露真实数据边界 */
  latest_date?: string | null;
}

export async function fetchRegimeDistribution(params: {
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  regimeDim?: 'vol_regime' | 'liq_regime' | 'trend_regime';
}): Promise<RegimeDistributionResponse> {
  const url = new URL(
    `${API_BASE_URL}/api/costview/regime-distribution`,
    window.location.origin,
  );
  url.searchParams.set('start_date', params.startDate);
  url.searchParams.set('end_date', params.endDate);
  url.searchParams.set('regime_dim', params.regimeDim ?? 'vol_regime');
  const response = await fetch(url.toString().replace(window.location.origin, API_BASE_URL || ''), {
    method: 'GET',
    headers: getAuthHeaders(),
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  return (await response.json()) as RegimeDistributionResponse;
}
