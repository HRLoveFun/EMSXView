/** Modify Route 表单的常量、类型与纯展示工具（无 React state）。 */

export interface OrderTypeOption { value: string; label: string; needsLimit: boolean; needsStop: boolean }
export interface TifOption { value: string; label: string }

export interface DiffEntry {
  label: string;
  from: string;
  to: string;
}

// Minimal safety fallback used only if the reference endpoint is unreachable.
// The canonical list is served by the backend.
export const FALLBACK_ORDER_TYPES: OrderTypeOption[] = [
  { value: 'MKT', label: 'MKT', needsLimit: false, needsStop: false },
  { value: 'LMT', label: 'LMT', needsLimit: true, needsStop: false },
  { value: 'STP', label: 'STP', needsLimit: false, needsStop: true },
  { value: 'STOP_LIMIT', label: 'STOP_LIMIT', needsLimit: true, needsStop: true },
];

export const FALLBACK_TIF: TifOption[] = [
  { value: 'DAY', label: 'DAY' },
  { value: 'GTC', label: 'GTC' },
  { value: 'IOC', label: 'IOC' },
  { value: 'FOK', label: 'FOK' },
  { value: 'GTD', label: 'GTD' },
];

/** Find a VWAP-like strategy in a broker's strategy list, if any. Match logic
 *  matches `BatchRouteOrderDialog::defaultStrategyFor` so user-facing
 *  recommendations stay consistent across dialogs. */
export function findVwapStrategy(strategies: string[]): string | null {
  if (strategies.length === 0) return null;
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const exact = strategies.find(s => norm(s) === 'VWAP');
  if (exact) return exact;
  const variant = strategies.find(s => {
    const n = norm(s);
    return n.startsWith('VWAP') && !n.includes('TWAP');
  });
  return variant ?? null;
}

export const displayValue = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
};

/** Returns the amber highlight class when dirty, otherwise empty.
 *  Includes a thick left border + ring + bold text so the change is
 *  perceivable in dark mode and to colour-blind users — the previous
 *  pale-amber-50 background was nearly invisible on dark themes. */
export const dirtyClass = (dirty: boolean): string =>
  dirty
    ? 'border-l-4 border-l-amber-500 ring-1 ring-amber-500/60 bg-amber-100 dark:bg-amber-900/50 text-amber-950 dark:text-amber-50 font-semibold'
    : '';
