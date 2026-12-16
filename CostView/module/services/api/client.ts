import type { ThresholdRule } from '../../types';
import { downloadBlob } from '../../lib/export';

export interface ExportHtmlThresholdPayload {
  mode: ThresholdRule['mode'];
  warning: number;
  critical: number;
  enabled: boolean;
}

export const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
import { fetchWithTimeout } from '@shared/services/http-client';
export { fetchWithTimeout } from '@shared/services/http-client';

const TOKEN_KEY = 'emsx_token';

// 010-extract-pipeline: 数据更新维护已迁独立项目 EMSXDataPipeline Runner。
// 跑数触发是**运维显式动作**（POST /api/tca/runner/run，或独立仓库的 Runner），
// 前端不自动触发：自动跑数会消耗 Bloomberg 配额，且与「数据更新由独立仓库
// 独占写入」的架构决定冲突。数据未生成时后端返回结构化 503 data_not_ready，
// 前端按可操作文案展示（见 readError）。

export function getAuthHeaders(): HeadersInit {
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

export async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({}));
  // error 优先于 detail：合并模式下自定义异常处理器把 detail 写入 ApiResponse.error，
  // `detail` 恒为 undefined —— 此前先读 detail 导致结构化降级文案全部丢失，
  // 只剩兜底的 "Internal server error"。
  return formatErrorPayload(body?.error)
    ?? formatErrorPayload(body?.detail)
    ?? `Request failed: ${response.status}`;
}

export interface MonitoringQuery {
  /** 期间预设：各端点自行校验白名单（Brief 额外支持 today/prev） */
  last?: string;
  startDate?: string;
  endDate?: string;
}

/** 组装监控端点查询串（时间范围互斥：显式区间优先忽略 last 由调用方保证） */
export function buildMonitoringUrl(path: string, query: MonitoringQuery, extra?: Record<string, string>): string {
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
export async function fetchMonitoringJson<T>(url: string): Promise<T> {
  const response = await fetchWithTimeout(url, { headers: getAuthHeaders(), timeoutMs: 600_000 });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  const json = await response.json();
  return json.data as T;
}

/** 将单值/数组筛选参数序列化为逗号分隔串 */
export function joinFilter(value: string | string[] | undefined): string | undefined {
  if (!value) return undefined;
  if (Array.isArray(value)) return value.filter(Boolean).join(',') || undefined;
  return value;
}

/** 附件下载公共实现：错误渲染 + Content-Disposition 文件名 + 触发浏览器保存。 */
export async function downloadResponse(response: Response, fallbackName: string): Promise<string> {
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

interface SharedFilterQuery {
  trader?: string[];
  ticker?: string[];
  exchange?: string[];
  side?: string[];
  strategyType?: string[];
  algo?: string[];
  broker?: string[];
}

export function sharedFilterParams(query: SharedFilterQuery): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries({
    trader: joinFilter(query.trader),
    ticker: joinFilter(query.ticker),
    exchange: joinFilter(query.exchange),
    side: joinFilter(query.side),
    strategy_type: joinFilter(query.strategyType),
    algo: joinFilter(query.algo),
    broker: joinFilter(query.broker),
  })) {
    if (value) out[key] = value;
  }
  return out;
}
