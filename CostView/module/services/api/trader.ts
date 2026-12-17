import type {
  TraderFilterOptions,
  TraderListPayload,
  TraderOrderDetail,
  TraderPeerStats,
} from '../../types';
import {
  downloadResponse,
  fetchApi,
  requestJson,
  type QueryParams,
} from '@shared/services/http-client';
import { sharedFilterParams } from './client';
import type { ExportHtmlThresholdPayload } from './client';

const TRADER_TIMEOUT_MS = 600_000;

// ── Trader review（210 PR-1/2/3）────────────────────────────────────────────

/** 交易员订单列表查询参数（与订单列表/导出共用） */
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
  /** Configure 阈值配置（与 Report 同口径） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
}

/** 构造 /api/tca/trader/* 查询参数（与后端 snake_case 对齐） */
function buildTraderQuery(
  query: TraderListQuery & { tickerPrefix?: string },
  extra?: Record<string, string | undefined>,
): QueryParams {
  return {
    start_date: query.startDate,
    end_date: query.endDate,
    ...sharedFilterParams(query),
    completion_bucket: query.completionBucket,
    quality: query.quality && query.quality !== 'all' ? query.quality : undefined,
    sort: query.sort,
    sort_dir: query.sortDir,
    limit: query.limit,
    offset: query.offset,
    ticker_prefix: query.tickerPrefix,
    thresholds: query.thresholds && Object.keys(query.thresholds).length
      ? JSON.stringify(query.thresholds)
      : undefined,
    ...extra,
  };
}

/** 交易员订单列表（筛选 + 分页口径） */
export async function fetchTraderOrders(query: TraderListQuery): Promise<TraderListPayload> {
  return requestJson<TraderListPayload>('/api/tca/trader/orders', {
    query: buildTraderQuery(query),
    timeoutMs: TRADER_TIMEOUT_MS,
  });
}

/** 订单详情（routes / 成本 / 时间线 / 质量标记） */
export async function fetchTraderOrderDetail(params: {
  orderId: string;
  orderAsOfDate?: string;
  bucketMin?: number;
}): Promise<TraderOrderDetail> {
  return requestJson<TraderOrderDetail>(
    `/api/tca/trader/orders/${encodeURIComponent(params.orderId)}`,
    {
      query: {
        order_as_of_date: params.orderAsOfDate,
        bucket_min: params.bucketMin,
      },
      timeoutMs: TRADER_TIMEOUT_MS,
    },
  );
}

/** peer 统计（8 维度分位 + 同类样本量 + 中位数） */
export async function fetchTraderPeerStats(params: {
  orderId: string;
  orderAsOfDate?: string;
}): Promise<TraderPeerStats> {
  return requestJson<TraderPeerStats>(
    `/api/tca/trader/orders/${encodeURIComponent(params.orderId)}/peer`,
    {
      query: { order_as_of_date: params.orderAsOfDate },
      timeoutMs: TRADER_TIMEOUT_MS,
    },
  );
}

/** 210 §3.4.4: CSV 导出（按列表筛选参数，服务端限制行数） */
export type TraderExportKind = 'orders' | 'fills';

export async function exportTraderCsv(
  kind: TraderExportKind,
  query: TraderListQuery,
  orderId?: string,
): Promise<string> {
  const filters: TraderListQuery = { ...query };
  delete filters.limit;
  delete filters.offset;
  const response = await fetchApi('/api/tca/trader/export', {
    query: buildTraderQuery(filters, { kind, order_id: orderId }),
    timeoutMs: TRADER_TIMEOUT_MS,
  });
  return downloadResponse(
    response,
    `trader_${kind}_${new Date().toISOString().slice(0, 10)}.csv`,
  );
}

/** 筛选项（traders/strategy_types 等，按日期区间去重） */
export async function fetchTraderFilterOptions(params?: {
  startDate?: string;
  endDate?: string;
  tickerPrefix?: string;
}): Promise<TraderFilterOptions> {
  return requestJson<TraderFilterOptions>('/api/tca/trader/filter-options', {
    query: {
      start_date: params?.startDate,
      end_date: params?.endDate,
      ticker_prefix: params?.tickerPrefix,
    },
    timeoutMs: TRADER_TIMEOUT_MS,
  });
}
