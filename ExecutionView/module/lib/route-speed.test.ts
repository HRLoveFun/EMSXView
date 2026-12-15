import { describe, expect, it } from 'vitest';
import {
  countFlagged,
  dataStatusText,
  filterRows,
  formatPct,
  formatRatio,
  formatSigned,
  formatSpeedPct,
  groupByExchange,
  remainingMinutes,
  sortRows,
  speedPctPerMin,
} from './route-speed';
import type { RouteSpeedDataStatus, RouteSpeedRow } from '../types/route-speed';

const STATUS: RouteSpeedDataStatus = {
  baseline: 'since_route_start',
  quote: 'ok',
  vwap: 'ok',
  volume: 'ok',
  cap: 'route_part_rate1',
  schedule: 'ok',
  window: 'ok',
  deviation: 'ok',
};

function row(overrides: Partial<RouteSpeedRow> = {}): RouteSpeedRow {
  return {
    route_key: '100.1',
    sequence: 100,
    route_id: 1,
    ticker: 'AAPL US Equity',
    side: 'BUY',
    broker: 'EQ-JPM',
    algo_family: 'vwap',
    strategy_type: 'VWAP',
    status: 'PARTIAL',
    currency: 'USD',
    exchange: 'US',
    amount: 10_000,
    filled: 2_000,
    day_fill: 2_000,
    avg_price: 100.1,
    last_shares: 100,
    fill_pct: 20,
    last_fill_ratio: 0.01,
    interval_participation: 0.04,
    day_participation_lb: 0.002,
    speed_shares_per_min: 66.7,
    planned_speed_shares_per_min: 83.3,
    speed_ratio: 0.8,
    ahead_pp: -5,
    route_elapsed_min: 30,
    observed_min: 30,
    baseline_at: '2026-12-09T15:00:00+00:00',
    baseline_volume: 1_000_000,
    baseline_vwap: 100,
    baseline_filled: 0,
    interval_volume: 50_000,
    interval_vwap: 100.05,
    vwap_dev: 5,
    vwap_dev_bps: 5,
    vol_cap: 0.05,
    cap_ratio: 0.8,
    market_close_at: '2026-12-09T16:00:00+00:00',
    planned_minutes: 120,
    data_status: STATUS,
    flags: [],
    severity: 'healthy',
    ...overrides,
  };
}

describe('route-speed helpers', () => {
  it('filters to flagged rows only', () => {
    const rows = [
      row(),
      row({ route_key: 'a', severity: 'warning' }),
      row({ route_key: 'b', severity: 'critical' }),
      row({ route_key: 'c', severity: 'info' }),
    ];
    expect(filterRows(rows, true).map(r => r.route_key)).toEqual(['a', 'b']);
    expect(filterRows(rows, false)).toHaveLength(4);
    expect(countFlagged(rows)).toBe(2);
  });

  it('sorts by severity then cap ratio', () => {
    const rows = [
      row({ route_key: 'healthy', severity: 'healthy', cap_ratio: 0.9 }),
      row({ route_key: 'warning-low', severity: 'warning', cap_ratio: 1.05 }),
      row({ route_key: 'critical', severity: 'critical', cap_ratio: 1.3 }),
      row({ route_key: 'warning-high', severity: 'warning', cap_ratio: 1.2 }),
    ];
    expect(sortRows(rows).map(r => r.route_key)).toEqual([
      'critical', 'warning-high', 'warning-low', 'healthy',
    ]);
  });

  it('formats nulls as em dash', () => {
    expect(formatPct(null)).toBe('—');
    expect(formatRatio(null)).toBe('—');
    expect(formatSigned(null)).toBe('—');
  });

  it('groups by exchange alphabetically with worst group stats', () => {
    const rows = [
      row({ route_key: 'us-1', exchange: 'US' }),
      row({ route_key: 'jp-1', exchange: 'JP', severity: 'critical' }),
      row({ route_key: 'us-2', exchange: 'US', severity: 'warning' }),
      row({ route_key: 'none', exchange: '' }),
      row({ route_key: 'jp-2', exchange: 'JP' }),
    ];
    const groups = groupByExchange(rows);
    expect(groups.map(g => g.exchange)).toEqual(['(no exchange)', 'JP', 'US']);
    expect(groups[1].flagged).toBe(1);
    expect(groups[1].severity).toBe('critical');
    expect(groups[2].rows.map(r => r.route_key)).toEqual(['us-2', 'us-1']);
    expect(groups[2].flagged).toBe(1);
    expect(groups[0].rows.map(r => r.route_key)).toEqual(['none']);
  });

  it('formats fractions, ratios and signed numbers', () => {
    expect(formatPct(0.0525)).toBe('5.25%');
    expect(formatRatio(1.234)).toBe('1.23×');
    expect(formatSigned(12.34)).toBe('+12.3');
    expect(formatSigned(-3)).toBe('-3.0');
  });

  it('counts down remaining minutes to exchange close', () => {
    const asOf = '2026-12-09T15:00:00+00:00';
    const at = Date.parse(asOf);
    const base = row({ market_close_at: '2026-12-09T16:00:00+00:00' });
    expect(remainingMinutes(base, asOf, at)).toBe(60);
    expect(remainingMinutes(base, asOf, at + 10 * 60_000)).toBe(50);
    expect(remainingMinutes(base, asOf, at + 200 * 60_000)).toBe(0);
    expect(remainingMinutes(row({ market_close_at: null }), asOf, at)).toBeNull();
    expect(remainingMinutes(row({ market_close_at: 'bad' }), asOf, at)).toBeNull();
  });

  it('converts absolute speed into relative percent of route per minute', () => {
    const base = row({ speed_shares_per_min: 66.7, amount: 10_000 });
    expect(speedPctPerMin(base)).toBeCloseTo(0.667, 6);
    expect(formatSpeedPct(base)).toBe('0.67%');
    expect(formatSpeedPct(row({ speed_shares_per_min: null }))).toBe('—');
    expect(formatSpeedPct(row({ amount: 0 }))).toBe('—');
  });

  it('summarises unavailable reasons', () => {
    expect(dataStatusText(STATUS)).toBe('ok');
    expect(dataStatusText({ ...STATUS, baseline: 'since_route_start_bar' })).toBe('ok');
    expect(dataStatusText({ ...STATUS, baseline: 'since_first_sample' })).toBe(
      'since first sample (partial window)',
    );
    expect(dataStatusText({ ...STATUS, volume: 'missing' })).toBe('no interval volume');
    expect(dataStatusText({
      ...STATUS,
      quote: 'stale',
      vwap: 'missing',
      cap: 'missing',
      window: 'warming_up',
    })).toBe('stale quote · warming up · no vwap · no cap');
    expect(dataStatusText({ ...STATUS, volume: 'stale', vwap: 'stale' })).toBe(
      'stale vwap · stale volume',
    );
  });
});
