/**
 * Shared HTTP client — lightweight fetch wrapper used across modules.
 *
 * Extracted from @execution/services/http-client to break the Shell → Execution coupling.
 * Both the Shared layer and Execution module should import apiFetch from here.
 */

import type { ApiResponse } from '@shared/types';
import { TOKEN_KEY, getToken } from '@shared/services/token-service';
import { downloadBlob } from '@shared/lib/download';

export { TOKEN_KEY, getToken };

// ============================================================
// Configuration
// ============================================================

export const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export interface FetchWithTimeoutOptions extends RequestInit {
  timeoutMs?: number;
}

/**
 * 带超时的 fetch 包装：优先使用 AbortSignal.timeout（自动约束 body 读取阶段）；
 * 若调用方提供 signal，则手工合并（不依赖 AbortSignal.any，兼容旧环境）。
 */
export function timeoutSignal(timeoutMs: number, callerSignal?: AbortSignal | null): AbortSignal | undefined {
  if (!timeoutMs || timeoutMs <= 0) return callerSignal ?? undefined;
  const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : (() => {
        const c = new AbortController();
        setTimeout(() => c.abort(), timeoutMs);
        return c.signal;
      })();
  if (!callerSignal) return timeout;
  if (callerSignal.aborted) return callerSignal;
  if (timeout.aborted) return timeout;
  const merged = new AbortController();
  const abort = () => merged.abort((callerSignal.aborted ? callerSignal : timeout).reason);
  callerSignal.addEventListener('abort', abort, { once: true });
  timeout.addEventListener('abort', abort, { once: true });
  return merged.signal;
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  options: FetchWithTimeoutOptions = {},
  defaultTimeoutMs = 60_000,
): Promise<Response> {
  const { timeoutMs = defaultTimeoutMs, signal, ...init } = options;
  return fetch(input, { ...init, signal: timeoutSignal(timeoutMs, signal ?? null) });
}

export function getAuthHeaders(): HeadersInit {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) (headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
  return headers;
}

// ============================================================
// Query / API helpers（CostView、MarketView、handoff 共用）
// ============================================================

export type QueryPrimitive = string | number | boolean | null | undefined;
export type QueryValue = QueryPrimitive | ReadonlyArray<string | number | boolean>;
export type QueryParams = Record<string, QueryValue>;

export interface BuildQueryStringOptions {
  /** 数组编码：comma（a,b）或 repeat（key=a&key=b），默认 comma */
  arrayFormat?: 'comma' | 'repeat';
  /** 是否跳过空字符串/null/undefined，默认 true */
  skipEmpty?: boolean;
}

/** 把对象序列化为查询串（不含前导 `?`）。 */
export function buildQueryString(
  params: QueryParams,
  options: BuildQueryStringOptions = {},
): string {
  const { arrayFormat = 'comma', skipEmpty = true } = options;
  const search = new URLSearchParams();
  for (const [key, raw] of Object.entries(params)) {
    if (raw === undefined || raw === null) continue;
    if (Array.isArray(raw)) {
      const values = raw.filter((value) => value !== undefined && value !== null && value !== '');
      if (!values.length) continue;
      if (arrayFormat === 'repeat') {
        for (const value of values) search.append(key, String(value));
      } else {
        search.set(key, values.map(String).join(','));
      }
      continue;
    }
    if (skipEmpty && raw === '') continue;
    search.set(key, String(raw));
  }
  return search.toString();
}

/** 与路径拼接完整 API URL（带 VITE_API_URL 前缀）。 */
export function buildApiUrl(path: string, params?: QueryParams, options?: BuildQueryStringOptions): string {
  const qs = params ? buildQueryString(params, options) : '';
  return `${API_BASE_URL}${path}${qs ? `?${qs}` : ''}`;
}

export interface ReadApiErrorOptions {
  /** 网关/代理层失败时的可操作提示（仅当响应为非业务 JSON 或代理失败文本时使用） */
  gatewayHint?: string;
  /** 视为网关失败的状态码，默认 500/502/503/504 */
  gatewayStatuses?: readonly number[];
}

const PROXY_FAILURE_HINT = /ECONNREFUSED|ECONNRESET|proxy error|socket hang up/i;
const DEFAULT_GATEWAY_STATUSES: readonly number[] = [500, 502, 503, 504];

/** 把错误载荷渲染为可读文案：支持字符串与结构化 `{code, message}`。 */
function formatErrorPayload(payload: unknown): string | null {
  if (typeof payload === 'string') return payload.trim() ? payload : null;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const { code, message } = payload as { code?: unknown; message?: unknown };
    if (typeof message === 'string' && message.trim()) {
      return typeof code === 'string' && code ? `[${code}] ${message}` : message;
    }
  }
  return null;
}

/**
 * 把非 2xx 响应转为可读错误文案。
 *
 * 兼容三种后端错误形态：
 * - 合并模式 ApiResponse：`{ error: string | { code, message } }`
 * - CostView standalone FastAPI：`{ detail: string | { code, message } }`
 * - handoff：`{ detail?, error?, message? }`
 *
 * 其它 JSON 错误体（如 422 校验数组）回退 `Request failed: <status>`；
 * 非 JSON 文本原样透出；提供 `gatewayHint` 时网关状态 + 空/代理失败文本返回提示。
 */
