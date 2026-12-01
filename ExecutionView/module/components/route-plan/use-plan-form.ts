import { useCallback, useState } from 'react';
import type { RoutePlan, RoutePlanAllocation } from '@execution/types';
import type { PlanFormState } from './types';

function initialFromPlan(editPlan: RoutePlan | null): PlanFormState {
  return {
    name: editPlan?.name ?? '',
    matchMarket: editPlan?.matchMarket || '',
    matchSymbol: editPlan?.matchSymbol || '',
    matchSide: editPlan?.matchSide ?? 'BOTH',
    matchPortfolio: editPlan?.matchPortfolio || '',
    matchTrader: editPlan?.matchTrader || '',
    matchCurrency: editPlan?.matchCurrency || '',
    activationMode: editPlan?.activationMode ?? 'MANUAL',
    splitType: editPlan?.splitType ?? 'BROKER_SPLIT',
    scheduleType: editPlan?.scheduleType || 'TWAP',
    numSlices: editPlan?.numSlices || 10,
    defaultEndTimeLocal: editPlan?.defaultEndTimeLocal || '16:00',
    allocations: editPlan?.allocations || [],
  };
}

/**
 * 表单初值即「编辑目标的值」（新建时取默认值）。打开 / 切换编辑目标由调用方以 key
 * 重挂载实现，取代原先在 effect 内同步 setState 回填（React 官方「用 key 重置 state」）。
 */
export function usePlanForm(editPlan: RoutePlan | null) {
  const [form, setForm] = useState<PlanFormState>(() => initialFromPlan(editPlan));

  const setField = useCallback(
    <K extends keyof PlanFormState>(key: K, value: PlanFormState[K]) =>
      setForm(prev => ({ ...prev, [key]: value })),
    [],
  );

  const addAllocation = useCallback(() => {
    setForm(prev => ({
      ...prev,
      allocations: [...prev.allocations, {
        broker: '',
        allocationType: 'PERCENTAGE',
        allocationValue: 0,
        sortOrder: prev.allocations.length,
      } as RoutePlanAllocation],
    }));
  }, []);

  const removeAllocation = useCallback((idx: number) => {
    setForm(prev => ({ ...prev, allocations: prev.allocations.filter((_, i) => i !== idx) }));
  }, []);

  const updateAllocation = useCallback((idx: number, field: Partial<RoutePlanAllocation>) => {
    setForm(prev => ({
      ...prev,
      allocations: prev.allocations.map((a, i) => i === idx ? { ...a, ...field } : a),
    }));
  }, []);

  // 只读字段（界面不提供编辑）
  const description = editPlan?.description || '';
  const matchExchange = editPlan?.matchExchange || '';

  return { form, setField, addAllocation, removeAllocation, updateAllocation, description, matchExchange };
}
