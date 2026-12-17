import { useCallback, useEffect, useState, type SetStateAction } from 'react';
import { readStoredJson, writeStoredJson } from '@shared/lib/storage';

export interface UsePersistedStateOptions<T> {
  /** 可选校验：反序列化结果不满足时回退初始值 */
  validate?: (value: unknown) => value is T;
}

/**
 * JSON 持久化的组件状态：首次渲染从 localStorage 懒初始化，变更时写回。
 * localStorage 不可用时退化为普通内存 state。
 */
export function usePersistedState<T>(
  key: string,
  initialValue: T | (() => T),
  options: UsePersistedStateOptions<T> = {},
): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() => {
    const fallback = typeof initialValue === 'function'
      ? (initialValue as () => T)()
      : initialValue;
    return readStoredJson<T>(key, fallback, options.validate);
  });

  useEffect(() => {
    writeStoredJson(key, value);
  }, [key, value]);

  const setPersistedValue = useCallback((next: SetStateAction<T>) => {
    setValue(next);
  }, []);

  return [value, setPersistedValue];
}
