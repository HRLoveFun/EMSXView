export function formatNumber(value: number | null, decimals = 1, suffix = ''): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(decimals)}${suffix}`;
}
