import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RouteSpeedBoard } from './RouteSpeedBoard';
import type { RouteSpeedRow, RouteSpeedSnapshot } from '@execution/types';

function row(overrides: Partial<RouteSpeedRow> = {}): RouteSpeedRow {
  return {
    route_key: '1.1',
    sequence: 1,
    route_id: 1,
    ticker: 'XEL US Equity',
    side: 'BUY',
    broker: 'EQ-JPM',
    algo_family: 'vwap',
    strategy_type: 'VWAP',
    status: 'WORKING',
    currency: 'USD',
    exchange: 'US',
    amount: 10_000,
    filled: 8_000,
    day_fill: 8_000,
    avg_price: 77.6225,
    last_shares: 100,
    fill_pct: 80,
    last_fill_ratio: 0.01,
    interval_participation: 0.0008166281830635398,
    day_participation_lb: 0.002,
    speed_shares_per_min: 120,
    planned_speed_shares_per_min: null,
    speed_ratio: null,
    ahead_pp: null,
    route_elapsed_min: 66.85291528304418,
    observed_min: 66.90310229857762,
    baseline_at: '2026-12-11T14:14:26.988779+00:00',
    baseline_volume: 2_123,
    baseline_vwap: 77.5,
    baseline_filled: 0,
    interval_volume: 979_638,
    interval_vwap: 77.544493,
    vwap_dev_bps: 10.059644080721435,
    vol_cap: 0.05,
    cap_ratio: 0.016332563661270796,
    planned_minutes: null,
    data_status: {
      baseline: 'since_route_start',
      quote: 'ok',
      vwap: 'ok',
      volume: 'ok',
      cap: 'route_part_rate1',
      schedule: 'missing',
      window: 'ok',
      deviation: 'ok',
    },
    flags: [
      { code: 'VWAP_DEVIATION', severity: 'warning', evidence: 'adverse 10.1 bps' },
    ],
    severity: 'warning',
    ...overrides,
  };
}

function snapshot(rows: RouteSpeedRow[], asOf = '2026-12-11T15:21:21+00:00'): RouteSpeedSnapshot {
  return {
    as_of: asOf,
    family: 'vwap',
    include_all: true,
    thresholds: {
      version: 'route-speed-v1',
      participation_warn_ratio: 1,
      participation_critical_ratio: 1.25,
      speed_warn_ratio: 2,
      speed_critical_ratio: 3,
      ahead_warn_pp: 20,
      ahead_critical_pp: 35,
      vwap_dev_warn_bps: 10,
      vwap_dev_critical_bps: 25,
      min_elapsed_minutes: 1,
      cap_missing_review_ratio: 0.1,
    },
    summary: {
      routes: rows.length,
      evaluated: rows.length,
      flagged: rows.filter(r => r.severity === 'warning' || r.severity === 'critical').length,
      critical: 0,
      warning: rows.filter(r => r.severity === 'warning').length,
      unavailable: 0,
    },
    routes: rows,
  };
}

function renderBoard(snap: RouteSpeedSnapshot) {
  return render(
    <RouteSpeedBoard
      snapshot={snap}
      isLoading={false}
      error={null}
      onRefresh={vi.fn()}
    />,
  );
}

describe('RouteSpeedBoard rendering', () => {
  it('renders live numeric cells and the new column order', () => {
    renderBoard(snapshot([row()]));

    const headers = screen.getAllByRole('columnheader').map(h => h.textContent ?? '');
    expect(headers[headers.indexOf('Elapsed') + 1]).toBe('Remaining');
    expect(headers[headers.indexOf('Ivl Vol') + 1]).toBe('Ivl Fill%');

    expect(screen.getByText('66.9')).toBeInTheDocument(); // Elapsed
    expect(screen.getByText('979,638')).toBeInTheDocument(); // Ivl Vol
    expect(screen.getByText('0.08%')).toBeInTheDocument(); // Ivl Fill%
    expect(screen.getByText('5.00%')).toBeInTheDocument(); // Vol Cap
    expect(screen.getByText('0.02×')).toBeInTheDocument(); // Cap×
    expect(screen.getByText('77.5445')).toBeInTheDocument(); // Ivl VWAP
    expect(screen.getByText('77.6225')).toBeInTheDocument(); // Avg Px
    expect(screen.getByText('+10.1')).toBeInTheDocument(); // Dev bps
    expect(screen.getByText('VWAP_DEVIATION')).toBeInTheDocument();
    expect(screen.getByText('no schedule')).toBeInTheDocument();
  });

  it('shows a countdown when a strategy window exists', () => {
    const asOf = new Date().toISOString();
    renderBoard(snapshot([
      row({
        planned_minutes: 120,
        route_elapsed_min: 30,
        planned_speed_shares_per_min: 100,
        speed_ratio: 1.2,
        ahead_pp: -5,
        data_status: {
          baseline: 'since_route_start',
          quote: 'ok',
          vwap: 'ok',
          volume: 'ok',
          cap: 'route_part_rate1',
          schedule: 'ok',
          window: 'ok',
          deviation: 'ok',
        },
      }),
    ], asOf));

    expect(screen.getByText('90.0')).toBeInTheDocument(); // 120 - 30 - ~0 drift
  });
});
