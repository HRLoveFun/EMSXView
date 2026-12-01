import type { GroupConfig } from './helpers';
import type { RouteFilterState } from './use-route-filters';

interface RouteTableFooterProps {
  filteredCount: number;
  totalCount: number;
  groupConfig: GroupConfig;
  groupCount: number;
  filters: RouteFilterState;
}

export function RouteTableFooter({
  filteredCount, totalCount, groupConfig, groupCount, filters,
}: RouteTableFooterProps) {
  return (
    <div className="border-t border-border px-4 py-2 bg-secondary/30 flex items-center justify-between text-xs text-muted-foreground shrink-0">
      <div className="flex items-center gap-3">
        <span>Showing {filteredCount} of {totalCount} route{filteredCount !== 1 ? 's' : ''}</span>
        {groupConfig.primary !== 'none' && (
          <span className="text-primary">{groupCount} group{groupCount !== 1 ? 's' : ''}</span>
        )}
        {filters.status.length > 0 && (
          <span className={`text-xs ${filters.statusMode === 'exclude' ? 'text-destructive' : 'text-primary'}`}>
            Status {filters.statusMode === 'include' ? '⊃' : '⊄'} [{filters.status.join(', ')}]
          </span>
        )}
        {filters.broker.length > 0 && (
          <span className={`text-xs ${filters.brokerMode === 'exclude' ? 'text-destructive' : 'text-primary'}`}>
            Broker {filters.brokerMode === 'include' ? '⊃' : '⊄'} [{filters.broker.join(', ')}]
          </span>
        )}
        {filters.trader.length > 0 && (
          <span className={`text-xs ${filters.traderMode === 'exclude' ? 'text-destructive' : 'text-primary'}`}>
            Trader {filters.traderMode === 'include' ? '⊃' : '⊄'} [{filters.trader.join(', ')}]
          </span>
        )}
      </div>
    </div>
  );
}
