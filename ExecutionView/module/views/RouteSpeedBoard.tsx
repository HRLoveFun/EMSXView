/**
 * 232：路由级实时执行速度面板（全部活跃且 filled>0 路由，不限算法族）。
 *
 * 只消费后端快照；不可得指标显示 — 并在 Data 列标注原因。
 */

import { Fragment, useEffect, useMemo, useState } from 'react';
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
  formatSpeedPct,
  groupByExchange,
  remainingMinutes,
  sortRows,
} from '@execution/lib/route-speed';
import type { RouteSpeedRow, RouteSpeedSnapshot } from '@execution/types';

const TOTAL_COLS = 24;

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

function Row({ row, asOf, nowMs }: { row: RouteSpeedRow; asOf: string; nowMs: number }) {
  const palette = HEALTH_PALETTE[row.severity];
  const rowTint = HEALTH_RANK[row.severity] >= HEALTH_RANK.warning ? palette.rowClass : '';
  const remaining = remainingMinutes(row, asOf, nowMs);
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
      <td
        className="px-2 py-1.5 text-right font-mono text-muted-foreground"
        title="Minutes until exchange market close; 0 after close; — when exchange/close unavailable"
      >
        {remaining == null ? '—' : remaining.toFixed(1)}
      </td>
      <td
        className="px-2 py-1.5 text-right font-mono"
        title={`Speed ${fmtNum(row.speed_shares_per_min, 0)} sh/min ÷ Qty ${fmtInt(row.amount)} × 100 = ${formatSpeedPct(row)} per min`}
      >
        {formatSpeedPct(row)}
      </td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{fmtInt(row.interval_volume)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{formatPct(row.interval_participation)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{formatPct(row.vol_cap)}</td>
      <td className={`px-2 py-1.5 text-right font-mono ${tone(row.cap_ratio, 1, 1.25)}`}>{formatRatio(row.cap_ratio)}</td>
      <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{fmtNum(row.interval_vwap, 4)}</td>
      <td className="px-2 py-1.5 text-right font-mono">{fmtNum(row.avg_price, 4)}</td>
      <td
        className={`px-2 py-1.5 text-right font-mono ${
          row.data_status.deviation === 'ok'
            ? tone(row.vwap_dev_bps == null ? null : -row.vwap_dev_bps, 10, 25)
            : 'text-muted-foreground'
        }`}
        title={
          row.data_status.deviation === 'partial'
            ? 'Partial window: Avg Px covers the full route, Ivl VWAP only since first sample'
            : '(Avg Px − Ivl VWAP) × sign × Filled; sign: BUY=-1, SELL=+1; + = favorable, − = adverse'
        }
      >
        {formatSigned(row.vwap_dev, 2)}
      </td>
      <td
        className={`px-2 py-1.5 text-right font-mono ${
          row.data_status.deviation === 'ok'
            ? tone(row.vwap_dev_bps == null ? null : -row.vwap_dev_bps, 10, 25)
            : 'text-muted-foreground'
        }`}
        title={
          row.data_status.deviation === 'partial'
            ? 'Partial window: Avg Px covers the full route, Ivl VWAP only since first sample'
            : '(Avg Px − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4; + = favorable, − = adverse'
        }
      >
        {formatSigned(row.vwap_dev_bps)}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap gap-1">
          {row.flags.map(flag => (
            <span
              key={flag.code}
              title={flag.evidence}
              className={`inline-block rounded px-1.5 py-0 text-[10px] leading-4 font-medium ${
                flag.severity === 'critical'
                  ? 'bg-red-500/15 text-red-700 border border-red-500/40'
                  : flag.severity === 'warning'
                    ? 'bg-amber-500/15 text-amber-700 border border-amber-500/40'
                    : 'bg-sky-500/10 text-sky-700 border border-sky-500/30'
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

const HEADERS: Array<[string, string, string]> = [
  ['Order#', 'text-left', 'EMSX order sequence'],
  ['Route#', 'text-left', 'EMSX route id within the order'],
  ['Ticker', 'text-left', 'Bloomberg security'],
  ['Side', 'text-left', 'BUY / SELL'],
  ['Broker', 'text-left', 'Route broker'],
  ['Algo', 'text-left', 'Strategy type / algo family'],
  ['Status', 'text-left', 'Raw EMSX route status'],
  ['Qty', 'text-right', 'Route amount (shares)'],
  ['Filled', 'text-right', 'Cumulative filled shares (dayFill fallback)'],
  ['Fill%', 'text-right', 'Filled ÷ Qty'],
  ['Elapsed', 'text-right', 'Minutes since route start (min)'],
  ['Remaining', 'text-right', 'Minutes until exchange market close; 0 after close'],
  ['Speed (%/min)', 'text-right', 'Δfilled ÷ Qty ÷ observed minutes (% of route per minute)'],
  ['Ivl Vol', 'text-right', 'Δ cumulative market volume since route start (shares)'],
  ['Ivl Fill%', 'text-right', 'Δfilled ÷ Ivl Vol'],
  ['Vol Cap', 'text-right', 'Strategy PartRate1/2 share of market volume'],
  ['Cap×', 'text-right', 'Ivl Fill% ÷ Vol Cap'],
  ['Ivl VWAP', 'text-right', 'Volume-weighted interval market VWAP'],
  ['Avg Px', 'text-right', 'Route average fill price'],
  ['Dev', 'text-right', '(Avg Px − Ivl VWAP) × sign × Filled; sign BUY=-1 SELL=+1 (+ favorable)'],
  ['Dev bps', 'text-right', '(Avg Px − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4 (+ favorable)'],
  ['Flags', 'text-left', 'Triggered rule codes (hover for evidence)'],
  ['Data', 'text-left', 'Unavailable reasons; ok when all inputs present'],
];

export function RouteSpeedBoard({ snapshot, isLoading, error, onRefresh }: RouteSpeedBoardProps) {
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  // 默认按 exchange 全部折叠；只记录用户显式展开的 exchange。
  const [expandedExchanges, setExpandedExchanges] = useState<Set<string>>(new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasClose = snapshot?.routes.some(row => row.market_close_at != null) ?? false;
  useEffect(() => {
    if (!hasClose) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasClose]);
  const rows = useMemo(() => {
    if (!snapshot) return [];
    return sortRows(filterRows(snapshot.routes, flaggedOnly));
  }, [snapshot, flaggedOnly]);
  const groups = useMemo(() => groupByExchange(rows), [rows]);

  const toggleExchange = (exchange: string) => {
    setExpandedExchanges(prev => {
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
          <Badge variant="secondary" className="text-xs">All filled routes</Badge>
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
      <div className="max-h-[calc(100vh-340px)] overflow-auto overscroll-contain">
        <table className="w-full min-w-max text-xs">
          <thead className="sticky top-0 z-10 border-b border-border bg-card">
            <tr>
              <th className="w-1 p-0" aria-label="Health" />
              {HEADERS.map(([label, align, hint]) => (
                <th
                  key={label}
                  title={hint}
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
                    ? `No flagged routes — ${snapshot.routes.length} evaluated; uncheck "Only flagged" to see all`
                    : flaggedOnly
                      ? 'No flagged routes'
                      : 'No active filled routes'}
                </td>
              </tr>
            )}
            {groups.map(group => {
              const isCollapsed = !expandedExchanges.has(group.exchange);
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
                  {!isCollapsed && group.rows.map(row => (
                    <Row
                      key={row.route_key}
                      row={row}
                      asOf={snapshot?.as_of ?? ''}
                      nowMs={nowMs}
                    />
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {snapshot && (
        <div className="space-y-0.5 border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground">
          <div>
            Remaining = minutes until exchange market close (0 after close) · Speed = Δfilled ÷ Qty ÷ observed min
            (% of route per minute)
          </div>
          <div>
            Ivl Vol = Δ cumulative market volume since route start (J3 10s bar backfill preferred; sample anchor
            fallback) · Ivl Fill% = Δfilled ÷ Ivl Vol · Vol Cap = strategy PartRate1/2 (live preferred; order-time
            snapshot fallback) · Cap× = Ivl Fill% ÷ Vol Cap · Dev = (Avg Px − Ivl VWAP) × sign × Filled · Dev bps = (Avg Px
            − Ivl VWAP) × sign ÷ Ivl VWAP × 1e4 · sign: BUY=-1, SELL=+1 (+ favorable, − adverse)
          </div>
          <div>
            Dev bps only flags when the interval starts at route start; "since first sample" is shown muted
            because Avg Px and Ivl VWAP cover different windows.
          </div>
          <div>
            thresholds {snapshot.thresholds.version} · participation cap× ≥{' '}
            {snapshot.thresholds.participation_warn_ratio} warn / {snapshot.thresholds.participation_critical_ratio}{' '}
            critical · VWAP dev ≥ {snapshot.thresholds.vwap_dev_warn_bps} /{' '}
            {snapshot.thresholds.vwap_dev_critical_bps} bps · "since first sample" rows only cover the post-sampling
            window
          </div>
        </div>
      )}
    </div>
  );
}
