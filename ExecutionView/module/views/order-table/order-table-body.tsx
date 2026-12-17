import { Fragment } from 'react';
import { AlertCircle, ChevronDown, ChevronRight, Edit3, GitBranch } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatNumber } from '@shared/lib/format-utils';
import { ORDER_GROUP_BY_LABELS, type OrderGroupByValue } from '@execution/lib';
import type { Order } from '@execution/types';
import { OrderStatusBadge } from '@execution/components/order-status-badge';
import {
  TOTAL_COLS,
  formatOrderDate,
  getPercentFilled,
  getPmNote,
  getSideClass,
  getStrategyDetail,
} from './helpers';

interface OrderTableBodyProps {
  groupedOrders: Array<{ key: string; orders: Order[] }>;
  groupBy: OrderGroupByValue;
  expandedGroups: Set<string>;
  selectedOrders: Set<string>;
  onToggleGroup: (key: string) => void;
  onToggleSelectGroup: (orders: Order[]) => void;
  onToggleSelectOrder: (orderId: string) => void;
  canModify: (order: Order) => boolean;
  canRoute: (order: Order) => boolean;
  onModifyClick: (order: Order) => void;
  onRouteClick: (order: Order) => void;
}

export function OrderTableBody({
  groupedOrders, groupBy, expandedGroups, selectedOrders,
  onToggleGroup, onToggleSelectGroup, onToggleSelectOrder,
  canModify, canRoute, onModifyClick, onRouteClick,
}: OrderTableBodyProps) {
  const isEmpty = groupedOrders.length === 0 || groupedOrders.every(g => g.orders.length === 0);
  return (
    <tbody>
      {isEmpty && (
        <tr>
          <td colSpan={TOTAL_COLS} className="text-center py-12 text-muted-foreground">
            <div className="flex flex-col items-center gap-2">
              <AlertCircle className="h-8 w-8 opacity-40" />
              <span className="text-sm">No orders found matching your criteria</span>
            </div>
          </td>
        </tr>
      )}
      {groupedOrders.map(group => {
        const groupOrdersSnapshot = group.orders;
        const groupAllSelected =
          groupOrdersSnapshot.length > 0 &&
          groupOrdersSnapshot.every(o => selectedOrders.has(o.id));
        return (
          <Fragment key={group.key}>
            {groupBy !== 'none' && (
              <tr
                className="bg-secondary/40 border-y border-border/60 cursor-pointer select-none"
                onClick={() => onToggleGroup(group.key)}
              >
                <td colSpan={TOTAL_COLS} className="px-4 py-1.5 text-xs font-semibold">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="flex items-center"
                      title="Select all orders in this group"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        checked={groupAllSelected}
                        onCheckedChange={() => onToggleSelectGroup(groupOrdersSnapshot)}
                        aria-label={`Select all orders in group ${group.key}`}
                      />
                    </span>
                    {expandedGroups.has(group.key)
                      ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                      : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                    <span className="text-primary">{ORDER_GROUP_BY_LABELS[groupBy]}:</span>{' '}
                    {group.key}
                    <span className="ml-2 text-muted-foreground/60">({group.orders.length})</span>
                  </div>
                </td>
              </tr>
            )}
            {(groupBy === 'none' || expandedGroups.has(group.key)) && group.orders.map((order) => (
              <tr key={order.id} data-order-id={order.id} className={selectedOrders.has(order.id) ? 'selected' : ''}>
                <td className="text-center">
                  <Checkbox checked={selectedOrders.has(order.id)} onCheckedChange={() => onToggleSelectOrder(order.id)} aria-label={`Select order ${order.id}`} />
                </td>
                <td className="text-center">
                  <div className="flex items-center justify-center gap-1">
                    {canModify(order) && (
                      <button
                        onClick={() => onModifyClick(order)}
                        className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-primary transition-colors"
                        title="Modify order"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canRoute(order) && (
                      <button
                        onClick={() => onRouteClick(order)}
                        className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-blue-500 transition-colors"
                        title="Route order to broker"
                      >
                        <GitBranch className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </td>
                <td className="font-mono text-xs">{order.id}</td>
                <td className="font-semibold">{order.symbol}</td>
                <td className={getSideClass(order.side)}>{order.side}</td>
                <td><OrderStatusBadge status={order.status} /></td>
                <td className="text-muted-foreground">{order.orderType}</td>
                <td className={`text-right font-mono-numbers ${order.side === 'BUY' ? 'text-green-500' : 'text-red-500'}`}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="cursor-help">{order.quantity.toLocaleString()}</span>
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="text-xs space-y-1">
                        <div>Total: {order.quantity.toLocaleString()}</div>
                        <div className="text-green-400">Filled: {order.filledQuantity.toLocaleString()}</div>
                        <div className="text-yellow-400">Remaining: {order.remainingQuantity.toLocaleString()}</div>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </td>
                <td className="text-right font-mono-numbers text-xs">{getPercentFilled(order)}</td>
                <td className="text-right font-mono-numbers">{order.price != null ? formatNumber(order.price) : ''}</td>
                <td className="text-right font-mono-numbers text-xs">{order.avgPrice != null ? formatNumber(order.avgPrice) : ''}</td>
                <td className="text-right font-mono-numbers text-xs text-muted-foreground">{order.arrivalPrice != null ? formatNumber(order.arrivalPrice) : ''}</td>
                <td className="text-right font-mono-numbers text-xs text-muted-foreground">{order.lastPrice != null ? formatNumber(order.lastPrice) : ''}</td>
                <td className="text-right font-mono-numbers text-xs text-muted-foreground">{order.mktVwap != null ? formatNumber(order.mktVwap) : ''}</td>
                <td className="text-right font-mono-numbers text-xs">{order.dollarValueUsd != null ? '$' + order.dollarValueUsd.toLocaleString('en-US', { maximumFractionDigits: 0 }) : ''}</td>
                <td className={`text-right font-mono-numbers text-xs ${order.pctChange != null ? (order.pctChange > 0 ? 'text-green-500' : order.pctChange < 0 ? 'text-red-500' : '') : ''}`}>
                  {order.pctChange != null ? (order.pctChange > 0 ? '+' : '') + order.pctChange.toFixed(2) + '%' : ''}
                </td>
                <td className="text-right font-mono-numbers text-xs text-muted-foreground">{order.adv5d != null ? order.adv5d.toLocaleString() : ''}</td>
                <td className="font-mono text-xs">{order.portfolio}</td>
                <td className="text-xs">{order.trader}</td>
                <td className="text-xs">{order.exchange || ''}</td>
                <td className="text-xs">{order.currency || ''}</td>
                <td className="text-right font-mono-numbers text-xs text-muted-foreground">{order.fxRate != null ? order.fxRate.toFixed(4) : ''}</td>
                <td className="text-xs font-medium">{order.strategyType || ''}</td>
                <td className="text-xs text-muted-foreground truncate max-w-[120px]" title={getStrategyDetail(order)}>{getStrategyDetail(order)}</td>
                <td className="text-xs">{order.scheduleType || ''}{order.scheduleStatus ? ` (${order.scheduleStatus})` : ''}</td>
                <td className="text-center text-xs font-mono-numbers">{order.childRouteCount != null ? order.childRouteCount : ''}</td>
                <td className="text-xs truncate max-w-[180px]" title={getPmNote(order)}>{getPmNote(order)}</td>
                <td className="text-muted-foreground text-xs">{formatOrderDate(order.createdAt)}</td>
              </tr>
            ))}
          </Fragment>
        );
      })}
    </tbody>
  );
}
