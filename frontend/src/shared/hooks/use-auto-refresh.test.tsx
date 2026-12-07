/**
 * useAutoRefresh 契约测试。
 *
 * 关注点：到点触发、关闭态不触发、页面隐藏跳过、恢复可见补一次、
 * 回调引用更新不重建定时器。
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAutoRefresh } from './use-auto-refresh';

/** jsdom 的 document.hidden 只读，用可配置 getter 模拟切换 */
function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
}

describe('useAutoRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setDocumentHidden(false);
  });

  afterEach(() => {
    setDocumentHidden(false);
    vi.useRealTimers();
  });

  it('到点执行 onTick 并记录 lastTickAt', () => {
    const onTick = vi.fn();
    const { result } = renderHook(() =>
      useAutoRefresh({ intervalMs: 60000, enabled: true, onTick }),
    );

    expect(result.current.lastTickAt).toBeNull();

    act(() => {
      vi.advanceTimersByTime(60000);
    });

    expect(onTick).toHaveBeenCalledTimes(1);
    expect(result.current.lastTickAt).not.toBeNull();
  });

  it('关闭态不注册定时器', () => {
    const onTick = vi.fn();
    renderHook(() => useAutoRefresh({ intervalMs: 60000, enabled: false, onTick }));

    act(() => {
      vi.advanceTimersByTime(180000);
    });

    expect(onTick).not.toHaveBeenCalled();
  });

  it('间隔非正数视为关闭', () => {
    const onTick = vi.fn();
    renderHook(() => useAutoRefresh({ intervalMs: 0, enabled: true, onTick }));

    act(() => {
      vi.advanceTimersByTime(180000);
    });

    expect(onTick).not.toHaveBeenCalled();
  });

  it('页面隐藏时跳过，恢复可见立即补一次', () => {
    const onTick = vi.fn();
    renderHook(() => useAutoRefresh({ intervalMs: 60000, enabled: true, onTick }));

    setDocumentHidden(true);
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(onTick).not.toHaveBeenCalled();

    setDocumentHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(onTick).toHaveBeenCalledTimes(1);
  });

  it('回调引用更新后使用最新函数且不重复计时', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ onTick }: { onTick: () => void }) =>
        useAutoRefresh({ intervalMs: 60000, enabled: true, onTick }),
      { initialProps: { onTick: first } },
    );

    rerender({ onTick: second });
    act(() => {
      vi.advanceTimersByTime(60000);
    });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
