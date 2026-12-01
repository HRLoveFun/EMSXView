import { useEffect, useState } from 'react';
import { loadCostViewExportState, saveCostViewExportState } from '../lib/storage';
import type { CostViewExportState } from '../types';

/** CostView 导出UI态：执行中/弹窗开关/上次导出结果（并持久化上次结果）。 */
export function useCostViewExport() {
  const [isExporting, setIsExporting] = useState(false);
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [exportState, setExportState] = useState<CostViewExportState>(() => loadCostViewExportState());

  useEffect(() => {
    saveCostViewExportState(exportState);
  }, [exportState]);

  return {
    isExporting,
    setIsExporting,
    isExportDialogOpen,
    setIsExportDialogOpen,
    exportState,
    setExportState,
  };
}
