import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { ORDER_TYPE_OPTIONS, STATUS_OPTIONS, type OrderGroupByValue } from '@execution/lib';
import type { Order, OrderSide, OrderStatus } from '@execution/types';

export type SortField = keyof Order | null;
export type SortDirection = 'asc' | 'desc';

export interface SortConfig {
  field: SortField;
  direction: SortDirection;
}

export const TOTAL_COLS = 28; // 27 data columns + 1 actions column

export const STATUS_VALUES = STATUS_OPTIONS.map((option) => option.value);
export const STATUS_DISPLAY = Object.fromEntries(STATUS_OPTIONS.map((option) => [option.value, option.label]));
export const ORDER_TYPE_VALUES = ORDER_TYPE_OPTIONS.map((option) => option.value);
export const ORDER_TYPE_DISPLAY = Object.fromEntries(ORDER_TYPE_OPTIONS.map((option) => [option.value, option.label]));
export const FILTER_TRIGGER_IDLE = 'text-muted-foreground/30 hover:text-muted-foreground';

export function sortOrders(orders: Order[], sortConfig: SortConfig): Order[] {
  if (!sortConfig.field) return orders;
  return [...orders].sort((a, b) => {
    const aValue = a[sortConfig.field!];
    const bValue = b[sortConfig.field!];
    const aNull = aValue === undefined || aValue === null;
    const bNull = bValue === undefined || bValue === null;
    if (aNull && bNull) return 0;
    if (aNull) return 1;
    if (bNull) return -1;
    if (typeof aValue === 'string' && typeof bValue === 'string') {
      return sortConfig.direction === 'asc' ? aValue.localeCompare(bValue) : bValue.localeCompare(aValue);
    }
    if (typeof aValue === 'number' && typeof bValue === 'number') {
      return sortConfig.direction === 'asc' ? aValue - bValue : bValue - aValue;
    }
    return 0;
  });
}

export function groupOrders(sortedOrders: Order[], groupBy: OrderGroupByValue): Array<{ key: string; orders: Order[] }> {
  if (groupBy === 'none') return [{ key: '_all', orders: sortedOrders }];
  const groups: Record<string, Order[]> = {};
  for (const order of sortedOrders) {
    const raw = order[groupBy as keyof Order];
    const key = raw != null && raw !== '' ? String(raw) : '(empty)';
    if (!groups[key]) groups[key] = [];
    groups[key].push(order);
  }
  return Object.entries(groups)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, orders]) => ({ key, orders }));
}

export function getSortIcon(sortConfig: SortConfig, field: keyof Order) {
  if (sortConfig.field !== field) {
    return <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground/50" />;
  }
  return sortConfig.direction === 'asc'
    ? <ArrowUp className="h-3.5 w-3.5 text-primary" />
    : <ArrowDown className="h-3.5 w-3.5 text-primary" />;
}

export const getSideClass = (side: OrderSide) => side === 'BUY' ? 'side-buy' : 'side-sell';

export function formatOrderDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getPercentFilled(order: Order): string {
  if (order.quantity <= 0) return '';
  return order.percentFilled.toFixed(0) + '%';
}

/** Check if order can be modified (per EMSX API spec) */
export function canModifyOrder(order: Order): boolean {
  const eligibleStatuses: OrderStatus[] = ['NEW', 'ASSIGN', 'WORKING'];
  if (!eligibleStatuses.includes(order.status)) return false;
  if (order.status === 'WORKING' && order.remainingQuantity <= 0) return false;
  return true;
}

/** Check if order can be routed (per EMSX API spec) */
export function canRouteOrder(order: Order, currentTrader?: string): boolean {
  const eligibleStatuses: OrderStatus[] = ['NEW', 'ASSIGN', 'WORKING', 'PARTIAL', 'SENT', 'QUEUED'];
  if (!eligibleStatuses.includes(order.status)) return false;
  if (order.remainingQuantity <= 0) return false;
  if (currentTrader && order.trader && currentTrader.toUpperCase() !== order.trader.toUpperCase()) return false;
  return true;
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
