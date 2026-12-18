import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { OrderGroupByValue } from '@execution/lib';
import type { Order, OrderFilters, ModifyOrderRequest, Route, OrderFocusRequest } from '@execution/types';
import { OrderModifyDialog, type OrderUpdates } from '@execution/components/order-modify-dialog';
import { BatchRouteOrderDialog } from '@execution/components/batch-route-order-dialog';
import {
  canModifyOrder,
  canRouteOrder,
  groupOrders,
  sortOrders,
  type SortConfig,
} from './order-table/helpers';
import { OrderTableHeader } from './order-table/order-table-header';
import { OrderTableBody } from './order-table/order-table-body';
import { OrderTableToolbar } from './order-table/order-table-toolbar';

interface OrderTableProps {
  orders: Order[];
  allOrders: Order[];
  selectedOrders: Set<string>;
  onSelectionChange: (selectedIds: Set<string>) => void;
  isLoading: boolean;
  filters: OrderFilters;
  onFilterChange: (filters: OrderFilters) => void;
  onModifyOrder?: (request: ModifyOrderRequest) => Promise<void>;
  /** Routes are passed through so BatchRouteOrderDialog can subtract
   *  pending working quantity from each parent order's nominal remaining. */
  routes?: Route[];
  /** Refresh callback fired after a route completes — lets the parent
   *  view refetch orders/routes so the UI no longer shows stale state. */
  onRouteCompleted?: () => void;
  currentTrader?: string;
  /** 从 Monitor 跳转过来时定位的订单请求 */
  focusOrderRequest?: OrderFocusRequest | null;
}

