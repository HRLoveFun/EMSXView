import type { Order } from '@execution/types';

export function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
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
