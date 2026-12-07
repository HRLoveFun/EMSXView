import { useEffect, useRef, useState } from 'react';

export interface UseAutoRefreshOptions {
  /** 检查间隔（毫秒）；<= 0 视为关闭 */
  intervalMs: number;
  /** 是否启用（与 intervalMs 任一为关闭态即不注册定时器） */
  enabled: boolean;
  /** 每次到点的动作；内部存 ref，引用变化不会重启定时器 */
  onTick: () => void;
}

export interface UseAutoRefreshResult {
  /** 最近一次实际执行 onTick 的时间戳；从未执行为 null */
  lastTickAt: number | null;
}

/**
 * 页面可见时的定时器：到点执行 onTick，页面隐藏时跳过，恢复可见时立即补一次。
 *
 * 为什么单独成 hook
 * ----------------
 * `react-hooks/set-state-in-effect` 禁止在 effect 同步体内 setState；把 setInterval
 * 与 setState 收敛到一处，调用方只需传「什么时候该刷新」。与
 * `ExecutionView/module/hooks/use-execution-poller.ts` 的可见性降频思路一致，
 * 但本 hook 不感知业务状态，可跨模块复用。
 */
export function useAutoRefresh({
  intervalMs,
  enabled,
  onTick,
}: UseAutoRefreshOptions): UseAutoRefreshResult {
  const [lastTickAt, setLastTickAt] = useState<number | null>(null);
  const onTickRef = useRef(onTick);

  // 始终指向最新回调：避免调用方每次渲染传入新函数导致定时器反复重建
  useEffect(() => {
    onTickRef.current = onTick;
  });

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return;

    // 定时器回调属于「外部来源回调」，在此 setState 是规则允许的形态
    const tick = () => {
      if (document.hidden) return;
      onTickRef.current();
      setLastTickAt(Date.now());
    };

    const timer = setInterval(tick, intervalMs);
    const handleVisibility = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, intervalMs]);

  return { lastTickAt };
}
