import { useState } from 'react';
import type { TcaOrderReport } from '../services/api';
import type { TcaReport, TcaRouteSummary } from '../types';

type CostViewMode = 'routes' | 'orders';

/** CostView 分析工作区的数据态：报表、分页全量结果、选择与加载/错误。 */
export function useCostViewWorkspace() {
  const [report, setReport] = useState<TcaReport | null>(null);
  const [orderReport, setOrderReport] = useState<TcaOrderReport | null>(null);
  const [viewMode, setViewMode] = useState<CostViewMode>('routes');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedRoute, setSelectedRoute] = useState<TcaRouteSummary | null>(null);
  const [fullResultReport, setFullResultReport] = useState<TcaReport | null>(null);

  return {
    report,
    setReport,
    orderReport,
    setOrderReport,
    viewMode,
    setViewMode,
    error,
    setError,
    isLoading,
    setIsLoading,
    selectedRoute,
    setSelectedRoute,
    fullResultReport,
    setFullResultReport,
  };
}
