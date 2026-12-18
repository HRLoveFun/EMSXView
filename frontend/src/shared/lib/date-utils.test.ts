import { describe, expect, it } from 'vitest';
import {
  formatChartTime,
  formatLocalTime,
  formatShortDateTime,
  formatTradeDate,
  localToday,
  toCompactDate,
  toCompactDateString,
  toDateInputValue,
  toLocalDateString,
} from './date-utils';

describe('date-utils', () => {
  it('formats local dates without UTC shift', () => {
    expect(toLocalDateString(new Date(2026, 11, 9, 23, 30))).toBe('2026-12-09');
    expect(toLocalDateString(new Date(2026, 0, 1, 0, 5))).toBe('2026-01-01');
    expect(toCompactDateString(new Date(2026, 0, 1, 0, 5))).toBe('20260101');
    expect(localToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('converts between YYYYMMDD and YYYY-MM-DD with invalid-input fallbacks', () => {
    expect(toDateInputValue('20260803')).toBe('2026-08-03');
    expect(toDateInputValue('bad')).toBe('');
    expect(toCompactDate('2026-08-03')).toBe('20260803');
    expect(toCompactDate('')).toBeUndefined();
    expect(formatTradeDate('20260803')).toBe('2026-08-03');
    expect(formatTradeDate('2026-08-03T12:00:00')).toBe('2026-08-03');
    expect(formatTradeDate(null)).toBe('—');
  });

  it('formats short/long/chart times', () => {
    expect(formatShortDateTime('2026-10-27T10:00:00')).toContain('Oct');
    expect(formatLocalTime(null)).toBe('—');
    expect(formatLocalTime('not-a-date')).toBe('—');
    expect(formatChartTime('2026-10-27 10:05:00')).toBe('10:05');
    expect(formatChartTime('10:05')).toBe('10:05');
  });
});
