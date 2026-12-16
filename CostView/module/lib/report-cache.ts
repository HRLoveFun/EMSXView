/** Report 页面级结果缓存（按查询键保存，切回页签/重复筛选先秒开再后台校验） */

import { TOKEN_CHANGED_EVENT, getToken } from '@shared/services/token-service';
import type { TcaReportSummary } from '../types';

/** 缓存新鲜期：期内命中不触发网络请求；过期后先展示旧结果并后台 revalidate */
export const REPORT_CACHE_FRESH_MS = 60_000;

const REPORT_CACHE_MAX_ENTRIES = 8;

export interface ReportCacheEntry {
  data: TcaReportSummary;
  cachedAt: number;
}

const reportCache = new Map<string, ReportCacheEntry>();
let activeIdentity: string | null = null;

function currentIdentity(): string {
  try {
    return getToken() ?? '';
  } catch {
    return '';
  }
}

/** 登录身份变化即清空内存缓存，避免跨账号/权限复用旧报告 */
function syncIdentity(): void {
  const identity = currentIdentity();
  if (activeIdentity !== identity) {
    reportCache.clear();
    activeIdentity = identity;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(TOKEN_CHANGED_EVENT, () => clearReportCache());
}

/** 读取并触碰 LRU；未命中 / 身份变化返回 null */
export function readReportCache(key: string): ReportCacheEntry | null {
  syncIdentity();
  const entry = reportCache.get(key);
  if (!entry) return null;
  reportCache.delete(key);
  reportCache.set(key, entry);
  return entry;
}

export function isReportCacheFresh(entry: ReportCacheEntry, now = Date.now()): boolean {
  return now - entry.cachedAt < REPORT_CACHE_FRESH_MS;
}

/** 写入缓存并按写入顺序淘汰最旧查询键，避免长期切换筛选累积大 payload */
export function writeReportCache(
  key: string,
  data: TcaReportSummary,
  now = Date.now(),
): void {
  syncIdentity();
  if (reportCache.has(key)) reportCache.delete(key);
  reportCache.set(key, { data, cachedAt: now });
  while (reportCache.size > REPORT_CACHE_MAX_ENTRIES) {
    const oldest = reportCache.keys().next().value;
    if (oldest === undefined) break;
    reportCache.delete(oldest);
  }
}

/** 清空缓存（测试隔离 / 登出 / 身份切换 / 极端情况下手动失效使用） */
export function clearReportCache(): void {
  reportCache.clear();
  activeIdentity = currentIdentity();
}
