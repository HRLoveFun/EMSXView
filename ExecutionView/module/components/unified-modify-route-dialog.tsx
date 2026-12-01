/**
 * UnifiedModifyRouteDialog — Bloomberg-style inline Modify Route panel.
 *
 * Design principles (matches Bloomberg terminal Modify Route ticket):
 *   - All editable fields are visible at once, pre-filled with current route values.
 *   - Dirty detection is automatic: any field whose value differs from the opening
 *     snapshot is treated as modified and highlighted in amber.
 *   - No per-section enable checkboxes — the original route state is the baseline,
 *     changes are what the user types. This mirrors Bloomberg's direct-manipulation UX.
 *   - A single ModifyRouteEx request is submitted carrying only dirty fields, which
 *     minimises Bloomberg Cancel/Replace transitions.
 *   - A compact inline "Changes" summary is always visible once anything is dirty,
 *     eliminating the need for a separate review screen.
 *
 * 拆分说明：表单状态/目录加载/提交分别由 modify-route/ 下的 hook 负责，
 * 展示区块在 modify-route/sections.tsx；本文件只组合，保持 key 重挂载契约。
 */

import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { Route, ModifyRouteRequest } from '@execution/types';
import { useRouteEnums } from './modify-route/use-route-enums';
import { useRouteCatalog } from './modify-route/use-route-catalog';
import { useModifyRouteForm } from './modify-route/use-modify-route-form';
import { useModifyRouteSubmit } from './modify-route/use-modify-route-submit';
import {
  ChangeSummary,
  DestinationFieldsRow,
  OrderFieldsRow,
  RouteSnapshotHeader,
  StrategyParamsSection,
} from './modify-route/sections';

interface UnifiedModifyRouteDialogProps {
  route: Route | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (request: ModifyRouteRequest) => Promise<void>;
}

export function UnifiedModifyRouteDialog({
  route,
  open,
  onOpenChange,
  onSubmit,
}: UnifiedModifyRouteDialogProps) {
  const { orderTypes, tifOptions } = useRouteEnums();
  const form = useModifyRouteForm(route);
  const catalog = useRouteCatalog({
    open,
    ticker: route?.ticker,
    broker: form.broker,
    strategy: form.values.strategy,
  });
  const strategyFieldState = catalog.strategyFieldsState;
  const submission = useModifyRouteSubmit({
    route,
    values: form.values,
    initial: form.initial,
    broker: form.broker,
    dirty: form.dirty,
    orderTypes,
    strategyFields: strategyFieldState.fields,
    dirtyStrategyFields: strategyFieldState.dirty,
    toStrategyParams: strategyFieldState.toStrategyParams,
    onSubmit,
    onOpenChange,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Modify Route</DialogTitle>
          <DialogDescription>
            Edit fields directly. Changed cells are highlighted in amber and will be submitted in a single
            <code className="mx-1 px-1 bg-muted rounded text-xs">ModifyRouteEx</code> call.
          </DialogDescription>
        </DialogHeader>

        {route && (
          <div className="space-y-3 py-2">
            <RouteSnapshotHeader route={route} />

            <OrderFieldsRow
              route={route}
              values={form.values}
              setField={form.setField}
              orderTypes={orderTypes}
              tifOptions={tifOptions}
              dirty={form.dirty}
              showLimitPrice={submission.showLimitPrice}
            />

            <DestinationFieldsRow
              broker={form.broker}
              values={form.values}
              setField={form.setField}
              strategies={catalog.strategies}
              isLoadingStrategies={catalog.isLoadingStrategies}
              isRefreshing={catalog.isRefreshing}
              onRefresh={() => void catalog.refresh()}
              dirty={form.dirty}
              showStopPrice={submission.showStopPrice}
            />

            <StrategyParamsSection
              strategy={form.values.strategy}
              strategyFields={strategyFieldState.fields}
              setStrategyFields={strategyFieldState.setFields}
              isLoadingFields={strategyFieldState.isLoading}
            />

            <ChangeSummary diff={submission.diff} />

            {submission.error && <p className="text-xs text-destructive">{submission.error}</p>}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submission.isSubmitting}>
            Cancel
          </Button>
          <Button onClick={submission.handleSubmit} disabled={submission.isSubmitting || !submission.anyDirty}>
            {submission.isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Submit ({submission.diff.length} change{submission.diff.length === 1 ? '' : 's'})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
