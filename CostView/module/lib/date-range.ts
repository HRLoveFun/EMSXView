/**
 * 自定义日期区间的纯函数工具：本地日期换算、默认区间与落库前归一化。
 *
 * 只在「自定义」期间下使用；其余预设（当天 / 上周 / 上月…）由后端按市场本地日解析，
 * 前端不重复实现交易日历。
 */

/** 本地时区的 YYYY-MM-DD（`toISOString()` 按 UTC 截断，非 UTC 时区会错一天）。 */
export function toLocalDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 本地「今天」（YYYY-MM-DD）：自定义区间的可选上界。 */
export function localToday(): string {
  return toLocalDateString(new Date());
}

export interface CostViewDateRange {
  startDate: string;
  endDate: string;
}

/** 首次切到「自定义」时给出的默认区间长度（含今天）。 */
export const DEFAULT_CUSTOM_RANGE_DAYS = 7;

function shiftDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  return toLocalDateString(new Date(year, month - 1, day + days));
}

/** 默认自定义区间：截止今天、共 7 天，切到「自定义」即刻处于可查询状态。 */
export function defaultCustomRange(today: string): CostViewDateRange {
  return {
    startDate: shiftDays(today, -(DEFAULT_CUSTOM_RANGE_DAYS - 1)),
    endDate: today,
  };
}

/** 区间是否成对且有序：两端齐全，且起始不晚于截止。 */
export function isCompleteRange(range: CostViewDateRange): boolean {
  return Boolean(range.startDate && range.endDate) && range.startDate <= range.endDate;
}

/**
 * 自定义区间归一化（落库前唯一判定）：
 * - 任一端晚于上界（今天）时截到今天，避免后端对未来日期返回 422；
 * - 起止倒置时以「刚改动的一端」为准，把另一端收敛到同一天。
 */
export function normalizeCustomRange(
  current: CostViewDateRange,
  patch: Partial<CostViewDateRange>,
  today: string,
): CostViewDateRange {
  const next = { ...current, ...patch };
  const startDate = next.startDate && next.startDate > today ? today : next.startDate;
  const endDate = next.endDate && next.endDate > today ? today : next.endDate;
  if (startDate && endDate && startDate > endDate) {
    const anchor = patch.startDate !== undefined ? startDate : endDate;
    return { startDate: anchor, endDate: anchor };
  }
  return { startDate, endDate };
}
