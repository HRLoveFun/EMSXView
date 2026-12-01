import { useState, useEffect, useCallback } from 'react';
import { apiService } from '@execution/services/execution-api';
import type { RoutePlan } from '@execution/types';
import { RoutePlanList } from './route-plan/route-plan-list';
import { RoutePlanDialog } from './route-plan/route-plan-dialog';

export { RoutePlanDialog } from './route-plan/route-plan-dialog';

// ============================================================================
// Route Plan Manager
// ============================================================================

export function RoutePlanManager() {
  const [plans, setPlans] = useState<RoutePlan[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [editPlan, setEditPlan] = useState<RoutePlan | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [testResult, setTestResult] = useState<{ planId: number; matchCount: number } | null>(null);

  const loadPlans = useCallback(async () => {
    // setState 全部放在 await 之后（异步），避免 effect 内同步 setState
    const result = await apiService.listRoutePlans();
    if (result.success && result.data) {
      setPlans(result.data);
      setError('');
    } else {
      setError(result.error || 'Failed to load route plans');
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    // 在微任务中触发加载，避免 effect 同步路径调用含 setState 的函数
    queueMicrotask(() => { void loadPlans(); });
  }, [loadPlans]);

  const handleToggleEnabled = async (plan: RoutePlan) => {
    await apiService.updateRoutePlan(plan.id, { enabled: !plan.enabled });
    loadPlans();
  };

  const handleDelete = async (planId: number) => {
    if (!confirm('Are you sure you want to delete this route plan?')) return;
    await apiService.deleteRoutePlan(planId);
    loadPlans();
  };

  const handleTestMatch = async (planId: number) => {
    const result = await apiService.testMatchRoutePlan(planId);
    if (result.success && result.data) {
      setTestResult({ planId, matchCount: result.data.matchCount });
      setTimeout(() => setTestResult(null), 5000);
    }
  };

  return (
    <div className="space-y-4">
      <RoutePlanList
        isLoading={isLoading}
        error={error}
        plans={plans}
        testResult={testResult}
        onNew={() => { setEditPlan(null); setIsDialogOpen(true); }}
        onEdit={(plan) => { setEditPlan(plan); setIsDialogOpen(true); }}
        onToggleEnabled={handleToggleEnabled}
        onDelete={handleDelete}
        onTestMatch={handleTestMatch}
      />

      {/* key: 打开 / 切换编辑目标时重挂载 → 表单回到该目标的值（新建则为默认值） */}
      <RoutePlanDialog
        key={`${editPlan?.id ?? 'new'}:${isDialogOpen}`}
        open={isDialogOpen}
        onOpenChange={setIsDialogOpen}
        editPlan={editPlan}
        onSaved={loadPlans}
      />
    </div>
  );
}
