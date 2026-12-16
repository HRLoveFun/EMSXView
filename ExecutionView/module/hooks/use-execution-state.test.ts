import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useExecutionState } from './use-execution-state';
import { DEFAULT_CONDITIONS } from '@execution/lib/monitor-conditions';

const mockApiFetch = vi.hoisted(() => vi.fn());

vi.mock('@shared/services/http-client', () => ({
  apiFetch: mockApiFetch,
}));

describe('useExecutionState（DL-15 阈值下发）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('无本地自定义时拉取服务端阈值并应用，且不把默认/下发值写入 localStorage', async () => {
    mockApiFetch.mockResolvedValue({
      success: true,
      data: {
        version: 'monitor-thresholds-v2',
        monitor: { pctChangeSellUp: 7, pctChangeBuyDown: 8 },
      },
    });

    const { result } = renderHook(() => useExecutionState({ effectiveOrders: [] }));

    await waitFor(() => {
      expect(result.current.monitorConditions.pctChangeSellUp.threshold).toBe(7);
      expect(result.current.monitorConditions.pctChangeBuyDown.threshold).toBe(8);
    });
    expect(mockApiFetch).toHaveBeenCalledWith('/api/market-state/thresholds');
    expect(localStorage.getItem('emsx-monitor-conditions')).toBeNull();
  });

  it('用户显式修改条件后写入 localStorage，下次挂载以本地为准并跳过服务端拉取', async () => {
    const { result } = renderHook(() => useExecutionState({ effectiveOrders: [] }));
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled());
    mockApiFetch.mockClear();

    act(() => {
      result.current.setMonitorConditions({
        ...result.current.monitorConditions,
        pctChangeSellUp: { enabled: false, threshold: 9 },
      });
    });
    expect(localStorage.getItem('emsx-monitor-conditions')).toContain('"threshold":9');

    const second = renderHook(() => useExecutionState({ effectiveOrders: [] }));
    expect(second.result.current.monitorConditions.pctChangeSellUp).toEqual({ enabled: false, threshold: 9 });
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('已有本地自定义时直接使用本地值且不请求服务端', async () => {
    localStorage.setItem('emsx-monitor-conditions', JSON.stringify({
      ...DEFAULT_CONDITIONS,
      pctChangeSellUp: { enabled: true, threshold: 2 },
    }));

    const { result } = renderHook(() => useExecutionState({ effectiveOrders: [] }));

    expect(result.current.monitorConditions.pctChangeSellUp).toEqual({ enabled: true, threshold: 2 });
    await Promise.resolve();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});
