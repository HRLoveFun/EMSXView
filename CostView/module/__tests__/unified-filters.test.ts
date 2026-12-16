import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCORECARD_COHORT,
  DEFAULT_UNIFIED_FILTERS,
  parseSort,
  toBriefQuery,
  toMonitoringQuery,
  toReportQuery,
  toScorecardPayload,
  toTcaPayload,
  toTraderQuery,
} from '../lib/unified-filters';
import {
  filterApplyMode,
  isFieldApplicable,
  isMultiValueField,
  normalizeFiltersForTab,
  presetOptionsFor,
} from '../lib/filter-capabilities';
import type { CostViewModuleTab } from '../types';

const ALL_TABS: CostViewModuleTab[] = [
  'brief', 'analysis', 'trader', 'scorecard', 'evaluation', 'report', 'monitoring', 'configure',
];

describe('筛选能力矩阵', () => {
  it('Configure 不消费任何筛选字段', () => {
    const filters = { ...DEFAULT_UNIFIED_FILTERS, preset: 'custom' as const };
    for (const key of Object.keys(filters) as Array<keyof typeof filters>) {
      expect(isFieldApplicable('configure', key, filters)).toBe(false);
    }
  });

  it('algo / broker / symbol 在所有消费它们的子模块上逻辑一致（多值）', () => {
    // 用户要求：同一字段跨子模块逻辑与可选值统一 → 不再有单值/多值分叉
    for (const tab of ALL_TABS) {
      for (const key of ['algos', 'brokers', 'tickers'] as const) {
        if (!isFieldApplicable(tab, key, DEFAULT_UNIFIED_FILTERS)) continue;
        expect(isMultiValueField(tab, key)).toBe(true);
      }
    }
  });

  it('日期仅在自定义区间下可编辑（Brief / Report）', () => {
    const preset = { ...DEFAULT_UNIFIED_FILTERS, preset: 'day' as const };
    const custom = { ...DEFAULT_UNIFIED_FILTERS, preset: 'custom' as const };
    expect(isFieldApplicable('brief', 'startDate', preset)).toBe(false);
    expect(isFieldApplicable('brief', 'startDate', custom)).toBe(true);
    expect(isFieldApplicable('report', 'endDate', preset)).toBe(false);
    expect(isFieldApplicable('report', 'endDate', custom)).toBe(true);
  });

  it('Monitoring 只消费预设 + 粒度，不吃维度与日期', () => {
    const custom = { ...DEFAULT_UNIFIED_FILTERS, preset: 'custom' as const };
    expect(isFieldApplicable('monitoring', 'preset', custom)).toBe(true);
    expect(isFieldApplicable('monitoring', 'granularity', custom)).toBe(true);
    expect(isFieldApplicable('monitoring', 'startDate', custom)).toBe(false);
    expect(isFieldApplicable('monitoring', 'algos', custom)).toBe(false);
    expect(isFieldApplicable('monitoring', 'brokers', custom)).toBe(false);
  });

  it('排序只服务 Trader（方向已并入同一控件）', () => {
    expect(isFieldApplicable('trader', 'sort', DEFAULT_UNIFIED_FILTERS)).toBe(true);
    expect(isFieldApplicable('analysis', 'sort', DEFAULT_UNIFIED_FILTERS)).toBe(false);
    expect(isFieldApplicable('brief', 'sort', DEFAULT_UNIFIED_FILTERS)).toBe(false);
  });

  it('共用面板只保留跨子模块通用字段（单子模块专属能力已移除）', () => {
    // 能力矩阵不再声明这些字段：它们已从共用面板删除
    const removed = ['limit', 'topN', 'warningOnly', 'metrics', 'completionBucket',
      'quality', 'cohort', 'minSampleSize', 'maxOrders', 'sortDir'];
    for (const key of removed) {
      expect(Object.keys(DEFAULT_UNIFIED_FILTERS)).not.toContain(key);
    }
  });

  it('期间预设白名单按子模块收窄', () => {
    expect(presetOptionsFor('brief')).toContain('today');
    expect(presetOptionsFor('report')).not.toContain('today');
    expect(presetOptionsFor('monitoring')).not.toContain('custom');
    expect(presetOptionsFor('analysis')).toEqual([]);
  });

  it('页签切换时期间收敛到目标页签的白名单', () => {
    const brief = { ...DEFAULT_UNIFIED_FILTERS, preset: 'today' as const };
    expect(normalizeFiltersForTab(brief, 'report').preset).toBe('day');
    expect(normalizeFiltersForTab({ ...brief, preset: 'prev' }, 'monitoring').preset).toBe('day');

    const custom = {
      ...DEFAULT_UNIFIED_FILTERS,
      preset: 'custom' as const,
      startDate: '2026-12-01',
      endDate: '2026-12-05',
    };
    // Monitoring 不支持自定义区间
    expect(normalizeFiltersForTab(custom, 'monitoring').preset).toBe('day');
  });

  it('白名单内保持原对象；不消费预设的页签保留用户选择', () => {
    const report = { ...DEFAULT_UNIFIED_FILTERS, preset: 'month' as const };
    expect(normalizeFiltersForTab(report, 'report')).toBe(report);
    expect(normalizeFiltersForTab(report, 'brief')).toBe(report);

    const brief = { ...DEFAULT_UNIFIED_FILTERS, preset: 'today' as const };
    expect(normalizeFiltersForTab(brief, 'analysis')).toBe(brief);
    expect(normalizeFiltersForTab(brief, 'trader')).toBe(brief);
  });

  it('筛选生效方式收敛：仅 Analysis 走面板按钮，Brief 等改完即生效', () => {
    // Brief 的查询键直接由统一筛选态派生，面板再放「生成简报」只会重复且无实际动作
    for (const tab of ['brief', 'report', 'trader', 'monitoring', 'evaluation'] as const) {
      expect(filterApplyMode(tab)).toBe('immediate');
    }
    expect(filterApplyMode('analysis')).toBe('panel');
    expect(filterApplyMode('scorecard')).toBe('view');
    expect(filterApplyMode('configure')).toBe('none');
  });
});

