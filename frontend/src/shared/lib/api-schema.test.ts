import { describe, expect, it } from 'vitest';
import { marketToExecutionHandoffSchema } from './api-schema';

const baseHandoff = {
  metadata: {
    contract_version: 'v1',
    source: 'MarketView',
    handoff_target: 'ExecutionView',
    generated_at: '2026-12-15T00:00:00+00:00',
    trace_id: 't1',
    origin_trace_id: null,
    source_maturity: 'Scaffold',
  },
  trade_date: null,
  pool_id: 'p1',
  pool_label: null,
  candidate_payload: {
    source: 'test',
    handoff_target: 'ExecutionView',
    trade_date: null,
    pool_id: 'p1',
    pool_label: null,
    row_count: 0,
    candidates: [],
  },
  execution_hint: {},
};

describe('marketToExecutionHandoffSchema', () => {
  it('accepts v1 payload without v2 fields', () => {
    const parsed = marketToExecutionHandoffSchema.parse(baseHandoff);
    expect(parsed.schema_version).toBeUndefined();
  });

  it('preserves v2 fields and source maturity', () => {
    const parsed = marketToExecutionHandoffSchema.parse({
      ...baseHandoff,
      schema_version: 'market-to-execution-v2',
      pretrade_items: [{ equ_ticker: 'AAPL US Equity', qty: 10 }],
    });
    expect(parsed.schema_version).toBe('market-to-execution-v2');
    expect(parsed.pretrade_items).toEqual([{ equ_ticker: 'AAPL US Equity', qty: 10 }]);
    expect(parsed.metadata.source_maturity).toBe('Scaffold');
  });
});
