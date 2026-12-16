import { beforeEach, describe, expect, it } from 'vitest';
import {
  REPORT_CACHE_FRESH_MS,
  clearReportCache,
  isReportCacheFresh,
  readReportCache,
  writeReportCache,
} from './report-cache';
import { TOKEN_KEY } from '@shared/services/token-service';
import type { TcaReportSummary } from '../types';

const payload = (marker: string): TcaReportSummary =>
  ({ marker } as unknown as TcaReportSummary);

describe('report-cache', () => {
  beforeEach(() => {
    localStorage.clear();
    clearReportCache();
  });

  it('命中返回缓存数据，新鲜期内视为 fresh', () => {
    writeReportCache('k1', payload('a'), 1000);
    const entry = readReportCache('k1');
    expect(entry?.data).toEqual({ marker: 'a' });
    expect(isReportCacheFresh(entry!, 1000 + REPORT_CACHE_FRESH_MS - 1)).toBe(true);
    expect(isReportCacheFresh(entry!, 1000 + REPORT_CACHE_FRESH_MS)).toBe(false);
  });

  it('超过上限按最旧写入淘汰，读取会刷新 LRU 顺序', () => {
    for (let i = 0; i < 8; i += 1) writeReportCache(`k${i}`, payload(String(i)), i);
    // 触碰 k0，使 k1 成为最旧
    expect(readReportCache('k0')?.data).toEqual({ marker: '0' });
    writeReportCache('k8', payload('8'), 100);
    expect(readReportCache('k1')).toBeNull();
    expect(readReportCache('k0')?.data).toEqual({ marker: '0' });
    expect(readReportCache('k8')?.data).toEqual({ marker: '8' });
  });

  it('登录 token 变化后不再复用旧身份缓存', () => {
    localStorage.setItem(TOKEN_KEY, 'token-a');
    writeReportCache('k1', payload('a'), 1000);
    expect(readReportCache('k1')?.data).toEqual({ marker: 'a' });

    localStorage.setItem(TOKEN_KEY, 'token-b');
    expect(readReportCache('k1')).toBeNull();
  });
});
