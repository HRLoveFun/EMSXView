/** Report 页面级结果缓存（按查询键保存，切回页签/重复筛选先秒开再后台校验） */

import type { TcaReportSummary } from '../types';

/** 缓存新鲜期：期内命中不触发网络请求；过期后先展示旧结果并后台 revalidate */
export const REPORT_CACHE_FRESH_MS = 60_000;

const REPORT_CACHE_MAX_ENTRIES = 8;

export interface ReportCacheEntry {
  data: TcaReportSummary;
  cachedAt: number;
}

const reportCache = new Map<string, ReportCacheEntry>();

/** 读取并触碰 LRU；未命中返回 null */
export function readReportCache(key: string): ReportCacheEntry | null {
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
  if (reportCache.has(key)) reportCache.delete(key);
  reportCache.set(key, { data, cachedAt: now });
  while (reportCache.size > REPORT_CACHE_MAX_ENTRIES) {
    const oldest = reportCache.keys().next().value;
    if (oldest === undefined) break;
    reportCache.delete(oldest);
  }
}

/** 清空缓存（测试隔离 / 极端情况下手动失效使用） */
export function clearReportCache(): void {
  reportCache.clear();
}
