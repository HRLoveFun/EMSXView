import { useState, useCallback, useMemo, useRef } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { Route, CancelRouteRequest, ModifyRouteRequest } from '@execution/types';
import { groupRoutes, sortRoutes, type GroupConfig, type GroupLevel, type SortConfig, type SortField } from './route-table/helpers';
import { RouteTableRow } from './route-table/route-row';
import { useRouteFilters } from './route-table/use-route-filters';
import { useRouteSelection } from './route-table/use-route-selection';
import { useRouteReplaceTracking } from './route-table/use-route-replace-tracking';
import { RouteToolbar } from './route-table/route-toolbar';
import { RouteTableHeader } from './route-table/route-table-header';
import { RouteTableBody } from './route-table/route-table-body';
import { RouteTableFooter } from './route-table/route-table-footer';
import { RouteDialogs } from './route-table/route-dialogs';

interface RouteTableProps {
  routes: Route[];
  isLoading: boolean;
  currentTrader: string;
  onCancelRoute?: (request: CancelRouteRequest) => Promise<void>;
  onModifyRoute?: (request: ModifyRouteRequest) => Promise<void>;
  onRefresh?: () => Promise<void>;
}

export function RouteTable({ routes, isLoading, currentTrader, onCancelRoute, onModifyRoute, onRefresh }: RouteTableProps) {
  const [sortConfig, setSortConfig] = useState<SortConfig>({ field: 'sequence', direction: 'desc' });
  // Default: group by exchange, subgroup by ticker
  const [groupConfig, setGroupConfig] = useState<GroupConfig>({ primary: 'exchange', secondary: 'ticker' });
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const filters = useRouteFilters(routes);
  const selection = useRouteSelection();
  const { replacingRouteIds, markReplacing } = useRouteReplaceTracking(routes, onRefresh);

  // Dialog states
  const [selectedRoute, setSelectedRoute] = useState<Route | null>(null);
  const [isCancelDialogOpen, setIsCancelDialogOpen] = useState(false);
  const [isModifyDialogOpen, setIsModifyDialogOpen] = useState(false);
  const [isRateDiagnosticOpen, setIsRateDiagnosticOpen] = useState(false);

  const toggleGroup = useCallback((key: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleGroupByChange = useCallback((level: GroupLevel, value: string) => {
    setGroupConfig(prev => ({ ...prev, [level]: value }) as GroupConfig);
    setExpandedGroups(new Set());
  }, []);

  const handleSort = useCallback((field: SortField) => {
    setSortConfig(prev => ({
      field,
      direction: prev.field === field && prev.direction === 'asc' ? 'desc' : 'asc',
    }));
  }, []);

  const sortedRoutes = useMemo(() => sortRoutes(filters.filteredRoutes, sortConfig), [filters.filteredRoutes, sortConfig]);
  const groupedRoutes = useMemo(() => groupRoutes(sortedRoutes, groupConfig), [sortedRoutes, groupConfig]);

  // Per-route in-flight guard: a user double-clicking "Cancel Route" while
  // the network is slow would otherwise dispatch the request twice. The
  // second call wastes a round-trip and emits a duplicate "already
  // cancelled" error toast. Treat the route as locked from submission
  // until either the parent refresh resolves or a 5s safety window expires.
  const inflightCancelRef = useRef<Set<string>>(new Set());
  const handleCancel = async (route: Route) => {
    if (!onCancelRoute) return;
    if (inflightCancelRef.current.has(route.id)) return;
    inflightCancelRef.current.add(route.id);
    const safety = window.setTimeout(() => inflightCancelRef.current.delete(route.id), 5000);
    try {
      await onCancelRoute({ sequence: route.sequence, routeId: route.routeId });
      // Cancel also produces a CXLPEND transition (<~500ms). Use the same optimistic
      // spinner + staged refresh so the final CANCEL status appears without manual refresh.
      markReplacing(route.id);
      if (onRefresh) await onRefresh();
    } finally {
      window.clearTimeout(safety);
      inflightCancelRef.current.delete(route.id);
    }
  };

  const renderRow = (route: Route) => {
    const effectiveRoute = replacingRouteIds.has(route.id) && !['CXLRPRQ', 'CXLREP'].includes(route.status)
      ? { ...route, status: 'CXLRPRQ' as const }
      : route;
    return (
      <RouteTableRow
        key={route.id}
        route={route}
        effectiveRoute={effectiveRoute}
        currentTrader={currentTrader}
        selected={selection.selectedRouteIds.has(route.id)}
        onToggleSelection={selection.toggleRouteSelection}
        onCancel={(r) => { setSelectedRoute(r); setIsCancelDialogOpen(true); }}
        onModify={(r) => { setSelectedRoute(r); setIsModifyDialogOpen(true); }}
      />
    );
  };

  // Check if any modification functionality is available
  const hasModifyCapability = !!onCancelRoute && !!onModifyRoute;

  return (
    <TooltipProvider>
      <div className="bg-card border border-border rounded-lg overflow-hidden flex flex-col h-full min-h-0">
        <RouteToolbar
          groupConfig={groupConfig}
          onGroupByChange={handleGroupByChange}
          hasActiveFilters={filters.hasActiveFilters}
          onResetFilters={filters.clearFilters}
          onDiagnose={() => setIsRateDiagnosticOpen(true)}
          selectedCount={selection.selectedRouteIds.size}
          hasModifyCapability={hasModifyCapability}
          onBatchModify={() => selection.setIsBatchModifyOpen(true)}
          onBatchCancel={() => selection.setIsBatchCancelOpen(true)}
          onClearSelection={selection.clearSelection}
        />

        <ScrollArea className="flex-1 min-h-0">
          <div className="text-[10px] text-muted-foreground/60 px-3 py-0.5 italic" aria-hidden="true">
            ↔ scroll horizontally for more columns (Shift + mouse wheel)
          </div>
          <table className="trading-table min-w-max">
            <RouteTableHeader
              filteredRoutes={filters.filteredRoutes}
              selectedRouteIds={selection.selectedRouteIds}
              onSelectAll={selection.selectAll}
              onClearSelection={selection.clearSelection}
              sortConfig={sortConfig}
              onSort={handleSort}
              filters={filters.filters}
              setStatus={filters.setStatus}
              setStatusMode={filters.setStatusMode}
              setBroker={filters.setBroker}
              setBrokerMode={filters.setBrokerMode}
              setTrader={filters.setTrader}
              setTraderMode={filters.setTraderMode}
              setTicker={filters.setTicker}
              availableStatuses={filters.availableStatuses}
              availableBrokers={filters.availableBrokers}
              availableTraders={filters.availableTraders}
            />
            <RouteTableBody
              isLoading={isLoading}
              filteredRoutes={filters.filteredRoutes}
              groupedRoutes={groupedRoutes}
              groupConfig={groupConfig}
              expandedGroups={expandedGroups}
              onToggleGroup={toggleGroup}
              renderRow={renderRow}
            />
          </table>
        </ScrollArea>

        <RouteTableFooter
          filteredCount={filters.filteredRoutes.length}
          totalCount={routes.length}
          groupConfig={groupConfig}
          groupCount={groupedRoutes.length}
          filters={filters.filters}
        />
      </div>

      <RouteDialogs
        hasModifyCapability={hasModifyCapability}
        selectedRoute={selectedRoute}
        isCancelDialogOpen={isCancelDialogOpen}
        onCancelDialogOpenChange={setIsCancelDialogOpen}
        onCancel={handleCancel}
        isModifyDialogOpen={isModifyDialogOpen}
        onModifyDialogOpenChange={setIsModifyDialogOpen}
        onModifyRoute={onModifyRoute}
        markReplacing={markReplacing}
        onRefresh={onRefresh}
        isRateDiagnosticOpen={isRateDiagnosticOpen}
        onRateDiagnosticOpenChange={setIsRateDiagnosticOpen}
        filteredRoutes={filters.filteredRoutes}
        selectedRouteIds={selection.selectedRouteIds}
        isBatchCancelOpen={selection.isBatchCancelOpen}
        onBatchCancelOpenChange={selection.setIsBatchCancelOpen}
        isBatchModifyOpen={selection.isBatchModifyOpen}
        onBatchModifyOpenChange={selection.setIsBatchModifyOpen}
        onCancelRoute={onCancelRoute}
        clearSelection={selection.clearSelection}
      />
    </TooltipProvider>
  );
}
