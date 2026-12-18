import { fmtNumber } from '@shared/lib/format-utils';

export function formatNumber(value: number | null, decimals = 1, suffix = ''): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${fmtNumber(value, { digits: decimals, grouped: false })}${suffix}`;
}
