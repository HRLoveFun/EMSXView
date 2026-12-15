/**
 * Shared HTTP client — lightweight fetch wrapper used across modules.
 *
 * Extracted from @execution/services/http-client to break the Shell → Execution coupling.
 * Both the Shared layer and Execution module should import apiFetch from here.
 */

import type { ApiResponse } from '@shared/types';

// ============================================================
// Configuration
// ============================================================

export const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
export const TOKEN_KEY = 'emsx_token';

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

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getAuthHeaders(): HeadersInit {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) (headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
  return headers;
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
