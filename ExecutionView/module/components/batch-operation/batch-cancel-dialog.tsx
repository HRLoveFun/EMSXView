import { useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { Route, CancelRouteRequest } from '@execution/types';

interface BatchCancelDialogProps {
  routes: Route[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (req: CancelRouteRequest) => Promise<void>;
  onComplete?: () => void;
  onEachSubmitted?: (route: Route) => void;
}

export function BatchCancelDialog({
  routes, open, onOpenChange, onSubmit, onComplete, onEachSubmitted,
}: BatchCancelDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errors, setErrors] = useState<{ route: Route; message: string }[]>([]);

  // 对话框打开时重置进度与错误（渲染期间调整 state，避免 effect 内同步 setState）
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setProgress(0);
      setErrors([]);
    }
  }

  const run = async () => {
    setSubmitting(true);
    setProgress(0);
    setErrors([]);
    const failures: { route: Route; message: string }[] = [];
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i];
      try {
        await onSubmit({ sequence: r.sequence, routeId: r.routeId });
        onEachSubmitted?.(r);
      } catch (err) {
        failures.push({ route: r, message: err instanceof Error ? err.message : String(err) });
      }
      setProgress(i + 1);
    }
    setErrors(failures);
    setSubmitting(false);
    if (failures.length === 0) {
      onComplete?.();
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!submitting) onOpenChange(v); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Cancel {routes.length} route{routes.length === 1 ? '' : 's'}?</DialogTitle>
          <DialogDescription>
            A separate CancelRouteEx request will be submitted for each selected route.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-64 overflow-y-auto border border-border rounded">
          <table className="w-full text-xs">
            <thead className="bg-secondary/50">
              <tr>
                <th className="text-left px-2 py-1">Route</th>
                <th className="text-left px-2 py-1">Ticker</th>
                <th className="text-left px-2 py-1">Broker</th>
                <th className="text-right px-2 py-1">Qty</th>
                <th className="text-left px-2 py-1">Status</th>
              </tr>
            </thead>
            <tbody>
              {routes.map(r => (
                <tr key={r.id} className="border-t border-border/50">
                  <td className="px-2 py-0.5 font-mono">{r.sequence}.{r.routeId}</td>
                  <td className="px-2 py-0.5">{r.ticker || '-'}</td>
                  <td className="px-2 py-0.5 font-mono">{r.broker}</td>
                  <td className="px-2 py-0.5 text-right font-mono-numbers">{r.amount}</td>
                  <td className="px-2 py-0.5">{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {submitting && (
          <p className="text-xs text-muted-foreground">
            Submitting {progress} / {routes.length}…
          </p>
        )}
        {errors.length > 0 && (
          <div className="text-xs text-destructive space-y-1">
            <p className="flex items-center gap-1"><AlertTriangle className="h-3 w-3" />{errors.length} request(s) failed:</p>
            {errors.slice(0, 5).map((e, i) => (
              <p key={i} className="font-mono">  {e.route.sequence}.{e.route.routeId}: {e.message}</p>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>Close</Button>
          <Button variant="destructive" onClick={run} disabled={submitting || routes.length === 0}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Cancel {routes.length} route{routes.length === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
