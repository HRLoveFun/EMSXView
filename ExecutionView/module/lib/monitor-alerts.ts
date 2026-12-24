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

/** 核心行情字段缺失：订单整体无法可靠评估，需要 Data Incomplete 告警 */
const CORE_MISSING_FIELDS: ReadonlySet<string> = new Set(['$Value', '%Change', 'FX Rate']);

export interface MonitorAlertPartitions {
  visibleOrders: Order[];
  criticalOrders: Order[];
  lazyOrders: Order[];
  conditionOrders: Order[];
  /** 核心行情缺失、无法完整评估的活跃订单（独立于告警计数） */
  incompleteOrders: MonitorIncompleteOrder[];
  /** 仅缺单个条件辅助输入（如 ADV 5D）的订单：不作为告警，只给出低优先级提示 */
  auxiliaryMissingOrders: MonitorIncompleteOrder[];
  missingFieldsByOrderId: Map<string, string[]>;
  incompleteFieldCounts: Array<{ field: string; count: number }>;
  auxiliaryFieldCounts: Array<{ field: string; count: number }>;
  idleShareByOrderId: Map<string, number>;
  lazyCtx: LazyContext;
  /** 唯一订单告警数：Critical ∪ 启用时的 Lazy ∪ 条件命中（不含数据质量提示） */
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
  const auxiliaryMissingOrders: MonitorIncompleteOrder[] = [];
  const missingFieldsByOrderId = new Map<string, string[]>();
  const coreFieldCounts = new Map<string, number>();
  const auxiliaryFieldCounts = new Map<string, number>();
  for (const order of visibleOrders) {
    const missingFields = getMissingMonitorFields(order, conditions);
    if (missingFields.length === 0) continue;
    missingFieldsByOrderId.set(order.id, missingFields);
    const coreFields = missingFields.filter((field) => CORE_MISSING_FIELDS.has(field));
    if (coreFields.length > 0) {
      incompleteOrders.push({ order, missingFields: coreFields });
      for (const field of coreFields) {
        coreFieldCounts.set(field, (coreFieldCounts.get(field) ?? 0) + 1);
      }
    } else {
      auxiliaryMissingOrders.push({ order, missingFields });
      for (const field of missingFields) {
        auxiliaryFieldCounts.set(field, (auxiliaryFieldCounts.get(field) ?? 0) + 1);
      }
    }
  }
  const toCounts = (counts: Map<string, number>) => Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([field, count]) => ({ field, count }));

  const alertIds = new Set<string>();
  for (const o of criticalOrders) alertIds.add(o.id);
  if (conditions.lazy?.enabled) {
    for (const o of lazyOrders) alertIds.add(o.id);
  }
  for (const o of conditionOrders) alertIds.add(o.id);
  // 数据质量提示（Data Incomplete / 条件输入缺口）不计入订单告警计数

  return {
    visibleOrders,
    criticalOrders,
    lazyOrders,
    conditionOrders,
    incompleteOrders,
    auxiliaryMissingOrders,
    missingFieldsByOrderId,
    incompleteFieldCounts: toCounts(coreFieldCounts),
    auxiliaryFieldCounts: toCounts(auxiliaryFieldCounts),
    idleShareByOrderId,
    lazyCtx,
    alertCount: alertIds.size,
  };
}
