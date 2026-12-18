/**
 * localStorage 安全读写封装：SSR / 隐私模式 / 配额异常时静默降级。
 */

/** 读取原始字符串；不可用或异常返回 null。 */
export function readStorageItem(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** 写入原始字符串；不可用或异常静默忽略。 */
export function writeStorageItem(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // localStorage 不可用（隐私模式/配额）时静默降级
  }
}

/** 删除 key；不可用或异常静默忽略。 */
export function removeStorageItem(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/** 读取并 JSON.parse；缺失/损坏/校验失败时返回 fallback。 */
export function readStoredJson<T>(
  key: string,
  fallback: T,
  validate?: (value: unknown) => value is T,
): T {
  const raw = readStorageItem(key);
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (validate && !validate(parsed)) return fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

/** JSON.stringify 后写入；不可用或异常静默忽略。 */
export function writeStoredJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}
