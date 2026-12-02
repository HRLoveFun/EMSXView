import { describe, expect, it } from 'vitest';

import type { MonitorRow } from '../../types';
import {
  compareRows,
  isNotable,
  NOTABLE_MOVE_PCT,
  rowSeverity,
  severityRank,
} from './filters';

const row = (overrides: Partial<MonitorRow>): MonitorRow =>
  ({
    equ_ticker: 'AAA US Equity',
    name: null,
    market_status: 'open',
    market_time: null,
    last: null,
    chg_pct: null,
    close: null,
    prev_close: null,
    total_volume: null,
    adv_20d: null,
    vol_vs_adv20: null,
    daily_volatility: null,
    intraday_volatility: null,
    liquidity: 'none',
    volatility: 'none',
    risk_notes: [],
    data_gaps: [],
    trade_date: null,
    baseline_date: null,
    bar_count: 0,
    first_bar_time: null,
    last_bar_time: null,
    source: 'none',
    ...overrides,
  }) as MonitorRow;

describe('monitor board row filters', () => {
  it('flags liquidity/volatility alerts and large moves as notable', () => {
    expect(isNotable(row({}))).toBe(false);
    expect(isNotable(row({ liquidity: 'warning' }))).toBe(true);
    expect(isNotable(row({ volatility: 'critical' }))).toBe(true);
    expect(isNotable(row({ chg_pct: NOTABLE_MOVE_PCT }))).toBe(true);
    expect(isNotable(row({ chg_pct: -NOTABLE_MOVE_PCT }))).toBe(true);
    expect(isNotable(row({ chg_pct: NOTABLE_MOVE_PCT - 0.01 }))).toBe(false);
    // Data gaps alone are coverage noise, not default alerts.
    expect(isNotable(row({ risk_notes: ['No intraday bars'], data_gaps: ['bars'] }))).toBe(false);
  });

  it('sorts alerts first, then larger absolute moves, then ticker', () => {
    const rows = [
      row({ equ_ticker: 'B US Equity', chg_pct: 1 }),
      row({ equ_ticker: 'C US Equity', liquidity: 'critical', chg_pct: 0.5 }),
      row({ equ_ticker: 'A US Equity', chg_pct: 3 }),
    ].sort(compareRows);
    expect(rows.map((item) => item.equ_ticker)).toEqual([
      'C US Equity', // critical severity first
      'A US Equity', // 3% move
      'B US Equity', // 1% move
    ]);
  });

  it('exposes severity ranks', () => {
    expect(severityRank('critical')).toBe(2);
    expect(severityRank('warning')).toBe(1);
    expect(severityRank('none')).toBe(0);
    expect(rowSeverity(row({ liquidity: 'warning', volatility: 'critical' }))).toBe(2);
  });
});
