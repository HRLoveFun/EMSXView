/** 订单展示派生字段（Monitor / OrderTable 共用，避免两份实现漂移）。 */

import { formatShortDateTime } from '@shared/lib/date-utils';
import type { Order } from '@execution/types';

export function formatOrderDate(dateStr: string): string {
  return formatShortDateTime(dateStr);
}

export function getPmNote(order: Order): string {
  const parts: string[] = [];
  if (order.notes) parts.push(order.notes);
  if (parts.length > 0) return parts.join('');
  return order.execInstruction || order.customNote1 || order.customNote2
    || order.customNote3 || order.customNote4 || order.customNote5 || '';
}

export function getStrategyDetail(order: Order): string {
  if (!order.strategyType) return '';
  const parts: string[] = [];
  if (order.strategyPartRate != null) parts.push(`Rate: ${order.strategyPartRate.toFixed(0)}%`);
  if (order.strategyStyle) parts.push(`Style: ${order.strategyStyle}`);
  if (order.strategyStartTime) parts.push(`Start: ${order.strategyStartTime}`);
  if (order.strategyEndTime) parts.push(`End: ${order.strategyEndTime}`);
  return parts.join(' | ');
}
