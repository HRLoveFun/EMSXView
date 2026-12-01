import { GitBranch, Layers, X } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ORDER_GROUP_BY_OPTIONS, type OrderGroupByValue } from '@execution/lib';

interface OrderTableToolbarProps {
  groupBy: OrderGroupByValue;
  onGroupByChange: (value: OrderGroupByValue) => void;
  ordersCount: number;
  allOrdersCount: number;
  activeFilterCount: number;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  selectedCount: number;
  onBatchRoute: () => void;
}

export function OrderTableToolbar({
  groupBy, onGroupByChange, ordersCount, allOrdersCount,
  activeFilterCount, hasActiveFilters, onClearFilters, selectedCount, onBatchRoute,
}: OrderTableToolbarProps) {
  return (
    <div className="border-b border-border px-4 py-1.5 bg-secondary/30 flex items-center gap-2 text-xs text-muted-foreground shrink-0">
      <Layers className="h-3.5 w-3.5" />
      <span>Group by</span>
      <Select value={groupBy} onValueChange={(v) => onGroupByChange(v as OrderGroupByValue)}>
        <SelectTrigger className="h-6 text-xs w-36 border-0 bg-transparent focus:ring-0 p-0">
          <SelectValue placeholder="Group by..." />
        </SelectTrigger>
        <SelectContent>
          {ORDER_GROUP_BY_OPTIONS.map(opt => (
            <SelectItem key={opt.value} value={opt.value} className="text-xs">
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="ml-4 text-xs">
        Showing <span className="font-semibold text-foreground">{ordersCount}</span>
        {allOrdersCount !== ordersCount && (
          <span> of <span className="font-semibold text-foreground">{allOrdersCount}</span></span>
        )} orders
        {activeFilterCount > 0 && (
          <span className="text-primary ml-1">({activeFilterCount} filter{activeFilterCount > 1 ? 's' : ''} active)</span>
        )}
      </span>
      {hasActiveFilters && (
        <button
          onClick={onClearFilters}
          className="ml-auto flex items-center gap-1 text-primary hover:underline"
        >
          <X className="h-3 w-3" />Clear filters
        </button>
      )}
      {selectedCount > 0 && (
        <button
          onClick={onBatchRoute}
          className={`${hasActiveFilters ? '' : 'ml-auto'} flex items-center gap-1 px-2 py-1 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium`}
        >
          <GitBranch className="h-3 w-3" />Batch Route ({selectedCount})
        </button>
      )}
    </div>
  );
}
