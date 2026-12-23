import type { Order, Route } from '@execution/types';
import {
  CRITICAL_ORDER_STATUSES,
  computeIdleShareByOrder,
  isLazyOrder,
  type LazyContext,
} from './health-palette';
import {
  getMissingMonitorFields,
  isMonitorVisibleOrder,
  matchesAnyCondition,
  type MonitorConditions,
} from './monitor-conditions';

export { getMissingMonitorFields };

export interface MonitorIncompleteOrder {
  order: Order;
  missingFields: string[];
}

export interface MonitorAlertPartitions {
  visibleOrders: Order[];
  criticalOrders: Order[];
  lazyOrders: Order[];
  conditionOrders: Order[];
  /** 关键行情/条件输入缺失、无法完整评估的活跃订单 */
  incompleteOrders: MonitorIncompleteOrder[];
  missingFieldsByOrderId: Map<string, string[]>;
  incompleteFieldCounts: Array<{ field: string; count: number }>;
  idleShareByOrderId: Map<string, number>;
  lazyCtx: LazyContext;
  /** 唯一告警/问题订单数：Critical ∪ 启用时的 Lazy ∪ 条件命中 ∪ 数据不完整 */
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

  const incompleteOrders: MonitorIncompleteOrder[] = [];
  const missingFieldsByOrderId = new Map<string, string[]>();
  const fieldCounts = new Map<string, number>();
  for (const order of visibleOrders) {
    const missingFields = getMissingMonitorFields(order, conditions);
    if (missingFields.length === 0) continue;
    incompleteOrders.push({ order, missingFields });
    missingFieldsByOrderId.set(order.id, missingFields);
    for (const field of missingFields) {
      fieldCounts.set(field, (fieldCounts.get(field) ?? 0) + 1);
    }
  }
  const incompleteFieldCounts = Array.from(fieldCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([field, count]) => ({ field, count }));

  const alertIds = new Set<string>();
  for (const o of criticalOrders) alertIds.add(o.id);
  if (conditions.lazy?.enabled) {
    for (const o of lazyOrders) alertIds.add(o.id);
  }
  for (const o of conditionOrders) alertIds.add(o.id);
  for (const item of incompleteOrders) alertIds.add(item.order.id);

  return {
    visibleOrders,
    criticalOrders,
    lazyOrders,
    conditionOrders,
    incompleteOrders,
    missingFieldsByOrderId,
    incompleteFieldCounts,
    idleShareByOrderId,
    lazyCtx,
    alertCount: alertIds.size,
  };
}
