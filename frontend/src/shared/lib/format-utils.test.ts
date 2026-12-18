import { describe, expect, it } from 'vitest';
import {
  fmtCompact,
  fmtDuration,
  fmtNumber,
  fmtPercent,
  fmtSignedNumber,
} from './format-utils';

describe('fmtNumber', () => {
  it('supports fixed digits and max-only digits with dash fallback', () => {
    expect(fmtNumber(1234.567, { digits: 2 })).toBe('1,234.57');
    expect(fmtNumber(1234.5, { digits: 2, grouped: false })).toBe('1234.50');
    expect(fmtNumber(1.5, { maxDigits: 2, minDigits: 0 })).toBe('1.5');
    expect(fmtNumber(1.5, { digits: 2 })).toBe('1.50');
    expect(fmtNumber(null)).toBe('—');
    expect(fmtNumber(Number.NaN)).toBe('—');
  });
});

describe('fmtPercent', () => {
  it('supports scaled, signed and grouped percentage output', () => {
    expect(fmtPercent(0.925, { digits: 2, scale: 100 })).toBe('92.50%');
    expect(fmtPercent(1.05, { digits: 2, scale: 100 })).toBe('105.00%');
    expect(fmtPercent(22.4, { digits: 1, grouped: true })).toBe('22.4%');
    expect(fmtPercent(1.234, { digits: 2, signed: true, grouped: true })).toBe('+1.23%');
    expect(fmtPercent(-0.456, { digits: 2, signed: true, grouped: true })).toBe('-0.46%');
    expect(fmtPercent(null)).toBe('—');
  });
});

describe('fmtCompact', () => {
  it('supports scaled (CostView) and intl (MarketView) modes', () => {
    expect(fmtCompact(1500)).toBe('1.5K');
    expect(fmtCompact(1602000)).toBe('1.60M');
    expect(fmtCompact(-1500)).toBe('-1.5K');
    expect(fmtCompact(1234, { signed: true })).toBe('+1.2K');
    expect(fmtCompact(-1234, { absolute: true })).toBe('1.2K');
    expect(fmtCompact(2_000_000_000, { allowBillions: false })).toBe('2000.00M');
    expect(fmtCompact(105_000_000, { mode: 'intl' })).toBe('105M');
    expect(fmtCompact(null)).toBe('—');
  });
});

describe('fmtSignedNumber / fmtDuration', () => {
  it('formats signed numbers and durations by style', () => {
    expect(fmtSignedNumber(1.234, { digits: 1, suffix: ' bps' })).toBe('+1.2 bps');
    expect(fmtSignedNumber(-1.234, { digits: 2 })).toBe('-1.23');
    expect(fmtSignedNumber(0)).toBe('0.0');

    expect(fmtDuration(45)).toBe('45s');
    expect(fmtDuration(90)).toBe('1.5m');
    expect(fmtDuration(7200)).toBe('2.0h');
    expect(fmtDuration(90, { style: 'clock' })).toBe('1m30s');
    expect(fmtDuration(null, { fallback: 'N/A' })).toBe('N/A');
  });
});