export async function readApiError(
  response: Response,
  options: ReadApiErrorOptions = {},
): Promise<string> {
  const text = await response.text().catch(() => '');
  let parsed: unknown;
  let isJson = false;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
      isJson = true;
    } catch {
      isJson = false;
    }
  }
  if (isJson && parsed && typeof parsed === 'object') {
    const body = parsed as Record<string, unknown>;
    const message =
      formatErrorPayload(body.error)
      ?? formatErrorPayload(body.detail)
      ?? formatErrorPayload(body.message);
    if (message) return message;
  }
  const gatewayStatuses = options.gatewayStatuses ?? DEFAULT_GATEWAY_STATUSES;
  if (
    options.gatewayHint
    && gatewayStatuses.includes(response.status)
    && (!text.trim() || PROXY_FAILURE_HINT.test(text))
  ) {
    return options.gatewayHint;
  }
  if (isJson) return `Request failed: ${response.status}`;
  return text.trim() ? text : `Request failed: ${response.status}`;
}

export interface ApiRequestOptions {
  method?: string;
  query?: QueryParams;
  body?: unknown;
  headers?: HeadersInit;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 是否携带 Authorization（默认 true） */
  auth?: boolean;
  /** requestJson 解包方式：data（默认，读取 json.data）或 raw（整个响应 JSON） */
  unwrap?: 'data' | 'raw';
  /** 网关/代理失败提示，见 readApiError */
  gatewayHint?: string;
}

/** 发送 API 请求并返回原始 Response；非 2xx 抛出 readApiError 文案。 */
export async function fetchApi(path: string, options: ApiRequestOptions = {}): Promise<Response> {
  const {
    method = 'GET',
    query,
    body,
    headers,
    timeoutMs = 60_000,
    signal,
    auth = true,
    gatewayHint,
  } = options;
  const baseHeaders: Record<string, string> = auth
    ? { ...(getAuthHeaders() as Record<string, string>) }
    : { 'Content-Type': 'application/json' };
  const mergedHeaders: Record<string, string> = {
    ...baseHeaders,
    ...((headers as Record<string, string> | undefined) ?? {}),
  };
  const response = await fetchWithTimeout(buildApiUrl(path, query), {
    method,
    headers: mergedHeaders,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    signal,
    timeoutMs,
  });
  if (!response.ok) {
    throw new Error(await readApiError(response, { gatewayHint }));
  }
  return response;
}

/** 发送 API 请求并解析 JSON；默认解包 `{ data }`（unwrap: 'data'）。 */
export async function requestJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const response = await fetchApi(path, options);
  const json = (await response.json()) as unknown;
  if (options.unwrap === 'raw') return json as T;
  return (json as { data?: T }).data as T;
}

/** 附件下载公共实现：错误渲染 + Content-Disposition 文件名 + 触发浏览器保存。 */
export async function downloadResponse(response: Response, fallbackName: string): Promise<string> {
  if (!response.ok) {
    throw new Error(await readApiError(response));
  }
  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const fileName = match?.[1] ?? fallbackName;
  downloadBlob(blob, fileName);
  return fileName;
}

/** 判断错误文本是否属于认证失败（覆盖后端各 401 文案）。 */
export function isAuthErrorMessage(message?: string): boolean {
  const text = (message || '').toLowerCase();
  return (
    text.includes('401')
    || text.includes('unauthorized')
    || text.includes('not authenticated')
    || text.includes('authentication required')
    || text.includes('invalid token')
    || text.includes('invalid or expired token')
    || text.includes('requires authentication')
  );
}

/** Normalize structured error values to human-readable strings. */
export function toErrorString(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (Array.isArray(err)) {
    return err.map(e => {
      if (typeof e === 'object' && e !== null) {
        return (e as { msg?: string }).msg ?? JSON.stringify(e);
      }
      return String(e);
    }).join('; ');
  }
  if (typeof err === 'object' && err !== null) {
    const obj = err as Record<string, unknown>;
    return String(obj.msg ?? obj.message ?? obj.error ?? JSON.stringify(err));
  }
  return String(err);
}

/** Lightweight fetch wrapper returning ApiResponse<T>. */
export async function apiFetch<T>(
  path: string,
  options: FetchWithTimeoutOptions = {}
): Promise<ApiResponse<T>> {
  const url = `${API_BASE_URL}${path}`;
  const { timeoutMs = 60_000, signal: callerSignal, ...init } = options;
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs)
    : null;
  try {
    const response = await fetch(url, {
      ...init,
      headers: { ...getAuthHeaders(), ...(init.headers ?? {}) },
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') ?? '';
    const hasJsonBody = contentType.includes('application/json');
    const text = await response.text();

    if (!response.ok) {
      if (text && hasJsonBody) {
        try {
          const err = JSON.parse(text);
          const errorMsg = toErrorString(err.error ?? err.detail ?? response.statusText);
          if (response.status === 502 || response.status === 503 || response.status === 504) {
            if (errorMsg.includes('Bloomberg')) {
              return { success: false, error: errorMsg };
            }
            return { success: false, error: `Backend unavailable: ${errorMsg}` };
          }
          return { success: false, error: errorMsg };
        } catch { /* fall through */ }
      }
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        return { success: false, error: 'Backend unavailable — please start the backend service' };
      }
      if (response.status === 500 && (!text || !hasJsonBody)) {
        return { success: false, error: 'Cannot connect to backend (ECONNREFUSED)' };
      }
      return { success: false, error: text || response.statusText };
    }

    if (!text) {
      return { success: true } as ApiResponse<T>;
    }

    const data = JSON.parse(text);
    return data as ApiResponse<T>;
  } catch (err) {
    if (timedOut) {
      return { success: false, error: `Request timed out after ${timeoutMs}ms` };
    }
    return { success: false, error: err instanceof Error ? err.message : 'Network error' };
  } finally {
    if (timer) clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}
