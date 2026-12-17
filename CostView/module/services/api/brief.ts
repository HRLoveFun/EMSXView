import type { BriefPeriodPreset, ExecutionBriefPayload } from '../../types';
import { requestJson, type QueryParams } from '@shared/services/http-client';
import { sharedFilterParams } from './client';
// sharedFilterParams 返回 QueryParams（数组由 buildQueryString 统一编码）
import type { ExportHtmlThresholdPayload } from './client';

const BRIEF_TIMEOUT_MS = 600_000;

// ── Execution brief（230）────────────────────────────────────────────────────

export interface ExecutionBriefQuery {
  preset: BriefPeriodPreset;
  /** custom 起始/结束（YYYY-MM-DD 或 YYYYMMDD） */
  startDate?: string;
  endDate?: string;
  trader?: string[];
  ticker?: string[];
  exchange?: string[];
  side?: string[];
  strategyType?: string[];
  algo?: string[];
  broker?: string[];
  topN?: number;
  /** Configure 阈值配置（与 Report 同口径） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
  /** auto=按可用性自动选择；formal=正式库；intraday=盘中（单日） */
  source?: 'formal' | 'auto' | 'intraday';
}

/** GET /api/tca/brief：执行简报（总览 / 买卖 / 完成桶 / 成本 / 异常） */
export async function fetchExecutionBrief(
  query: ExecutionBriefQuery,
): Promise<ExecutionBriefPayload> {
  const period: QueryParams = query.preset === 'custom'
    ? {
        start_date: query.startDate?.replace(/-/g, ''),
        end_date: query.endDate?.replace(/-/g, ''),
      }
    : { last: query.preset };
  const params: QueryParams = {
    ...period,
    ...sharedFilterParams(query),
    top_n: query.topN,
    source: query.source,
    thresholds: query.thresholds && Object.keys(query.thresholds).length
      ? JSON.stringify(query.thresholds)
      : undefined,
  };
  return requestJson<ExecutionBriefPayload>('/api/tca/brief', {
    query: params,
    timeoutMs: BRIEF_TIMEOUT_MS,
  });
}
