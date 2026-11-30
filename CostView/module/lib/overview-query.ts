import type { CostViewFilterFormState, TcaReport } from '../types';

/** 后端回写的 ``YYYYMMDD`` → ``YYYY-MM-DD``；非 8 位数字返回 null。 */
export function formatYmd(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{8}$/.test(value)) return null;
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

/**
 * 当前实际生效的查询条件：后端解析后的日期 + 前端筛选。
 *
 * Overview 的初始查询复用 localStorage 里持久化的 Analysis 筛选；用户上一次
 * 输入的日期/券商/标的会一直生效。此前 0 结果只显示「未命中任何路由」，
 * 不展示生效条件，用户无法判断是数据问题还是筛选问题。
 */
export function describeActiveQuery(
  form: CostViewFilterFormState,
  report: TcaReport | null,
): string[] {
  const parts: string[] = [];
  const start = formatYmd(report?.filters?.start_date);
  const end = formatYmd(report?.filters?.end_date);
  if (start || end) parts.push(`日期 ${start ?? '…'} ~ ${end ?? '…'}`);
  const orderCount = form.orderIds.split(/[\n,]+/).filter((segment) => segment.trim()).length;
  if (orderCount) parts.push(`订单号 ${orderCount} 个`);
  if (form.algo) parts.push(`算法 ${form.algo}`);
  if (form.broker.trim()) parts.push(`券商 ${form.broker.trim()}`);
  if (form.symbol.trim()) parts.push(`标的 ${form.symbol.trim()}`);
  if (form.warningOnly) parts.push('仅看告警订单');
  return parts;
}
