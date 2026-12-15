/** 232：路由级执行速度的纯展示/排序函数（无副作用，便于单测）。 */

import type {
  RouteSpeedDataStatus,
  RouteSpeedRow,
  RouteSpeedSeverity,
} from '../types/route-speed';

export const SEVERITY_RANK: Record<RouteSpeedSeverity, number> = {
  critical: 3,
  warning: 2,
  info: 1,
  healthy: 0,
};

/** warning/critical 计入告警计数；info/healthy 不计。 */
export function isFlagged(row: RouteSpeedRow): boolean {
  return SEVERITY_RANK[row.severity] >= SEVERITY_RANK.warning;
}

export function countFlagged(rows: RouteSpeedRow[]): number {
  return rows.filter(isFlagged).length;
}

export function filterRows(rows: RouteSpeedRow[], flaggedOnly: boolean): RouteSpeedRow[] {
  return flaggedOnly ? rows.filter(isFlagged) : rows;
}

/** 严重度降序 → cap 倍数降序 → |VWAP 偏离| 降序。 */
export function sortRows(rows: RouteSpeedRow[]): RouteSpeedRow[] {
  return [...rows].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (bySeverity !== 0) return bySeverity;
    const byCap = (b.cap_ratio ?? 0) - (a.cap_ratio ?? 0);
    if (byCap !== 0) return byCap;
    return Math.abs(b.vwap_dev_bps ?? 0) - Math.abs(a.vwap_dev_bps ?? 0);
  });
}

export interface RouteSpeedGroup {
  exchange: string;
  rows: RouteSpeedRow[];
  flagged: number;
  severity: RouteSpeedSeverity;
}

/** 按交易所分组：组内按严重度排序；组间最严重在前，其次交易所字母序。 */
export function groupByExchange(rows: RouteSpeedRow[]): RouteSpeedGroup[] {
  const buckets = new Map<string, RouteSpeedRow[]>();
  for (const row of rows) {
    const key = row.exchange.trim() || '(no exchange)';
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  const groups = Array.from(buckets.entries()).map(([exchange, items]) => {
    const sorted = sortRows(items);
    return {
      exchange,
      rows: sorted,
      flagged: countFlagged(sorted),
      severity: sorted.reduce<RouteSpeedSeverity>(
        (worst, row) => (SEVERITY_RANK[row.severity] > SEVERITY_RANK[worst] ? row.severity : worst),
        'healthy',
      ),
    };
  });
  return groups.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      a.exchange.localeCompare(b.exchange),
  );
}

/**
 * 距离交易所收市（`market_close_at`，ISO UTC）的剩余分钟；无收市时刻 → null。
 * 结果下限 0（已收盘不显示负数）；用 asOf 锚定快照时刻，避免客户端时钟偏差。
 */
export function remainingMinutes(
  row: RouteSpeedRow,
  asOf: string,
  nowMs: number,
): number | null {
  if (!row.market_close_at) return null;
  const closeMs = Date.parse(row.market_close_at);
  if (!Number.isFinite(closeMs)) return null;
  const asOfMs = Date.parse(asOf);
  const anchorMs = Number.isFinite(asOfMs) ? Math.max(asOfMs, nowMs) : nowMs;
  return Math.max(0, (closeMs - anchorMs) / 60_000);
}

/** 相对路数量的完成速度：每分钟完成 Qty 的百分比（%/min）。 */
export function speedPctPerMin(row: RouteSpeedRow): number | null {
  if (row.speed_shares_per_min == null || row.amount <= 0) return null;
  return (row.speed_shares_per_min / row.amount) * 100;
}

export function formatSpeedPct(row: RouteSpeedRow): string {
  const value = speedPctPerMin(row);
  return value == null ? '—' : `${value.toFixed(2)}%`;
}

/** 小数（0.052）→ 百分比文本（5.20%）。 */
export function formatPct(value: number | null, digits = 2): string {
  return value == null ? '—' : `${(value * 100).toFixed(digits)}%`;
}

export function formatRatio(value: number | null): string {
  return value == null ? '—' : `${value.toFixed(2)}×`;
}

export function formatSigned(value: number | null, digits = 1): string {
  if (value == null) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;
}

/** 不可得原因汇总；全部可得 → 'ok'。 */
export function dataStatusText(status: RouteSpeedDataStatus): string {
  const reasons: string[] = [];
  if (status.quote === 'no_quote') reasons.push('no quote');
  if (status.quote === 'stale') reasons.push('stale quote');
  if (status.baseline === 'none') reasons.push('no baseline');
  // 首次采样起算时，区间量只覆盖采样后的窗口，不是完整执行区间；必须显式披露。
  if (status.baseline === 'since_first_sample') reasons.push('since first sample (partial window)');
  if (status.window === 'warming_up') reasons.push('warming up');
  // 有行情和基线却拿不到区间量，说明累计量字段缺失；与「无行情」区分。
  if (status.quote === 'ok' && status.baseline !== 'none' && status.volume === 'missing') {
    reasons.push('no interval volume');
  }
  if (status.vwap === 'stale') reasons.push('stale vwap');
  if (status.vwap === 'missing') reasons.push('no vwap');
  if (status.volume === 'stale') reasons.push('stale volume');
  if (status.cap === 'missing') reasons.push('no cap');
  if (status.schedule === 'missing') reasons.push('no schedule');
  return reasons.length ? reasons.join(' · ') : 'ok';
}
