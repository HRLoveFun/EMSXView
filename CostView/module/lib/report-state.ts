import { getHighestOrderSeverity } from './thresholds';
import type { CostViewConfig, TcaReport } from '../types';

/** 客户端分页/异常过滤只关心这两个字段（统一筛选态的最小子集）。 */
export interface ClientFilterSlice {
  warningOnly: boolean;
  limit: number;
}

export function applyCostViewClientFilters(
  report: TcaReport,
  config: CostViewConfig,
  form: ClientFilterSlice,
): TcaReport {
  if (!form.warningOnly) return report;

  const orders = report.orders.filter((order) => {
    const severity = getHighestOrderSeverity(order, config);
    return severity === 'warning' || severity === 'critical';
  });

  return {
    ...report,
    orders,
    total_orders: orders.length,
    offset: 0,
    filters: {
      ...report.filters,
      offset: 0,
    },
  };
}

function paginateCostViewReport(
  report: TcaReport,
  limit: number,
  offset: number,
): TcaReport {
  const normalizedLimit = Math.max(1, limit);
  const totalOrders = report.total_orders;
  const lastPageOffset = totalOrders > 0
    ? Math.max(0, (Math.ceil(totalOrders / normalizedLimit) - 1) * normalizedLimit)
    : 0;
  const normalizedOffset = Math.min(Math.max(0, offset), lastPageOffset);

  return {
    ...report,
    orders: report.orders.slice(normalizedOffset, normalizedOffset + normalizedLimit),
    offset: normalizedOffset,
    limit: normalizedLimit,
    filters: {
      ...report.filters,
      offset: normalizedOffset,
      limit: normalizedLimit,
    },
  };
}

export function buildWarningOnlyPage(
  fullReport: TcaReport,
  config: CostViewConfig,
  form: ClientFilterSlice,
  offset: number,
): TcaReport {
  const filteredReport = applyCostViewClientFilters(fullReport, config, form);
  return paginateCostViewReport(filteredReport, form.limit, offset);
}
