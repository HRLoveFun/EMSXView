import { AlertTriangle, Loader2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { usePlanForm } from './use-plan-form';
import { useMarketBrokers } from './use-market-brokers';
import { usePlanSubmit } from './use-plan-submit';
import {
  AllocationsSection,
  BasicMatchSection,
  SplitStrategySection,
  TimeParamsSection,
} from './sections';
import type { RoutePlanDialogProps } from './types';

/** 导出仅供测试直接验证「state 初值取自 editPlan」的契约（生产路径只由 RoutePlanManager 渲染）。 */
export function RoutePlanDialog({ open, onOpenChange, editPlan, onSaved }: RoutePlanDialogProps) {
  const formState = usePlanForm(editPlan);
  const { form, setField, addAllocation, removeAllocation, updateAllocation, description, matchExchange } = formState;
  const { marketOptions, brokerOptions } = useMarketBrokers(open, form.matchMarket);
  const { isSubmitting, error, handleSubmit } = usePlanSubmit({
    form, description, matchExchange, editPlan, onSaved, onOpenChange,
  });

  const needsTimeConfig = form.splitType === 'TIME_SCHEDULE' || form.splitType === 'HYBRID';
  const needsBrokerConfig = form.splitType === 'BROKER_SPLIT' || form.splitType === 'HYBRID';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editPlan ? 'Edit Route Plan' : 'New Route Plan'}</DialogTitle>
          <DialogDescription>
            Configure match conditions and split strategy for auto or manual generation of sub-order proposals
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          <BasicMatchSection form={form} setField={setField} marketOptions={marketOptions} />
          <SplitStrategySection form={form} setField={setField} />
          {needsTimeConfig && <TimeParamsSection form={form} setField={setField} />}
          {needsBrokerConfig && (
            <AllocationsSection
              form={form}
              brokerOptions={brokerOptions}
              addAllocation={addAllocation}
              removeAllocation={removeAllocation}
              updateAllocation={updateAllocation}
            />
          )}

          {error && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {editPlan ? 'Save' : 'Create'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
