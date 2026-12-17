import type { Order, Route } from '@execution/types';
import {
  CRITICAL_ORDER_STATUSES,
  computeIdleShareByOrder,
  isLazyOrder,
  type LazyContext,
} from './health-palette';
import { isMonitorVisibleOrder, matchesAnyCondition, type MonitorConditions } from './monitor-conditions';

export interface MonitorAlertPartitions {
  visibleOrders: Order[];
  criticalOrders: Order[];
  lazyOrders: Order[];
  conditionOrders: Order[];
  idleShareByOrderId: Map<string, number>;
  lazyCtx: LazyContext;
  /** 唯一告警订单数：Critical ∪ 启用时的 Lazy ∪ 条件命中 */
  alertCount: number;
}

/**
 * Monitor 页面统一取数口径：隐藏 COMPLETED/SUSPENDED，并产出
 * Critical / Lazy / 条件命中三类分组及去重后的告警计数。
 * 卡片头、Tab 红点、工具栏计数共用此口径，避免三处对不上。
 */
export function partitionMonitorOrders(
  orders: Order[],
  routes: Route[],
  conditions: MonitorConditions,
): MonitorAlertPartitions {
  const visibleOrders = orders.filter(isMonitorVisibleOrder);
  const idleShareByOrderId = computeIdleShareByOrder(visibleOrders, routes);
  const lazyCtx: LazyContext = { idleShareByOrderId };
  const criticalOrders = visibleOrders.filter((o) => CRITICAL_ORDER_STATUSES.has(o.status));
  const lazyOrders = visibleOrders.filter((o) => isLazyOrder(o, lazyCtx));
  const conditionOrders = visibleOrders.filter((o) => matchesAnyCondition(o, conditions));

  const alertIds = new Set<string>();
  for (const o of criticalOrders) alertIds.add(o.id);
  if (conditions.lazy?.enabled) {
    for (const o of lazyOrders) alertIds.add(o.id);
  }
  for (const o of conditionOrders) alertIds.add(o.id);

  return {
    visibleOrders,
    criticalOrders,
    lazyOrders,
    conditionOrders,
    idleShareByOrderId,
    lazyCtx,
    alertCount: alertIds.size,
  };
}
