import { useCallback, useState } from 'react';
import type { Route } from '@execution/types';

export interface ModifyRouteFormValues {
  amount: string;
  orderType: string;
  limitPrice: string;
  stopPrice: string;
  tif: string;
  strategy: string;
  notes: string;
}

export interface ModifyRouteFormInitial extends ModifyRouteFormValues {
  broker: string;
}

export interface ModifyRouteDirtyFlags {
  amount: boolean;
  orderType: boolean;
  limitPrice: boolean;
  stopPrice: boolean;
  tif: boolean;
  broker: boolean;
  strategy: boolean;
  notes: boolean;
}

function initialFromRoute(route: Route | null): ModifyRouteFormInitial {
  return {
    amount: route ? route.amount.toString() : '',
    orderType: route?.orderType || '',
    limitPrice: route?.limitPrice != null ? route.limitPrice.toString() : '',
    stopPrice: route?.stopPrice != null ? route.stopPrice.toString() : '',
    tif: route?.tif || 'DAY',
    broker: route?.broker || '',
    strategy: route?.strategyType || '',
    notes: route?.notes || '',
  };
}

/**
 * 表单初值即「当前路由的值」；打开 / 切换路由由调用方以 key 重挂载保证重置，
 * 取代原先在 effect 内同步 setState 回填（React 官方「用 key 重置 state」）。
 */
export function useModifyRouteForm(route: Route | null) {
  const initial = initialFromRoute(route);
  const [values, setValues] = useState<ModifyRouteFormValues>(() => ({
    amount: initial.amount,
    orderType: initial.orderType,
    limitPrice: initial.limitPrice,
    stopPrice: initial.stopPrice,
    tif: initial.tif,
    strategy: initial.strategy,
    notes: initial.notes,
  }));

  const setField = useCallback(
    <K extends keyof ModifyRouteFormValues>(key: K, value: ModifyRouteFormValues[K]) =>
      setValues(prev => ({ ...prev, [key]: value })),
    [],
  );

  // broker 只读（由路由决定，界面不提供编辑）
  const broker = initial.broker;
  const dirty: ModifyRouteDirtyFlags = {
    amount: values.amount !== initial.amount,
    orderType: values.orderType !== initial.orderType,
    limitPrice: values.limitPrice !== initial.limitPrice,
    stopPrice: values.stopPrice !== initial.stopPrice,
    tif: values.tif !== initial.tif,
    broker: broker.toUpperCase() !== initial.broker.toUpperCase(),
    strategy: values.strategy !== initial.strategy,
    notes: values.notes !== initial.notes,
  };

  return { values, initial, broker, setField, dirty };
}
