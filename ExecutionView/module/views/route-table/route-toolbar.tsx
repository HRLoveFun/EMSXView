import { Layers, RotateCcw } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ROUTE_GROUP_BY_OPTIONS, type RouteGroupByValue } from '@execution/lib';
import type { GroupConfig, GroupLevel } from './helpers';

interface RouteToolbarProps {
  groupConfig: GroupConfig;
  onGroupByChange: (level: GroupLevel, value: RouteGroupByValue) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  onDiagnose: () => void;
  selectedCount: number;
  hasModifyCapability: boolean;
  onBatchModify: () => void;
  onBatchCancel: () => void;
  onClearSelection: () => void;
}

export function RouteToolbar({
  groupConfig, onGroupByChange, hasActiveFilters, onResetFilters, onDiagnose,
  selectedCount, hasModifyCapability, onBatchModify, onBatchCancel, onClearSelection,
}: RouteToolbarProps) {
  return (
    <>
      <div className="border-b border-border px-4 py-1.5 bg-secondary/30 flex items-center gap-3 text-xs text-muted-foreground shrink-0">
        <Layers className="h-3.5 w-3.5" />
        <span>Group by</span>
        <Select value={groupConfig.primary} onValueChange={(v) => onGroupByChange('primary', v as RouteGroupByValue)}>
          <SelectTrigger className="h-6 text-xs w-28 border-0 bg-transparent focus:ring-0 p-0">
            <SelectValue placeholder="Primary..." />
          </SelectTrigger>
          <SelectContent>
            {ROUTE_GROUP_BY_OPTIONS.map(opt => (
              <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-muted-foreground/50">then</span>
        <Select value={groupConfig.secondary} onValueChange={(v) => onGroupByChange('secondary', v as RouteGroupByValue)}>
          <SelectTrigger className="h-6 text-xs w-28 border-0 bg-transparent focus:ring-0 p-0">
            <SelectValue placeholder="Secondary..." />
          </SelectTrigger>
          <SelectContent>
            {ROUTE_GROUP_BY_OPTIONS.map(opt => (
              <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hasActiveFilters && (
          <button
            onClick={onResetFilters}
            className="ml-auto flex items-center gap-1 text-primary hover:underline"
          >
            <RotateCcw className="h-3 w-3" />Reset filters
          </button>
        )}
        <button
          onClick={onDiagnose}
          className={`${hasActiveFilters ? '' : 'ml-auto'} flex items-center gap-1 text-xs px-2 py-0.5 border border-border rounded hover:bg-secondary transition-colors`}
          title="Diagnose routes with missing strategy Rate field"
        >
          Diagnose Rate
        </button>
      </div>

      {selectedCount > 0 && (
        <div className="flex items-center gap-3 px-3 py-1.5 bg-primary/5 border-t border-b border-primary/20 text-xs">
          <span className="font-semibold text-primary">
            {selectedCount} route{selectedCount === 1 ? '' : 's'} selected
          </span>
          {hasModifyCapability && (
            <>
              <button
                onClick={onBatchModify}
                className="px-2 py-0.5 rounded border border-primary/40 bg-primary/10 hover:bg-primary/20 transition-colors"
                title="Apply the same modification to all selected routes"
              >
                Batch Modify…
              </button>
              <button
                onClick={onBatchCancel}
                className="px-2 py-0.5 rounded border border-destructive/40 bg-destructive/10 hover:bg-destructive/20 text-destructive transition-colors"
                title="Cancel all selected routes"
              >
                Batch Cancel…
              </button>
            </>
          )}
          <button onClick={onClearSelection} className="ml-auto text-muted-foreground hover:text-foreground">
            Clear selection
          </button>
        </div>
      )}
    </>
  );
}
