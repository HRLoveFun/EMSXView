import { ORDER_TYPE_OPTIONS, STATUS_OPTIONS, type OrderGroupByValue } from '@execution/lib';
import { sortRows, groupRows } from '@shared/lib/table-utils';
import { SortIcon } from '@/components/sort-icon';
import type { Order, OrderStatus } from '@execution/types';
import { formatOrderDate, getPmNote, getStrategyDetail } from '@execution/lib/order-display';

export { getSideClass } from '@shared/lib/format-utils';
export { formatOrderDate, getPmNote, getStrategyDetail };

type SortField = keyof Order | null;
type SortDirection = 'asc' | 'desc';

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
  return sortRows(orders, sortConfig);
}

export function groupOrders(sortedOrders: Order[], groupBy: OrderGroupByValue): Array<{ key: string; orders: Order[] }> {
  return groupRows(sortedOrders, { primary: groupBy, secondary: null })
    .map((group) => ({ key: group.key, orders: group.rows }));
}

export function getSortIcon(sortConfig: SortConfig, field: keyof Order) {
  return (
    <SortIcon
      active={sortConfig.field === field}
      direction={sortConfig.direction}
    />
  );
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


