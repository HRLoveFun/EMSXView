import type { ThresholdRule } from '../../types';
import type { QueryParams } from '@shared/services/http-client';

export {
  API_BASE_URL,
  fetchWithTimeout,
  getAuthHeaders,
  fetchApi,
  requestJson,
  downloadResponse,
  readApiError as readError,
} from '@shared/services/http-client';

export interface ExportHtmlThresholdPayload {
  mode: ThresholdRule['mode'];
  warning: number;
  critical: number;
  enabled: boolean;
}

export interface MonitoringQuery {
  /** 期间预设：各端点自行校验白名单（Brief 额外支持 today/prev） */
  last?: string;
  startDate?: string;
  endDate?: string;
}

/** 时间范围查询参数（显式 start/end 优先于 last，与后端约定一致） */
export function toTimeRangeParams(query: MonitoringQuery): QueryParams {
  if (query.startDate && query.endDate) {
    return { start_date: query.startDate, end_date: query.endDate };
  }
  return query.last ? { last: query.last } : {};
}

interface SharedFilterQuery {
  trader?: string[];
  ticker?: string[];
  exchange?: string[];
  side?: string[];
  strategyType?: string[];
  algo?: string[];
  broker?: string[];
}

/** 共享筛选字段 → 后端 snake_case 查询参数（数组由 buildQueryString 以逗号连接） */
export function sharedFilterParams(query: SharedFilterQuery): QueryParams {
  return {
    trader: query.trader,
    ticker: query.ticker,
    exchange: query.exchange,
    side: query.side,
    strategy_type: query.strategyType,
    algo: query.algo,
    broker: query.broker,
  };
}