describe('统一筛选态 → 各子模块查询', () => {
  it('TCA 侧（Analysis / Scorecard / Evaluation）多值整组下发', () => {
    const filters = {
      ...DEFAULT_UNIFIED_FILTERS,
      algos: ['VWAP', 'TWAP'],
      brokers: ['BrokerA', 'BrokerB'],
      tickers: ['AAPL US Equity'],
      exchanges: ['US', 'HK'],
      orderIds: '12345, 67890',
      startDate: '2026-04-01',
      endDate: '2026-04-30',
    };
    expect(toTcaPayload(filters)).toEqual({
      order_ids: ['12345', '67890'],
      algo: ['VWAP', 'TWAP'],
      start_date: '20260401',
      end_date: '20260430',
      broker: ['BrokerA', 'BrokerB'],
      symbol: ['AAPL US Equity'],
      exchange: ['US', 'HK'],
    });
  });

  it('空值不下发（不产生空数组 / 空串）', () => {
    expect(toTcaPayload(DEFAULT_UNIFIED_FILTERS)).toEqual({});
  });

  it('Trader 查询携带多值维度与专属字段', () => {
    const filters = {
      ...DEFAULT_UNIFIED_FILTERS,
      traders: ['HRCHEN'],
      exchanges: ['US'],
      sort: 'notional:asc',
    };
    const query = toTraderQuery(filters, 2);
    expect(query.trader).toEqual(['HRCHEN']);
    expect(query.exchange).toEqual(['US']);
    // 排序方向并入 sort 字段，解析后分别下发
    expect(query.sort).toBe('notional');
    expect(query.sortDir).toBe('asc');
    expect(query.offset).toBe(100);
  });

  it('Brief 自定义区间才下发日期，预设走 last', () => {
    const preset = { ...DEFAULT_UNIFIED_FILTERS, preset: 'week' as const };
    expect(toBriefQuery(preset)).toMatchObject({ preset: 'week' });
    expect(toBriefQuery(preset).startDate).toBeUndefined();

    const custom = {
      ...DEFAULT_UNIFIED_FILTERS,
      preset: 'custom' as const,
      startDate: '2026-04-01',
      endDate: '2026-04-30',
    };
    expect(toBriefQuery(custom)).toMatchObject({
      preset: 'custom', startDate: '2026-04-01', endDate: '2026-04-30',
    });
  });

  it('Report 预设为 custom 时用显式区间，否则用 last', () => {
    const preset = { ...DEFAULT_UNIFIED_FILTERS, preset: 'month' as const };
    expect(toReportQuery(preset)).toMatchObject({ last: 'month' });
    expect(toReportQuery(preset).startDate).toBeUndefined();

    const custom = {
      ...DEFAULT_UNIFIED_FILTERS,
      preset: 'custom' as const,
      startDate: '2026-04-01',
      endDate: '2026-04-30',
    };
    expect(toReportQuery(custom)).toMatchObject({ startDate: '20260401', endDate: '20260430' });
  });

  it('Monitoring 只取预设（today / prev / custom 不被接受）', () => {
    expect(toMonitoringQuery({ ...DEFAULT_UNIFIED_FILTERS, preset: 'day' })).toEqual({ last: 'day' });
    // Brief 独有的 today/prev 落到 Monitoring 会 422，必须回退到合法预设
    expect(toMonitoringQuery({ ...DEFAULT_UNIFIED_FILTERS, preset: 'today' })).toEqual({ last: 'day' });
  });

  it('Scorecard 专属参数走后端默认（不再暴露查询成本护栏）', () => {
    const filters = { ...DEFAULT_UNIFIED_FILTERS, algos: ['VWAP'] };
    const payload = toScorecardPayload(filters);
    expect(payload.cohort).toBe(DEFAULT_SCORECARD_COHORT);
    // min_sample_size / max_orders 不再下发，交由后端默认 10 / 2000
    expect(payload.min_sample_size).toBeUndefined();
    expect(payload.max_orders).toBeUndefined();
    expect(payload.filters.algo).toEqual(['VWAP']);
  });

  it('排序值解析：缺方向时回落 desc', () => {
    expect(parseSort('date:asc')).toEqual({ key: 'date', dir: 'asc' });
    expect(parseSort('date:desc')).toEqual({ key: 'date', dir: 'desc' });
    expect(parseSort('date')).toEqual({ key: 'date', dir: 'desc' });
  });
});
