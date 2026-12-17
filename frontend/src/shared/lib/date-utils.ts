/**
 * 共享日期/时间展示与转换工具（跨模块统一本地时区口径）。
 */

/** 本地时区的 YYYY-MM-DD（`toISOString()` 按 UTC 截断，非 UTC 时区会错一天）。 */
export function toLocalDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 本地 YYYYMMDD（后端紧凑日期参数）。 */
export function toCompactDateString(date: Date): string {
  return toLocalDateString(date).replaceAll('-', '');
}

/** 本地「今天」（YYYY-MM-DD）。 */
export function localToday(): string {
  return toLocalDateString(new Date());
}

/** 后端 YYYYMMDD → date input 可用的 YYYY-MM-DD；非法输入返回空串。 */
export function toDateInputValue(value: string | undefined | null): string {
  if (!value || !/^\d{8}$/.test(value)) return '';
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

/** date input YYYY-MM-DD → 后端 YYYYMMDD；空串/非法输入返回 undefined。 */
export function toCompactDate(value: string | undefined | null): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  return value.replaceAll('-', '');
}

/**
 * 交易日统一展示：`YYYYMMDD` / ISO 时间戳 → `YYYY-MM-DD`，其余原样返回。
 * 缺失值返回占位符 `—`。
 */
export function formatTradeDate(value: string | null | undefined): string {
  if (!value) return '—';
  if (/^\d{8}$/.test(value)) {
    return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return value;
}

/** 短日期时间（如 Oct 27, 10:00）；ExecutionView 表格共用。 */
export function formatShortDateTime(value: string): string {
  const date = new Date(value);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 时间戳/ISO 字符串 → 本地 HH:mm:ss；非法值返回占位符。 */
export function formatLocalTime(value: number | string | null): string {
  if (value === null || value === '') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString();
}

/** 图表时间戳（`YYYY-MM-DD HH:mm:ss`）→ `HH:mm`；无时间部分原样返回。 */
export function formatChartTime(ts: string): string {
  const parts = ts.split(' ');
  return parts[1]?.slice(0, 5) ?? ts;
}
