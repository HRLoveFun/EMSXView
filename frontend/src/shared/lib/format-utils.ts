/**
 * Shared formatting utilities for financial data display.
 * Centralised to avoid duplication across table/monitor components.
 */

// ─── Number formatting ──────────────────────────────────────────────────────

/** Format a number with locale-aware decimal places. Returns '—' for nullish. */
export function fmtNum(v: number | null | undefined, decimals = 2): string {
  if (v == null) return '—';
  return v.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Format an integer with locale-aware grouping. Returns '—' for nullish. */
export function fmtInt(v: number | null | undefined): string {
  if (v == null) return '—';
  return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

/** Format a dollar value with auto-scaling (K/M). Returns '—' for nullish. */
export function fmtDollar(v: number | null | undefined): string {
  if (v == null) return '—';
  if (Math.abs(v) >= 1_000_000) return '$' + (v / 1_000_000).toFixed(2) + 'M';
  if (Math.abs(v) >= 1_000) return '$' + (v / 1_000).toFixed(1) + 'K';
  return '$' + v.toFixed(2);
}

/** Alias for fmtNum — used in table components that named it `formatNumber`. */
export const formatNumber = fmtNum;

/** Format an integer, returning '—' for nullish or zero. */
export function formatInt(v: number | null | undefined): string {
  if (v == null || v === 0) return '—';
  return v.toLocaleString('en-US');
}

export interface NumberFormatOptions {
  /** 同时设置 min/max 小数位（固定小数位） */
  digits?: number;
  minDigits?: number;
  maxDigits?: number;
  locale?: string;
  /** 是否启用千分位分组（默认 true；沿用旧 toFixed 无分组语义的调用方显式传 false） */
  grouped?: boolean;
  fallback?: string;
}

/**
 * 参数化数字格式化（跨模块共用）。
 * 默认最多 2 位小数（不补尾零）；传 digits 时固定小数位；null/NaN/Infinity 返回 fallback。
 */
export function fmtNumber(
  value: number | null | undefined,
  options: NumberFormatOptions = {},
): string {
  const fallback = options.fallback ?? '—';
  if (value == null || !Number.isFinite(value)) return fallback;
  const maxDigits = options.maxDigits ?? options.digits ?? 2;
  const minDigits = options.minDigits ?? options.digits ?? 0;
  return value.toLocaleString(options.locale ?? 'en-US', {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
    useGrouping: options.grouped ?? true,
  });
}

export interface PercentFormatOptions {
  digits?: number;
  /** 正数带 + 前缀 */
  signed?: boolean;
  /** 入参缩放：1（已是百分数）或 100（0-1 小数） */
  scale?: number;
  /** 是否使用千分位（toLocaleString） */
  grouped?: boolean;
  suffix?: string;
  fallback?: string;
}

/** 参数化百分比格式化：支持 0-1 小数/0-100 百分数、符号、千分位。 */
export function fmtPercent(
  value: number | null | undefined,
  options: PercentFormatOptions = {},
): string {
  const fallback = options.fallback ?? '—';
  if (value == null || !Number.isFinite(value)) return fallback;
  const digits = options.digits ?? 1;
  const scaled = value * (options.scale ?? 1);
  const text = options.grouped
    ? scaled.toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
    : scaled.toFixed(digits);
  const sign = options.signed && scaled > 0 ? '+' : '';
  return `${sign}${text}${options.suffix ?? '%'}`;
}

export interface CompactFormatOptions {
  /** 'scaled'：K/M/B 固定小数位（CostView）；'intl'：Intl compact（MarketView） */
  mode?: 'scaled' | 'intl';
  /** 正数带 + 前缀（'scaled' 模式） */
  signed?: boolean;
  /** 忽略正负号（只输出幅度） */
  absolute?: boolean;
  /** 是否启用 B（十亿）档位，默认 true；false 时 >=1e9 继续以 M 表示 */
  allowBillions?: boolean;
  fallback?: string;
}

/** 参数化紧凑数值（K/M/B 或 Intl compact）。 */
export function fmtCompact(
  value: number | null | undefined,
  options: CompactFormatOptions = {},
): string {
  const fallback = options.fallback ?? '—';
  if (value == null || !Number.isFinite(value)) return fallback;
  if (options.mode === 'intl') {
    const text = new Intl.NumberFormat('en-US', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value);
    return `${options.signed && value > 0 ? '+' : ''}${text}`;
  }
  const abs = Math.abs(value);
  const sign = options.absolute
    ? ''
    : value < 0 ? '-' : (options.signed && value > 0 ? '+' : '');
  if (options.allowBillions !== false && abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
}

export interface SignedNumberFormatOptions {
  digits?: number;
  suffix?: string;
  fallback?: string;
}

/** 带符号定点小数（bPS 等）：正值显式 +，负值保留 -。 */
export function fmtSignedNumber(
  value: number | null | undefined,
  options: SignedNumberFormatOptions = {},
): string {
  const fallback = options.fallback ?? '—';
  if (value == null || !Number.isFinite(value)) return fallback;
  const digits = options.digits ?? 1;
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(digits)}${options.suffix ?? ''}`;
}

export interface DurationFormatOptions {
  /** 'short'：1.5m / 2.0h；'clock'：90s → 1m30s */
  style?: 'short' | 'clock';
  fallback?: string;
}

/** 秒 → 历时文案。 */
export function fmtDuration(
  seconds: number | null | undefined,
  options: DurationFormatOptions = {},
): string {
  const fallback = options.fallback ?? '—';
  if (seconds == null || !Number.isFinite(seconds)) return fallback;
  if (options.style === 'clock') {
    if (seconds < 60) return `${seconds.toFixed(0)}s`;
    const min = Math.floor(seconds / 60);
    const sec = Math.round(seconds % 60);
    return `${min}m${sec}s`;
  }
  if (seconds >= 3600) return `${(seconds / 3600).toFixed(1)}h`;
  if (seconds >= 60) return `${(seconds / 60).toFixed(1)}m`;
  return `${seconds.toFixed(0)}s`;
}

// ─── Side class ──────────────────────────────────────────────────────────────

/** Return the CSS class for a BUY/SELL side indicator. */
export function getSideClass(side: string): string {
  return side === 'BUY' ? 'side-buy' : side === 'SELL' ? 'side-sell' : '';
}

export const CHART_TOOLTIP_STYLE = {
  backgroundColor: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  fontSize: 11,
};

/** Convert Recharts tooltip value to number (array values take first element). */
export function chartNumericValue(value: unknown): number {
  if (typeof value === 'number') return value;
  if (Array.isArray(value)) return Number(value[0]);
  return Number(value);
}
