import { Filter, Search } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { MultiSelectFilterPopover } from '@execution/components/filters/MultiSelectFilterPopover';
import type { Order, OrderFilters, OrderSide } from '@execution/types';
import {
  FILTER_TRIGGER_IDLE,
  ORDER_TYPE_DISPLAY,
  ORDER_TYPE_VALUES,
  STATUS_DISPLAY,
  STATUS_VALUES,
  getSortIcon,
  type SortConfig,
} from './helpers';

interface OrderTableHeaderProps {
  filters: OrderFilters;
  onFilterChange: (filters: OrderFilters) => void;
  sortConfig: SortConfig;
  onSort: (field: keyof Order) => void;
  allSelected: boolean;
  someSelected: boolean;
  onToggleSelectAll: () => void;
  traderOptions: Array<{ value: string; label: string }>;
}

export function OrderTableHeader({
  filters, onFilterChange, sortConfig, onSort,
  allSelected, someSelected, onToggleSelectAll, traderOptions,
}: OrderTableHeaderProps) {
  const updateFilter = <K extends keyof OrderFilters>(key: K, value: OrderFilters[K]) => {
    onFilterChange({ ...filters, [key]: value });
  };
  const updateMultiFilter = (key: 'statusMulti' | 'orderTypeMulti' | 'traderMulti', value: string[]) => {
    onFilterChange({ ...filters, [key]: value });
  };
  const updateSideFilter = (value: OrderSide | '') => {
    onFilterChange({ ...filters, side: value });
  };

  const textFilterPopover = (key: 'symbol' | 'portfolio' | 'exchange' | 'currency', placeholder: string) => {
    const active = !!(filters[key]);
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            onClick={e => e.stopPropagation()}
            className={`ml-auto p-0.5 rounded hover:bg-accent/80 ${active ? 'text-primary' : 'text-muted-foreground/30 hover:text-muted-foreground'}`}
          >
            <Filter className="h-3 w-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-44 p-2" align="start" side="bottom">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
            <Input
              value={(filters[key] as string) || ''}
              onChange={e => updateFilter(key, e.target.value.toUpperCase())}
              placeholder={placeholder}
              className="pl-7 h-7 text-xs"
              autoFocus
            />
          </div>
          {active && (
            <button
              onClick={() => updateFilter(key, '')}
              className="mt-1.5 text-[10px] text-muted-foreground hover:text-primary"
            >
              Clear
            </button>
          )}
        </PopoverContent>
      </Popover>
    );
  };

  const sideFilterPopover = () => {
    const active = !!filters.side;
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            onClick={e => e.stopPropagation()}
            className={`ml-auto p-0.5 rounded hover:bg-accent/80 ${active ? 'text-primary' : 'text-muted-foreground/30 hover:text-muted-foreground'}`}
          >
            <Filter className="h-3 w-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-28 p-1" align="start" side="bottom">
          {([['', 'All'], ['BUY', 'Buy'], ['SELL', 'Sell']] as const).map(([v, label]) => (
            <div
              key={v || 'all'}
              className={`px-2 py-1 text-xs cursor-pointer rounded hover:bg-accent ${(filters.side || '') === v ? 'font-semibold text-primary' : ''}`}
              onMouseDown={e => { e.preventDefault(); updateSideFilter(v); }}
            >
              {label}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    );
  };

  return (
    <thead className="sticky top-0 z-10">
      <tr>
        <th className="w-10 text-center">
          <Checkbox checked={allSelected} onCheckedChange={onToggleSelectAll} aria-label="Select all orders" className={someSelected ? 'indeterminate' : ''} />
        </th>
        <th className="text-center w-10">Actions</th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('id')}>
          <div className="flex items-center gap-1">Order ID{getSortIcon(sortConfig, 'id')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('symbol')}>
          <div className="flex items-center gap-1">Ticker{getSortIcon(sortConfig, 'symbol')}{textFilterPopover('symbol', 'Filter ticker...')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('side')}>
          <div className="flex items-center gap-1">Side{getSortIcon(sortConfig, 'side')}{sideFilterPopover()}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('status')}>
          <div className="flex items-center gap-1">Status{getSortIcon(sortConfig, 'status')}
            <MultiSelectFilterPopover
              label="status"
              options={STATUS_VALUES}
              displayNames={STATUS_DISPLAY}
              selected={(filters.statusMulti ?? []) as string[]}
              onChange={(values) => updateMultiFilter('statusMulti', values)}
              showAll
              triggerClassName={`ml-auto rounded p-0.5 hover:bg-accent/80 ${(filters.statusMulti?.length ?? 0) > 0 ? 'text-primary' : FILTER_TRIGGER_IDLE}`}
            />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('orderType')}>
          <div className="flex items-center gap-1">Type{getSortIcon(sortConfig, 'orderType')}
            <MultiSelectFilterPopover
              label="type"
              options={ORDER_TYPE_VALUES}
              displayNames={ORDER_TYPE_DISPLAY}
              selected={(filters.orderTypeMulti ?? []) as string[]}
              onChange={(values) => updateMultiFilter('orderTypeMulti', values)}
              showAll
              triggerClassName={`ml-auto rounded p-0.5 hover:bg-accent/80 ${(filters.orderTypeMulti?.length ?? 0) > 0 ? 'text-primary' : FILTER_TRIGGER_IDLE}`}
            />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('quantity')}>
          <div className="flex items-center justify-end gap-1">Qty{getSortIcon(sortConfig, 'quantity')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('percentFilled')}>
          <div className="flex items-center justify-end gap-1">%Filled{getSortIcon(sortConfig, 'percentFilled')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('price')}>
          <div className="flex items-center justify-end gap-1">Limit Px{getSortIcon(sortConfig, 'price')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('avgPrice')}>
          <div className="flex items-center justify-end gap-1">Avg Px{getSortIcon(sortConfig, 'avgPrice')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('arrivalPrice')}>
          <div className="flex items-center justify-end gap-1">Arr Px{getSortIcon(sortConfig, 'arrivalPrice')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('lastPrice')}>
          <div className="flex items-center justify-end gap-1">Last Px{getSortIcon(sortConfig, 'lastPrice')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('mktVwap')}>
          <div className="flex items-center justify-end gap-1">Ivl VWAP{getSortIcon(sortConfig, 'mktVwap')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('dollarValueUsd')}>
          <div className="flex items-center justify-end gap-1">$Value{getSortIcon(sortConfig, 'dollarValueUsd')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('pctChange')}>
          <div className="flex items-center justify-end gap-1">%Change{getSortIcon(sortConfig, 'pctChange')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('adv5d')}>
          <div className="flex items-center justify-end gap-1">ADV 5D{getSortIcon(sortConfig, 'adv5d')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('portfolio')}>
          <div className="flex items-center gap-1">Portfolio{getSortIcon(sortConfig, 'portfolio')}{textFilterPopover('portfolio', 'Filter...')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('trader')}>
          <div className="flex items-center gap-1">Trader{getSortIcon(sortConfig, 'trader')}
            <MultiSelectFilterPopover
              label="trader"
              options={traderOptions.map((option) => option.value)}
              displayNames={Object.fromEntries(traderOptions.map((option) => [option.value, option.label]))}
              selected={(filters.traderMulti ?? []) as string[]}
              onChange={(values) => updateMultiFilter('traderMulti', values)}
              showAll
              triggerClassName={`ml-auto rounded p-0.5 hover:bg-accent/80 ${(filters.traderMulti?.length ?? 0) > 0 ? 'text-primary' : FILTER_TRIGGER_IDLE}`}
            />
          </div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('exchange')}>
          <div className="flex items-center gap-1">Exchange{getSortIcon(sortConfig, 'exchange')}{textFilterPopover('exchange', 'Filter...')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('currency')}>
          <div className="flex items-center gap-1">Currency{getSortIcon(sortConfig, 'currency')}{textFilterPopover('currency', 'Filter...')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors text-right" onClick={() => onSort('fxRate')}>
          <div className="flex items-center justify-end gap-1">FX Rate{getSortIcon(sortConfig, 'fxRate')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('strategyType')}>
          <div className="flex items-center gap-1">Strategy{getSortIcon(sortConfig, 'strategyType')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('strategyPartRate')}>
          <div className="flex items-center gap-1">Strat Params{getSortIcon(sortConfig, 'strategyPartRate')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('scheduleType')}>
          <div className="flex items-center gap-1">Schedule{getSortIcon(sortConfig, 'scheduleType')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('childRouteCount')}>
          <div className="flex items-center gap-1">Children{getSortIcon(sortConfig, 'childRouteCount')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('notes')}>
          <div className="flex items-center gap-1">PM Note{getSortIcon(sortConfig, 'notes')}</div>
        </th>
        <th className="cursor-pointer hover:bg-secondary/70 transition-colors" onClick={() => onSort('createdAt')}>
          <div className="flex items-center gap-1">Created{getSortIcon(sortConfig, 'createdAt')}</div>
        </th>
      </tr>
    </thead>
  );
}
