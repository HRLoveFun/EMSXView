import { requestJson } from '@shared/services/http-client';

const MONITORING_TIMEOUT_MS = 600_000;

// ── Regime distribution ──────────────────────────────────────────────────────

export interface RegimeDistributionRow {
  date: string;
  market_code: string;
  low: number;
  normal: number;
  high: number;
  extreme: number;
  none: number;
  total: number;
}

interface RegimeDistributionResponse {
  success: boolean;
  rows: RegimeDistributionRow[];
  regime_dim: string;
  config_version: string | null;
  start_date: string;
  end_date: string;
  /** regime 维度最近日期（YYYY-MM-DD） */
  latest_date?: string | null;
}

export async function fetchRegimeDistribution(params: {
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  regimeDim?: 'vol_regime' | 'liq_regime' | 'trend_regime';
}): Promise<RegimeDistributionResponse> {
  return requestJson<RegimeDistributionResponse>('/api/costview/regime-distribution', {
    query: {
      start_date: params.startDate,
      end_date: params.endDate,
      regime_dim: params.regimeDim ?? 'vol_regime',
    },
    timeoutMs: MONITORING_TIMEOUT_MS,
    // 该端点直接返回顶层结构，不是 { data } 信封
    unwrap: 'raw',
  });
}