export function OrderTable({
  orders, allOrders, selectedOrders, onSelectionChange, isLoading,
  filters, onFilterChange, onModifyOrder, routes, onRouteCompleted, currentTrader,
  focusOrderRequest,
}: OrderTableProps) {
  const [sortConfig, setSortConfig] = useState<SortConfig>({ field: 'createdAt', direction: 'desc' });
  const [groupBy, setGroupBy] = useState<OrderGroupByValue>('exchange');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [modifyOrder, setModifyOrder] = useState<Order | null>(null);
  const [isModifyDialogOpen, setIsModifyDialogOpen] = useState(false);
  const [routeOrder, setRouteOrder] = useState<Order | null>(null);
  const [isRouteDialogOpen, setIsRouteDialogOpen] = useState(false);
  const [isBatchRouteDialogOpen, setIsBatchRouteDialogOpen] = useState(false);

  const toggleGroup = useCallback((key: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // Reset expanded groups when groupBy changes (all folded by default)
  const handleGroupByChange = useCallback((v: OrderGroupByValue) => {
    setGroupBy(v);
    setExpandedGroups(new Set());
  }, []);

  const handleSort = useCallback((field: keyof Order) => {
    setSortConfig(prev => ({
      field,
      direction: prev.field === field && prev.direction === 'asc' ? 'desc' : 'asc',
    }));
  }, []);

  const sortedOrders = useMemo(() => sortOrders(orders, sortConfig), [orders, sortConfig]);
  const groupedOrders = useMemo(() => groupOrders(sortedOrders, groupBy), [sortedOrders, groupBy]);

  const tableRef = useRef<HTMLTableElement | null>(null);
  const appliedFocusNonceRef = useRef<number | null>(null);
  // 跳转定位：渲染期展开目标订单所在分组（沿用 use-board-navigation 的派生调整模式）
  const [lastFocusNonce, setLastFocusNonce] = useState<number | null>(null);
  if (focusOrderRequest && focusOrderRequest.nonce !== lastFocusNonce) {
    const targetGroup = groupedOrders.find(g => g.orders.some(o => o.id === focusOrderRequest.orderId));
    // 目标订单/分组尚未到达（加载中 / 筛选刷新）时不消费 nonce，等数据到位后继续展开定位
    if (targetGroup) {
      setLastFocusNonce(focusOrderRequest.nonce);
      if (groupBy !== 'none' && !expandedGroups.has(targetGroup.key)) {
        setExpandedGroups(prev => new Set(prev).add(targetGroup.key));
      }
    }
  }

  useEffect(() => {
    if (!focusOrderRequest || appliedFocusNonceRef.current === focusOrderRequest.nonce) return;
    const targetGroup = groupedOrders.find(g => g.orders.some(o => o.id === focusOrderRequest.orderId));
    if (!targetGroup) return;
    if (groupBy !== 'none' && !expandedGroups.has(targetGroup.key)) return;
    const rows = tableRef.current?.querySelectorAll<HTMLTableRowElement>('tr[data-order-id]') ?? [];
    const row = Array.from(rows).find(el => el.getAttribute('data-order-id') === focusOrderRequest.orderId);
    if (!row) return;
    appliedFocusNonceRef.current = focusOrderRequest.nonce;
    row.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    row.animate?.(
      [
        { backgroundColor: 'rgba(59, 130, 246, 0.28)' },
        { backgroundColor: 'transparent' },
      ],
      { duration: 1600, easing: 'ease-out' },
    );
  }, [focusOrderRequest, groupedOrders, groupBy, expandedGroups]);

  const allSelected = orders.length > 0 && orders.every(order => selectedOrders.has(order.id));
  const someSelected = orders.some(order => selectedOrders.has(order.id)) && !allSelected;

  const toggleSelectAll = useCallback(() => {
    if (allSelected) {
      const newSelected = new Set(selectedOrders);
      orders.forEach(order => newSelected.delete(order.id));
      onSelectionChange(newSelected);
    } else {
      const newSelected = new Set(selectedOrders);
      orders.forEach(order => newSelected.add(order.id));
      onSelectionChange(newSelected);
    }
  }, [allSelected, orders, selectedOrders, onSelectionChange]);

  const toggleSelectOrder = useCallback((orderId: string) => {
    const newSelected = new Set(selectedOrders);
    if (newSelected.has(orderId)) {
      newSelected.delete(orderId);
    } else {
      newSelected.add(orderId);
    }
    onSelectionChange(newSelected);
  }, [selectedOrders, onSelectionChange]);

  const toggleSelectGroup = useCallback((groupOrders: Order[]) => {
    const ids = groupOrders.map(o => o.id);
    const allInGroupSelected = ids.length > 0 && ids.every(id => selectedOrders.has(id));
    const next = new Set(selectedOrders);
    if (allInGroupSelected) {
      ids.forEach(id => next.delete(id));
    } else {
      ids.forEach(id => next.add(id));
    }
    onSelectionChange(next);
  }, [selectedOrders, onSelectionChange]);

  const canRoute = useCallback((order: Order) => canRouteOrder(order, currentTrader), [currentTrader]);

  const handleModifyClick = (order: Order) => {
    setModifyOrder(order);
    setIsModifyDialogOpen(true);
  };

  const handleModifyConfirm = async (order: Order, updates: OrderUpdates) => {
    if (!onModifyOrder) return;
    const request: ModifyOrderRequest = {
      orderId: order.id,
      orderType: updates.orderType,
      price: updates.price,
      quantity: updates.quantity,
      timeInForce: updates.timeInForce,
      stopPrice: updates.stopPrice,
    };
    await onModifyOrder(request);
    setIsModifyDialogOpen(false);
    setModifyOrder(null);
  };

  const handleRouteClick = (order: Order) => {
    setRouteOrder(order);
    setIsRouteDialogOpen(true);
  };

  // ─── Filter helpers ─────────────────────────────────────────────────────────

  const traderOptions = useMemo(() => {
    const set = new Set<string>();
    for (const o of allOrders) {
      if (o.trader) set.add(o.trader);
    }
    return Array.from(set).sort().map(t => ({ value: t, label: t }));
  }, [allOrders]);

  const hasActiveFilters = useMemo(() => {
    return Object.entries(filters).some(([, v]) => {
      if (Array.isArray(v)) return v.length > 0;
      return v !== '' && v !== undefined && v !== null;
    });
  }, [filters]);

  const activeFilterCount = useMemo(() => {
    return Object.entries(filters).filter(([, v]) => {
      if (Array.isArray(v)) return v.length > 0;
      return v !== '' && v !== undefined && v !== null;
    }).length;
  }, [filters]);

  // Debug: Log order counts
  useEffect(() => {
    console.log(`[OrderTable] allOrders: ${allOrders.length}, orders: ${orders.length}, activeFilters: ${activeFilterCount}`);
  }, [allOrders.length, orders.length, activeFilterCount]);

  // ─── Render ─────────────────────────────────────────────────────────────────

  if (isLoading && orders.length === 0) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        <div className="flex flex-col items-center gap-3">
          <div className="spinner h-8 w-8" />
          <span className="text-sm">Loading orders...</span>
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div className="bg-card border border-border rounded-lg overflow-hidden flex flex-col h-full min-h-0">
        <OrderTableToolbar
          groupBy={groupBy}
          onGroupByChange={handleGroupByChange}
          ordersCount={orders.length}
          allOrdersCount={allOrders.length}
          activeFilterCount={activeFilterCount}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={() => onFilterChange({})}
          selectedCount={selectedOrders.size}
          onBatchRoute={() => setIsBatchRouteDialogOpen(true)}
        />

        <ScrollArea className="flex-1 min-h-0">
          <div className="text-[10px] text-muted-foreground/60 px-3 py-0.5 italic" aria-hidden="true">
            ↔ scroll horizontally for more columns (Shift + mouse wheel)
          </div>
          <table ref={tableRef} className="trading-table min-w-max">
            <OrderTableHeader
              filters={filters}
              onFilterChange={onFilterChange}
              sortConfig={sortConfig}
              onSort={handleSort}
              allSelected={allSelected}
              someSelected={someSelected}
              onToggleSelectAll={toggleSelectAll}
              traderOptions={traderOptions}
            />
            <OrderTableBody
              groupedOrders={groupedOrders}
              groupBy={groupBy}
              expandedGroups={expandedGroups}
              selectedOrders={selectedOrders}
              onToggleGroup={toggleGroup}
              onToggleSelectGroup={toggleSelectGroup}
              onToggleSelectOrder={toggleSelectOrder}
              canModify={canModifyOrder}
              canRoute={canRoute}
              onModifyClick={handleModifyClick}
              onRouteClick={handleRouteClick}
            />
          </table>
        </ScrollArea>

        {/* Table Footer */}
        <div className="border-t border-border px-4 py-2 bg-secondary/30 flex items-center justify-between text-xs text-muted-foreground shrink-0">
          <div className="flex items-center gap-3">
            <span>Showing {orders.length}{allOrders.length !== orders.length ? ` of ${allOrders.length}` : ''} order{orders.length !== 1 ? 's' : ''}</span>
            {groupBy !== 'none' && (
              <span className="text-primary">{groupedOrders.length} group{groupedOrders.length !== 1 ? 's' : ''}</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            {selectedOrders.size > 0 && (
              <span className="text-primary">{selectedOrders.size} selected</span>
            )}
          </div>
        </div>
      </div>

      {/* key 使每次针对某订单打开都重挂载 → 修改表单回到该订单的原值 */}
      <OrderModifyDialog
        key={`${modifyOrder?.id ?? 'none'}:${isModifyDialogOpen}`}
        order={modifyOrder}
        open={isModifyDialogOpen}
        onOpenChange={setIsModifyDialogOpen}
        onConfirm={handleModifyConfirm}
      />

      {/* Single-order Route reuses the multi-broker BatchRouteOrderDialog
          with a one-element orders array. The dialog adapts its title and
          everything else flows through the same backend contract. */}
      <BatchRouteOrderDialog
        orders={routeOrder ? [routeOrder] : []}
        routes={routes}
        open={isRouteDialogOpen && routeOrder !== null}
        onOpenChange={(v) => {
          setIsRouteDialogOpen(v);
          if (!v) setRouteOrder(null);
        }}
        onComplete={() => { onRouteCompleted?.(); }}
      />

      <BatchRouteOrderDialog
        orders={orders.filter(o => selectedOrders.has(o.id))}
        routes={routes}
        open={isBatchRouteDialogOpen}
        onOpenChange={setIsBatchRouteDialogOpen}
        onComplete={() => { onSelectionChange(new Set()); onRouteCompleted?.(); }}
      />
    </TooltipProvider>
  );
}
