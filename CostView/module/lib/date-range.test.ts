import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CUSTOM_RANGE_DAYS,
  defaultCustomRange,
  isCompleteRange,
  normalizeCustomRange,
  toLocalDateString,
} from './date-range';

describe('本地日期换算', () => {
  it('按本地时区格式化，不因 UTC 截断错一天', () => {
    expect(toLocalDateString(new Date(2026, 11, 9, 23, 30))).toBe('2026-12-09');
    expect(toLocalDateString(new Date(2026, 0, 1, 0, 5))).toBe('2026-01-01');
  });
});

describe('默认自定义区间', () => {
  it('截止今天、共 7 天', () => {
    expect(DEFAULT_CUSTOM_RANGE_DAYS).toBe(7);
    expect(defaultCustomRange('2026-12-09')).toEqual({
      startDate: '2026-12-03',
      endDate: '2026-12-09',
    });
  });

  it('跨年按日历回退', () => {
    expect(defaultCustomRange('2027-01-03')).toEqual({
      startDate: '2026-12-28',
      endDate: '2027-01-03',
    });
  });
});

describe('自定义区间归一化', () => {
  const today = '2026-12-09';
  const current = { startDate: '2026-12-01', endDate: '2026-12-05' };

  it('常规写入原样保留', () => {
    expect(normalizeCustomRange(current, { endDate: '2026-12-08' }, today))
      .toEqual({ startDate: '2026-12-01', endDate: '2026-12-08' });
  });

  it('未来日期截断到今天', () => {
    expect(normalizeCustomRange(current, { endDate: '2027-01-05' }, today).endDate).toBe(today);
    expect(normalizeCustomRange(current, { startDate: '2027-01-05' }, today))
      .toEqual({ startDate: today, endDate: today });
  });

  it('起点改晚于终点：以起点为准收敛终点', () => {
    expect(normalizeCustomRange(current, { startDate: '2026-12-06' }, today))
      .toEqual({ startDate: '2026-12-06', endDate: '2026-12-06' });
  });

  it('终点改早于起点：以终点为准收敛起点', () => {
    expect(normalizeCustomRange(current, { endDate: '2026-11-20' }, today))
      .toEqual({ startDate: '2026-11-20', endDate: '2026-11-20' });
  });

  it('清空一端时不做收敛（由面板提示成对填写）', () => {
    expect(normalizeCustomRange(current, { startDate: '' }, today))
      .toEqual({ startDate: '', endDate: '2026-12-05' });
  });
});

describe('区间完整性', () => {
  it('成对且有序才合法', () => {
    expect(isCompleteRange({ startDate: '2026-12-01', endDate: '2026-12-05' })).toBe(true);
    expect(isCompleteRange({ startDate: '2026-12-05', endDate: '2026-12-05' })).toBe(true);
    expect(isCompleteRange({ startDate: '', endDate: '2026-12-05' })).toBe(false);
    expect(isCompleteRange({ startDate: '2026-12-06', endDate: '2026-12-05' })).toBe(false);
  });
});
