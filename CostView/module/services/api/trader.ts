import type {
  TraderFilterOptions,
  TraderListPayload,
  TraderOrderDetail,
  TraderPeerStats,
} from '../../types';
import {
  API_BASE_URL,
  fetchWithTimeout,
  downloadResponse,
  fetchMonitoringJson,
  getAuthHeaders,
  joinFilter,
} from './client';
import type { ExportHtmlThresholdPayload } from './client';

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
  const response = await fetchWithTimeout(url, { headers: getAuthHeaders(), timeoutMs: 600_000 });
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
