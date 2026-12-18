import {
  API_BASE_URL,
  buildQueryString,
  getToken,
  requestJson,
  type QueryParams,
} from '@shared/services/http-client';
import type { MarketStateSnapshot } from '../types';
import type { MonitorBoardPayload, MonitorPoolSummary, TickerDetailPayload } from '../types';

const MARKETVIEW_TIMEOUT_MS = 60_000;
const MARKETVIEW_GATEWAY_HINT =
  'MarketView service unavailable — start it with "python MarketView/main.py" (or emsxview.bat start)';

/**
 * 超过该数量时改用 `pool_id`：几百个 ticker 拼进 URL 会把 WS 握手请求行推到
 * uvicorn/websockets 的 ~8KB 上限之上，服务端直接 400（表现为实时列一直
 * connecting）。300 个约 6KB，留足余量。
 */
const POOL_ID_TICKER_THRESHOLD = 300;

function marketStateWhitelistParams(
  tickers: string[] | undefined,
  poolId?: string | null,
): QueryParams {
  const usePoolId = Boolean(poolId) && (tickers?.length ?? 0) > POOL_ID_TICKER_THRESHOLD;
  if (usePoolId) return { pool_id: poolId };
  if (tickers?.length) return { tickers: tickers.join(',') };
  return {};
}

const marketViewRequest = {
  timeoutMs: MARKETVIEW_TIMEOUT_MS,
  gatewayHint: MARKETVIEW_GATEWAY_HINT,
} as const;

// 057 DL-15：盘中市场状态快照（实时列数据源；开关关闭时 enabled=false）
export async function fetchMarketStateSnapshot(
  tickers?: string[],
  poolId?: string | null,
  signal?: AbortSignal,
): Promise<MarketStateSnapshot> {
  return requestJson<MarketStateSnapshot>('/api/market-state/snapshot', {
    ...marketViewRequest,
    query: marketStateWhitelistParams(tickers, poolId),
    signal,
  });
}

/**
 * 盘中市场状态 WebSocket 地址（core 后端 `/ws/market-state`）。
 *
 * `VITE_API_URL` 为空时走同源（dev server 的 `/ws` 代理）；配置为 http(s) 绝对
 * 地址时同端口换成 ws(s)。tickers/pool_id 作为连接期白名单，切换股票池时由
 * 调用方重连；整池较大时只传 pool_id，避免触发握手请求行长度上限。
 */
export function resolveMarketStateStreamUrl(
  tickers: string[] = [],
  poolId?: string | null,
): string {
  const base = API_BASE_URL;
  const origin = base
    ? base.replace(/^http/, 'ws')
    : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
  const token = typeof localStorage !== 'undefined' ? getToken() : null;
  const query = buildQueryString({
    ...marketStateWhitelistParams(tickers, poolId),
    token,
  });
  return `${origin}/ws/market-state${query ? `?${query}` : ''}`;
}

// ── 057 节点一：监控台（高亮面板 + 监控表 + 行详情）─────────────────────

/** 可用指数池（表源优先；缺表时后端回落 config 验证池）。 */
export async function fetchMonitorPools(): Promise<MonitorPoolSummary[]> {
  return requestJson<MonitorPoolSummary[]>('/api/marketview/pools', {
    ...marketViewRequest,
    unwrap: 'raw',
  });
}

export async function fetchMonitorBoard(
  poolId?: string,
  tradeDate?: string,
): Promise<MonitorBoardPayload> {
  return requestJson<MonitorBoardPayload>('/api/marketview/monitor-board', {
    ...marketViewRequest,
    query: { pool_id: poolId, trade_date: tradeDate },
  });
}

export async function fetchTickerDetail(
  ticker: string,
  tradeDate?: string,
): Promise<TickerDetailPayload> {
  return requestJson<TickerDetailPayload>('/api/marketview/ticker-detail', {
    ...marketViewRequest,
    query: { ticker, trade_date: tradeDate },
  });
}

interface SubscribeResult {
  accepted: string[];
  rejected: number;
  total_extra: number;
}

// ── 参考数据：英文短名（core 的 refdata 端点，进程内缓存）──────────────────
interface SecurityNamesPayload {
  names: Record<string, string>;
  missing: string[];
  field: string;
}

/** 名称口径固定为英文短名（SHORT_NAME） */
export async function fetchSecurityNames(tickers: string[]): Promise<SecurityNamesPayload> {
  return requestJson<SecurityNamesPayload>('/api/securities/names', {
    ...marketViewRequest,
    query: { tickers: tickers.join(',') },
  });
}

// 057 DL-29 增强：向 core 注册池内标的 mktdata 订阅（实时价）
export async function subscribeMarketState(
  tickers: string[],
  poolId?: string,
  signal?: AbortSignal,
): Promise<SubscribeResult> {
  return requestJson<SubscribeResult>('/api/market-state/subscribe', {
    ...marketViewRequest,
    method: 'POST',
    body: { tickers, pool_id: poolId },
    signal,
  });
}
