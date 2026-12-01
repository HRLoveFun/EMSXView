import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { TextFilterPopover } from '@execution/components/filters/TextFilterPopover';
import { MultiSelectFilterPopover } from '@execution/components/filters/MultiSelectFilterPopover';
import type { Route } from '@execution/types';
import type { SortConfig, SortField } from './helpers';
import type { FilterMode, RouteFilterState } from './use-route-filters';

interface RouteTableHeaderProps {
  filteredRoutes: Route[];
  selectedRouteIds: Set<string>;
  onSelectAll: (ids: string[]) => void;
  onClearSelection: () => void;
  sortConfig: SortConfig;
  onSort: (field: SortField) => void;
  filters: RouteFilterState;
  setStatus: (values: string[]) => void;
  setStatusMode: (mode: FilterMode) => void;
  setBroker: (values: string[]) => void;
  setBrokerMode: (mode: FilterMode) => void;
  setTrader: (values: string[]) => void;
  setTraderMode: (mode: FilterMode) => void;
  setTicker: (value: string) => void;
  availableStatuses: string[];
  availableBrokers: string[];
  availableTraders: string[];
}

export function RouteTableHeader({
  filteredRoutes, selectedRouteIds, onSelectAll, onClearSelection,
  sortConfig, onSort, filters,
  setStatus, setStatusMode, setBroker, setBrokerMode, setTrader, setTraderMode, setTicker,
  availableStatuses, availableBrokers, availableTraders,
}: RouteTableHeaderProps) {
  const getSortIcon = (field: SortField) => {
    if (sortConfig.field !== field) {
      return <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground/50" />;
    }
    return sortConfig.direction === 'asc'
      ? <ArrowUp className="h-3.5 w-3.5 text-primary" />
      : <ArrowDown className="h-3.5 w-3.5 text-primary" />;
  };

  return (
    <thead className="sticky top-0 z-10">
      <tr>
        {/* Select-all checkbox */}
        <th className="w-8 text-center">
          <input
            type="checkbox"
            aria-label="Select all visible routes"
            checked={filteredRoutes.length > 0 && filteredRoutes.every(r => selectedRouteIds.has(r.id))}
            ref={(el) => {
              if (el) {
                const someSelected = filteredRoutes.some(r => selectedRouteIds.has(r.id));
                const allSelected = filteredRoutes.length > 0 && filteredRoutes.every(r => selectedRouteIds.has(r.id));
                el.indeterminate = someSelected && !allSelected;
              }
            }}
            onChange={(e) => {
              if (e.target.checked) onSelectAll(filteredRoutes.map(r => r.id));
              else onClearSelection();
            }}
          />
        </th>
        <th className="w-10 text-center">Actions</th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('sequence')}>
          <div className="flex items-center gap-1">Order#{getSortIcon('sequence')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('routeId')}>
          <div className="flex items-center gap-1">Route#{getSortIcon('routeId')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors">
          <div className="flex items-center gap-1">
            <span onClick={() => onSort('ticker')}>Ticker{getSortIcon('ticker')}</span>
            <TextFilterPopover value={filters.ticker} onChange={setTicker} placeholder="Filter ticker..." />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('exchange')}>
          <div className="flex items-center gap-1">Exchange{getSortIcon('exchange')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('side')}>
          <div className="flex items-center gap-1">Side{getSortIcon('side')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors">
          <div className="flex items-center gap-1">
            <span onClick={() => onSort('status')}>Status{getSortIcon('status')}</span>
            <MultiSelectFilterPopover label="status" options={availableStatuses} selected={filters.status} onChange={setStatus} mode={filters.statusMode} onModeChange={setStatusMode} />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('orderType')}>
          <div className="flex items-center gap-1">Type{getSortIcon('orderType')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('amount')}>
          <div className="flex items-center justify-end gap-1">Qty{getSortIcon('amount')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right">
          <div className="flex items-center justify-end gap-1">%Filled</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('filled')}>
          <div className="flex items-center justify-end gap-1">Filled{getSortIcon('filled')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('working')}>
          <div className="flex items-center justify-end gap-1">Working{getSortIcon('working')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('avgPrice')}>
          <div className="flex items-center justify-end gap-1">Avg Px{getSortIcon('avgPrice')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('limitPrice')}>
          <div className="flex items-center justify-end gap-1">Limit Px{getSortIcon('limitPrice')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('lastPrice')}>
          <div className="flex items-center justify-end gap-1">Last Px{getSortIcon('lastPrice')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('lastShares')}>
          <div className="flex items-center justify-end gap-1">Last Shr{getSortIcon('lastShares')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors">
          <div className="flex items-center gap-1">
            <span onClick={() => onSort('broker')}>Broker{getSortIcon('broker')}</span>
            <MultiSelectFilterPopover label="broker" options={availableBrokers} selected={filters.broker} onChange={setBroker} mode={filters.brokerMode} onModeChange={setBrokerMode} />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors">
          <div className="flex items-center gap-1">
            <span onClick={() => onSort('trader')}>Trader{getSortIcon('trader')}</span>
            <MultiSelectFilterPopover label="trader" options={availableTraders} selected={filters.trader} onChange={setTrader} mode={filters.traderMode} onModeChange={setTraderMode} />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('strategyType')}>
          <div className="flex items-center gap-1">Strategy{getSortIcon('strategyType')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('strategyPartRate1')}>
          <div className="flex items-center gap-1">Strat Params{getSortIcon('strategyPartRate1')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('sliceIndex')}>
          <div className="flex items-center gap-1">Slice{getSortIcon('sliceIndex')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('sliceStatus')}>
          <div className="flex items-center gap-1">Slice Status{getSortIcon('sliceStatus')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('scheduledStart')}>
          <div className="flex items-center gap-1">Schedule{getSortIcon('scheduledStart')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('notes')}>
          <div className="flex items-center gap-1">Notes{getSortIcon('notes')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('reasonCode')}>
          <div className="flex items-center gap-1">Reason{getSortIcon('reasonCode')}</div>
        </th>
      </tr>
    </thead>
  );
}
