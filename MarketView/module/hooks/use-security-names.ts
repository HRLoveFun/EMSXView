/**
 * 证券名称（`SHORT_NAME` 英文短名）——按 ticker 批量取一次、模块内缓存。
 *
 * 名称是静态参考数据，不随行情变化：只在出现新 ticker 时请求增量，
 * 失败静默（列显示 `—`），不阻塞面板渲染。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { normalizeTickerKey } from '../lib/workspace';

import { fetchSecurityNames } from '../services/api';

/**
 * 单次请求的 ticker 数。整池 500+ 个拼进 GET URL 会逼近 8KB 请求行上限
 * （uvicorn/Nginx 默认头缓冲），按 150 个分批约 2.5KB，留足余量。
 */
const NAMES_BATCH_SIZE = 150;

function chunkTickers(tickers: string[]): string[][] {
  const batches: string[][] = [];
  for (let i = 0; i < tickers.length; i += NAMES_BATCH_SIZE) {
    batches.push(tickers.slice(i, i + NAMES_BATCH_SIZE));
  }
  return batches;
}

export function useSecurityNames(tickers: string[]): Map<string, string> {
  const [resolved, setResolved] = useState<Record<string, string>>({});
  const cacheRef = useRef<Record<string, string>>({});

  // ticker 集合做去重+排序后作为 key：池板/盘前单顺序变化不会触发重新请求
  const key = useMemo(() => normalizeTickerKey(tickers), [tickers]);

  useEffect(() => {
    if (!key) return;
    const wanted = key.split(',');
    const missing = wanted.filter((ticker) => !(ticker in cacheRef.current));
    if (!missing.length) return;

    let cancelled = false;
    // 分批并发；单批失败不影响其他批的名称落地
    Promise.allSettled(chunkTickers(missing).map((batch) => fetchSecurityNames(batch)))
      .then((results) => {
        if (cancelled) return;
        const merged = { ...cacheRef.current };
        for (const result of results) {
          if (result.status === 'fulfilled' && result.value?.names) {
            Object.assign(merged, result.value.names);
          }
        }
        cacheRef.current = merged;
        setResolved(merged);
      })
      .catch(() => {
        // 名称是锦上添花：终端不可用时列显示 —，不影响行情与成本列
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return useMemo(() => new Map(Object.entries(resolved)), [resolved]);
}
