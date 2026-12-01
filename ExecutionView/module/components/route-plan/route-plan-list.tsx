import { AlertTriangle, Loader2, Pencil, Play, Plus, Power, PowerOff, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { RoutePlan } from '@execution/types';

interface RoutePlanListProps {
  isLoading: boolean;
  error: string;
  plans: RoutePlan[];
  testResult: { planId: number; matchCount: number } | null;
  onNew: () => void;
  onEdit: (plan: RoutePlan) => void;
  onToggleEnabled: (plan: RoutePlan) => void;
  onDelete: (planId: number) => void;
  onTestMatch: (planId: number) => void;
}

export function RoutePlanList({
  isLoading, error, plans, testResult, onNew, onEdit, onToggleEnabled, onDelete, onTestMatch,
}: RoutePlanListProps) {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">Route Plan Management</h3>
          <p className="text-sm text-muted-foreground">
            Predefined route plan templates that automatically match orders and generate pending sub-order proposals
          </p>
        </div>
        <Button size="sm" onClick={onNew}>
          <Plus className="h-4 w-4 mr-1" />
          New Plan
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {plans.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          <p className="text-sm">No route plans</p>
          <p className="text-xs mt-1">Click "New Plan" to create your first route plan</p>
        </div>
      ) : (
        <div className="rounded-md border">
          <table className="w-full text-sm">
            <thead className="border-b bg-muted/50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Name</th>
                <th className="text-left px-3 py-2 font-medium">Match Criteria</th>
                <th className="text-left px-3 py-2 font-medium">Split Method</th>
                <th className="text-left px-3 py-2 font-medium">Mode</th>
                <th className="text-left px-3 py-2 font-medium">Status</th>
                <th className="text-right px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {plans.map(plan => (
                <tr key={plan.id} className="border-b hover:bg-muted/30 transition-colors">
                  <td className="px-3 py-2.5">
                    <div className="font-medium">{plan.name}</div>
                    {plan.description && (
                      <div className="text-xs text-muted-foreground truncate max-w-48">
                        {plan.description}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {plan.matchSymbol && <Badge variant="outline" className="text-xs">{plan.matchSymbol}</Badge>}
                      {plan.matchSide !== 'BOTH' && <Badge variant="secondary" className="text-xs">{plan.matchSide}</Badge>}
                      {plan.matchPortfolio && <Badge variant="outline" className="text-xs">{plan.matchPortfolio}</Badge>}
                      {plan.matchTrader && <Badge variant="outline" className="text-xs">{plan.matchTrader}</Badge>}
                      {!plan.matchSymbol && !plan.matchPortfolio && !plan.matchTrader && (
                        <span className="text-xs text-muted-foreground">All</span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant="secondary" className="text-xs">
                      {plan.splitType === 'BROKER_SPLIT' ? 'Broker Split' :
                       plan.splitType === 'TIME_SCHEDULE' ? `Time Split (${plan.scheduleType || 'TWAP'})` :
                       plan.splitType === 'HYBRID' ? 'Broker+Time' : plan.splitType}
                    </Badge>
                    {plan.allocations.length > 0 && (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {plan.allocations.map(a => a.broker).join(', ')}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant={plan.activationMode === 'AUTO' ? 'default' : 'outline'} className="text-xs">
                      {plan.activationMode === 'AUTO' ? 'Auto' : 'Manual'}
                    </Badge>
                  </td>
                  <td className="px-3 py-2.5">
                    {testResult?.planId === plan.id ? (
                      <Badge variant="secondary" className="text-xs">
                        {testResult.matchCount} order{testResult.matchCount === 1 ? '' : 's'} matched
                      </Badge>
                    ) : (
                      <Badge variant={plan.enabled ? 'default' : 'secondary'} className="text-xs">
                        {plan.enabled ? 'Enabled' : 'Disabled'}
                      </Badge>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="flex items-center justify-end gap-0.5">
                      <Button variant="ghost" size="icon" className="h-7 w-7" title="Test match" onClick={() => onTestMatch(plan.id)}>
                        <Play className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" title={plan.enabled ? 'Disable' : 'Enable'} onClick={() => onToggleEnabled(plan)}>
                        {plan.enabled ? <PowerOff className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />}
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit" onClick={() => onEdit(plan)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Delete" onClick={() => onDelete(plan.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
