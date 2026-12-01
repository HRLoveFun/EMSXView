import type { CancelRouteRequest, ModifyRouteRequest, Route } from '@execution/types';
import { CancelRouteDialog } from '@execution/components/cancel-route-dialog';
import { UnifiedModifyRouteDialog } from '@execution/components/unified-modify-route-dialog';
import { RateDiagnosticDialog } from '@execution/components/rate-diagnostic-dialog';
import { BatchCancelDialog, BatchModifyDialog } from '@execution/components/batch-operation-dialogs';

interface RouteDialogsProps {
  hasModifyCapability: boolean;
  selectedRoute: Route | null;
  isCancelDialogOpen: boolean;
  onCancelDialogOpenChange: (open: boolean) => void;
  onCancel: (route: Route) => Promise<void>;
  isModifyDialogOpen: boolean;
  onModifyDialogOpenChange: (open: boolean) => void;
  onModifyRoute?: (request: ModifyRouteRequest) => Promise<void>;
  markReplacing: (routeId: string) => void;
  onRefresh?: () => Promise<void>;
  isRateDiagnosticOpen: boolean;
  onRateDiagnosticOpenChange: (open: boolean) => void;
  filteredRoutes: Route[];
  selectedRouteIds: Set<string>;
  isBatchCancelOpen: boolean;
  onBatchCancelOpenChange: (open: boolean) => void;
  isBatchModifyOpen: boolean;
  onBatchModifyOpenChange: (open: boolean) => void;
  onCancelRoute?: (request: CancelRouteRequest) => Promise<void>;
  clearSelection: () => void;
}

export function RouteDialogs({
  hasModifyCapability, selectedRoute, isCancelDialogOpen, onCancelDialogOpenChange, onCancel,
  isModifyDialogOpen, onModifyDialogOpenChange, onModifyRoute, markReplacing, onRefresh,
  isRateDiagnosticOpen, onRateDiagnosticOpenChange,
  filteredRoutes, selectedRouteIds, isBatchCancelOpen, onBatchCancelOpenChange,
  isBatchModifyOpen, onBatchModifyOpenChange, onCancelRoute, clearSelection,
}: RouteDialogsProps) {
  return (
    <>
      {hasModifyCapability && (
        <>
          <CancelRouteDialog
            route={selectedRoute}
            open={isCancelDialogOpen}
            onOpenChange={onCancelDialogOpenChange}
            onConfirm={onCancel}
          />
          {/* key: 打开 / 切换路由时重挂载 → 修改表单回到该路由的原值 */}
          <UnifiedModifyRouteDialog
            key={`${selectedRoute?.id ?? 'none'}:${isModifyDialogOpen}`}
            route={selectedRoute}
            open={isModifyDialogOpen}
            onOpenChange={onModifyDialogOpenChange}
            onSubmit={async (req) => {
              if (!onModifyRoute) return;
              await onModifyRoute(req);
              if (selectedRoute) markReplacing(selectedRoute.id);
              if (onRefresh) await onRefresh();
            }}
          />
        </>
      )}
      <RateDiagnosticDialog open={isRateDiagnosticOpen} onOpenChange={onRateDiagnosticOpenChange} />

      {hasModifyCapability && (
        <>
          <BatchCancelDialog
            routes={filteredRoutes.filter(r => selectedRouteIds.has(r.id))}
            open={isBatchCancelOpen}
            onOpenChange={onBatchCancelOpenChange}
            onSubmit={async (req) => { if (onCancelRoute) await onCancelRoute(req); }}
            onEachSubmitted={(r) => markReplacing(r.id)}
            onComplete={async () => { clearSelection(); if (onRefresh) await onRefresh(); }}
          />
          <BatchModifyDialog
            routes={filteredRoutes.filter(r => selectedRouteIds.has(r.id))}
            open={isBatchModifyOpen}
            onOpenChange={onBatchModifyOpenChange}
            onEachSubmitted={(r) => markReplacing(r.id)}
            onComplete={async () => { clearSelection(); if (onRefresh) await onRefresh(); }}
          />
        </>
      )}
    </>
  );
}
