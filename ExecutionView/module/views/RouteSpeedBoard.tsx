/**
 * 232：路由级实时执行速度面板（VWAP 族）。
 *
 * 只消费后端快照；不可得指标显示 — 并在 Data 列标注原因。
 */

import { Fragment, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { fmtInt, fmtNum } from '@shared/lib/format-utils';
import { HEALTH_PALETTE, HEALTH_RANK } from '@execution/lib/health-palette';
import {
  dataStatusText,
  filterRows,
  formatPct,
  formatRatio,
  formatSigned,
  groupByExchange,
  sortRows,
} from '@execution/lib/route-speed';
import type { RouteSpeedRow, RouteSpeedSnapshot } from '@execution/types';

const TOTAL_COLS = 26;

interface RouteSpeedBoardProps {
  snapshot?: RouteSpeedSnapshot;
  isLoading: boolean;
  error: Error | null;
  onRefresh: () => void;
}

function tone(value: number | null, warn: number, critical: number): string {
  if (value == null) return 'text-muted-foreground';
  if (value >= critical) return 'text-red-600 font-semibold';
  if (value >= warn) return 'text-amber-600 font-medium';
  return '';
}

function Row({ row }: { row: RouteSpeedRow }) {
  const palette = HEALTH_PALETTE[row.severity];
  const rowTint = HEALTH_RANK[row.severity] >= HEALTH_RANK.warning ? palette.rowClass : '';
  return (
    <tr className={`border-b border-border/50 hover:bg-muted/30 transition-colors ${rowTint}`}>
      <td className="w-1 p-0">
        <div className={`h-full min-h-[22px] w-1 ${palette.stripClass}`} aria-label={`Health: ${palette.label}`} />
      </td>
      <td className="px-2 py-1.5 font-mono text-xs">{row.sequence ?? ''}</td>
      <td className="px-2 py-1.5 font-mono text-xs">{row.route_id ?? ''}</td>
      <td className="px-2 py-1.5 font-mono font-medium whitespace-nowrap">{row.ticker}</td>
      <td className={`px-2 py-1.5 font-medium ${row.side === 'BUY' ? 'text-green-600' : 'text-red-600'}`}>{row.side}</td>
      <td className="px-2 py-1.5">{row.broker}</td>
      <td className="px-2 py-1.5 text-xs">{row.strategy_type || row.algo_family}</td>
      <td className="px-2 py-1.5 text-xs">{row.status}</td>
      <td className="px-2 py-1.5 text-right font-mono">{fmtInt(row.amount)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{fmtInt(row.filled)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{row.fill_pct == null ? '—' : `${row.fill_pct.toFixed(1)}%`}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{fmtNum(row.route_elapsed_min, 1)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{fmtNum(row.speed_shares_per_min, 0)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{fmtNum(row.planned_speed_shares_per_min, 0)}</td>
      <td className={`px-2 py-1.5 text-right font-mono ${tone(row.speed_ratio, 2, 3)}`}>{formatRatio(row.speed_ratio)}</td>
      <td className={`px-2 py-1.5 text-right font-mono ${tone(row.ahead_pp, 20, 35)}`}>{formatSigned(row.ahead_pp)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{formatPct(row.interval_participation)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{fmtInt(row.interval_volume)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{formatPct(row.vol_cap)}</td>
      <td className={`px-2 py-1.5 text-right font-mono ${tone(row.cap_ratio, 1, 1.25)}`}>{formatRatio(row.cap_ratio)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{fmtNum(row.interval_vwap, 4)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{fmtNum(row.avg_price, 4)}</td>
      <td className={`px-2 py-1.5 text-right font-mono ${tone(row.vwap_dev_bps, 10, 25)}`}>{formatSigned(row.vwap_dev_bps)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{formatPct(row.last_fill_ratio)}</td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap gap-1">
          {row.flags.map(flag => (
            <span
              key={flag.code}
              title={flag.evidence}
              className={`inline-block rounded px-1.5 py-0 text-[10px] leading-4 font-medium ${
                flag.severity === 'critical'
                  ? 'bg-red-500/15 text-red-700 border border-red-500/40'
                  : 'bg-amber-500/15 text-amber-700 border border-amber-500/40'
              }`}
            >
              {flag.code}
            </span>
          ))}
          {row.flags.length === 0 && <span className="text-[10px] text-muted-foreground/60">—</span>}
        </div>
      </td>
      <td className="px-2 py-1.5 text-[10px] text-muted-foreground whitespace-nowrap">
        {dataStatusText(row.data_status)}
      </td>
    </tr>
  );
}

const HEADERS: Array<[string, string]> = [
  ['Order#', 'text-left'], ['Route#', 'text-left'], ['Ticker', 'text-left'], ['Side', 'text-left'],
  ['Broker', 'text-left'], ['Algo', 'text-left'], ['Status', 'text-left'], ['Qty', 'text-right'],
  ['Filled', 'text-right'], ['Fill%', 'text-right'], ['Elapsed', 'text-right'], ['Speed', 'text-right'],
  ['Plan', 'text-right'], ['Speed×', 'text-right'], ['Ahead pp', 'text-right'], ['Ivl Fill%', 'text-right'],
  ['Ivl Vol', 'text-right'], ['Vol Cap', 'text-right'], ['Cap×', 'text-right'], ['Ivl VWAP', 'text-right'],
  ['Avg Px', 'text-right'], ['Dev bps', 'text-right'], ['Last Fill%', 'text-right'], ['Flags', 'text-left'],
  ['Data', 'text-left'],
];

export function RouteSpeedBoard({ snapshot, isLoading, error, onRefresh }: RouteSpeedBoardProps) {
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [collapsedExchanges, setCollapsedExchanges] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    if (!snapshot) return [];
    return sortRows(filterRows(snapshot.routes, flaggedOnly));
  }, [snapshot, flaggedOnly]);
  const groups = useMemo(() => groupByExchange(rows), [rows]);

  const toggleExchange = (exchange: string) => {
    setCollapsedExchanges(prev => {
      const next = new Set(prev);
      if (next.has(exchange)) next.delete(exchange);
      else next.add(exchange);
      return next;
    });
  };

  const summary = snapshot?.summary;
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">Route Speed</span>
          <Badge variant="secondary" className="text-xs">VWAP family</Badge>
          <span className="text-[10px] text-muted-foreground">Grouped by exchange</span>
          {summary && (
            <span className="text-[11px] text-muted-foreground">
              {summary.evaluated} evaluated · {summary.flagged} flagged
              {summary.unavailable > 0 ? ` · ${summary.unavailable} n/a` : ''}
              {snapshot ? ` · as of ${snapshot.as_of}` : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={flaggedOnly}
              onChange={event => setFlaggedOnly(event.target.checked)}
            />
            Only flagged
          </label>
          <button
            type="button"
            onClick={onRefresh}
            className="flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="border-b border-red-500/30 bg-red-500/5 px-3 py-1.5 text-[11px] text-red-700">
          Route speed refresh failed: {error.message}
        </div>
      )}

      {/* 原生滚动容器：高度随路由数自适应，超过视口上限才出现双向滚动条。
          Radix ScrollArea 的 viewport 依赖确定高度，max-h 下不会滚动。 */}
      <div className="max-h-[calc(100vh-300px)] overflow-auto overscroll-contain">
        <table className="w-full min-w-max text-xs">
          <thead className="sticky top-0 z-10 border-b border-border bg-card">
            <tr>
              <th className="w-1 p-0" aria-label="Health" />
              {HEADERS.map(([label, align]) => (
                <th
                  key={label}
                  className={`px-2 py-1.5 ${align} text-[11px] font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr><td colSpan={TOTAL_COLS} className="py-8 text-center text-muted-foreground">Loading…</td></tr>
            )}
            {!isLoading && rows.length === 0 && (
              <tr>
                <td colSpan={TOTAL_COLS} className="py-8 text-center text-muted-foreground">
                  {snapshot && snapshot.routes.length > 0
                    ? `No flagged VWAP routes — ${snapshot.routes.length} evaluated; uncheck "Only flagged" to see all`
                    : flaggedOnly
                      ? 'No flagged VWAP routes'
                      : 'No active VWAP routes'}
                </td>
              </tr>
            )}
            {groups.map(group => {
              const isCollapsed = collapsedExchanges.has(group.exchange);
              const groupColor =
                group.severity === 'critical'
                  ? 'text-red-600'
                  : group.severity === 'warning'
                    ? 'text-amber-600'
                    : 'text-muted-foreground';
              return (
                <Fragment key={group.exchange}>
                  <tr
                    className="cursor-pointer select-none bg-muted/40 hover:bg-muted/60 transition-colors"
                    onClick={() => toggleExchange(group.exchange)}
                    aria-expanded={!isCollapsed}
                  >
                    <td colSpan={TOTAL_COLS} className="px-3 py-1">
                      <div className="flex items-center gap-2">
                        {isCollapsed
                          ? <ChevronRight className="h-3 w-3 text-muted-foreground" />
                          : <ChevronDown className="h-3 w-3 text-muted-foreground" />}
                        <span className={`font-semibold text-xs ${groupColor}`}>{group.exchange}</span>
                        <span className="text-[10px] text-muted-foreground/60">({group.rows.length})</span>
                        {group.flagged > 0 && (
                          <span className="rounded bg-red-500/10 px-1.5 text-[10px] font-medium text-red-600">
                            {group.flagged} flagged
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                  {!isCollapsed && group.rows.map(row => <Row key={row.route_key} row={row} />)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {snapshot && (
        <div className="border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground">
          thresholds {snapshot.thresholds.version} · participation cap× ≥{' '}
          {snapshot.thresholds.participation_warn_ratio} warn / {snapshot.thresholds.participation_critical_ratio} critical ·
          speed× ≥ {snapshot.thresholds.speed_warn_ratio} / {snapshot.thresholds.speed_critical_ratio} ·
          VWAP dev ≥ {snapshot.thresholds.vwap_dev_warn_bps} / {snapshot.thresholds.vwap_dev_critical_bps} bps
          {' '}· Ivl Fill% = route fills ÷ interval market volume
        </div>
      )}
    </div>
  );
}
