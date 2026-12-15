import { fetchWithTimeout } from '@shared/services/http-client';
import type { MarketStateSnapshot } from '../types';
import type { PoolBoardPayload } from '../types';
import type { MonitorBoardPayload, MonitorPoolSummary, TickerDetailPayload } from '../types';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
const TOKEN_KEY = 'emsx_token';

function getAuthHeaders(): HeadersInit {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    (headers as Record<string, string>).Authorization = `Bearer ${token}`;
  }
  return headers;
}

// 网关类状态：Vite dev 代理（或生产 Nginx）在上游不可达时返回这些码
const GATEWAY_STATUS = new Set([500, 502, 503, 504]);
// 代理转发失败的典型文本（Vite/http-proxy 的错误的响应体）
const PROXY_FAILURE_HINT = /ECONNREFUSED|ECONNRESET|proxy error|socket hang up/i;

/**
 * 把响应体转成可读错误。
 *
 * 不能把「500 + 非 JSON」一律当服务端异常：MarketView 微服务（:8001）未启动时，
 * 代理返回 500 且 body 为空/含 ECONNREFUSED，旧实现会渲染成
 * `Request failed: 500`（用户无法判断该做什么）。这里对这类情形给出启动指引，
 * 而真正的 500（如 `Internal Server Error` 文本）仍原样透出。
 */
async function readError(response: Response): Promise<string> {
  const text = await response.text();
  let detail: string | undefined;
  try {
    const body = JSON.parse(text) as { detail?: string; error?: string } | null;
    detail = body?.detail ?? body?.error;
  } catch {
    detail = undefined;
  }
  if (detail) return detail;
  if (GATEWAY_STATUS.has(response.status) && (!text.trim() || PROXY_FAILURE_HINT.test(text))) {
    return 'MarketView service unavailable — start it with "python MarketView/main.py" (or emsxview.bat start)';
  }
  return text || `Request failed: ${response.status}`;
}

/**
 * 超过该数量时改用 `pool_id`：几百个 ticker 拼进 URL 会把 WS 握手请求行推到
 * uvicorn/websockets 的 ~8KB 上限之上，服务端直接 400（表现为实时列一直
 * connecting）。300 个约 6KB，留足余量。
 */
const POOL_ID_TICKER_THRESHOLD = 300;

function marketStateWhitelistParams(
  tickers: string[] | undefined,
  poolId?: string | null,
): URLSearchParams {
  const params = new URLSearchParams();
  const usePoolId = Boolean(poolId) && (tickers?.length ?? 0) > POOL_ID_TICKER_THRESHOLD;
  if (usePoolId) {
    params.set('pool_id', poolId as string);
  } else if (tickers?.length) {
    params.set('tickers', tickers.join(','));
  }
  return params;
}

// 057 DL-15：盘中市场状态快照（实时列数据源；开关关闭时 enabled=false）
export async function fetchMarketStateSnapshot(
  tickers?: string[],
  poolId?: string | null,
  signal?: AbortSignal,
): Promise<MarketStateSnapshot> {
  const query = marketStateWhitelistParams(tickers, poolId).toString();
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/market-state/snapshot${query ? `?${query}` : ''}`,
    { headers: getAuthHeaders(), signal },
  );

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as MarketStateSnapshot;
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
  const base = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
  const origin = base
    ? base.replace(/^http/, 'ws')
    : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
  const params = marketStateWhitelistParams(tickers, poolId);
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_KEY) : null;
  if (token) params.set('token', token);
  const query = params.toString();
  return `${origin}/ws/market-state${query ? `?${query}` : ''}`;
}

// 057 DL-29：固定筛选池池板（量价 / 难度 / 成本同屏，只读）
export async function fetchPoolBoard(
  poolId: string,
  tradeDate?: string,
  limit = 40,
): Promise<PoolBoardPayload> {
  const params = new URLSearchParams({ pool_id: poolId, limit: String(limit) });
  if (tradeDate) {
    params.set('trade_date', tradeDate);
  }
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/marketview/pool-board?${params.toString()}`,
    { headers: getAuthHeaders() },
  );

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as PoolBoardPayload;
}

// ── 057 节点一：监控台（高亮面板 + 监控表 + 行详情）─────────────────────

/** 可用指数池（表源优先；缺表时后端回落 config 验证池）。 */
export async function fetchMonitorPools(): Promise<MonitorPoolSummary[]> {
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/marketview/pools`, {
    headers: getAuthHeaders(),
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  return (await response.json()) as MonitorPoolSummary[];
}

export async function fetchMonitorBoard(
  poolId?: string,
  tradeDate?: string,
): Promise<MonitorBoardPayload> {
  const params = new URLSearchParams();
  if (poolId) params.set('pool_id', poolId);
  if (tradeDate) params.set('trade_date', tradeDate);
  const query = params.toString();
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/marketview/monitor-board${query ? `?${query}` : ''}`,
    { headers: getAuthHeaders() },
  );

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as MonitorBoardPayload;
}

export async function fetchTickerDetail(
  ticker: string,
  tradeDate?: string,
): Promise<TickerDetailPayload> {
  const params = new URLSearchParams({ ticker });
  if (tradeDate) params.set('trade_date', tradeDate);
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/marketview/ticker-detail?${params.toString()}`,
    { headers: getAuthHeaders() },
  );

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as TickerDetailPayload;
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
  const params = new URLSearchParams({ tickers: tickers.join(',') });
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/securities/names?${params.toString()}`, {
    headers: getAuthHeaders(),
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  const body = (await response.json()) as { data: SecurityNamesPayload };
  return body.data;
}

// 057 DL-29 增强：向 core 注册池内标的 mktdata 订阅（实时价）
export async function subscribeMarketState(
  tickers: string[],
  poolId?: string,
  signal?: AbortSignal,
): Promise<SubscribeResult> {
  const response = await fetchWithTimeout(`${API_BASE_URL}/api/market-state/subscribe`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ tickers, pool_id: poolId }),
    signal,
  });

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const json = await response.json();
  return json.data as SubscribeResult;
}