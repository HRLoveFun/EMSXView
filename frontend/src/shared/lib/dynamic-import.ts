/**
 * 动态 import 的容错加载器。
 *
 * 背景：dev server 重启、HMR 失效或重新构建的瞬间，已打开的页面会去请求
 * 旧的模块 URL，浏览器抛出 `Failed to fetch dynamically imported module`。
 * `React.lazy` 会把这次失败**永久缓存**，模块页签从此打不开，只能整页刷新。
 *
 * 策略：
 * 1. 短暂退避重试（dev server 通常数秒内恢复）；
 * 2. 重试耗尽且属于 chunk 加载类错误时，做一次受控整页刷新
 *    （sessionStorage 防环，30 秒内最多刷一次）。
 */

/** 重试前的等待时间；长度即重试次数。 */
const RETRY_DELAYS_MS = [300, 800, 1500] as const;

const RELOAD_GUARD_KEY = 'emsx:chunk-load-reload-at';
const RELOAD_GUARD_MS = 30_000;

const CHUNK_LOAD_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Outdated Optimize Dep|Loading chunk [\w.-]+ failed/i;

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return CHUNK_LOAD_ERROR_PATTERN.test(message);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 重试后仍失败时刷新一次页面。
 *
 * 为什么必须整页刷新：失败已被 `React.lazy` 缓存，点 Retry 只会拿到同一个
 * rejected promise，无法重新触发 import。
 */
function reloadOnceForChunkError(error: unknown): void {
  if (typeof window === 'undefined' || !isChunkLoadError(error)) return;
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY) ?? '0');
    if (Number.isFinite(last) && Date.now() - last < RELOAD_GUARD_MS) return;
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    // sessionStorage 不可用（隐私模式）时仍然刷新，只是没有防环
  }
  window.location.reload();
}

/**
 * 带重试的动态 import。
 *
 * @param loader  模块加载函数（如 `() => import('@marketview/MarketViewModule')`）
 * @param delays  每次重试前的等待毫秒；测试可传 `[]` 关闭重试
 */
export async function importWithRetry<T>(
  loader: () => Promise<T>,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await loader();
    } catch (error) {
      lastError = error;
      if (attempt < delays.length) {
        await delay(delays[attempt]);
      }
    }
  }

  reloadOnceForChunkError(lastError);
  throw lastError;
}
