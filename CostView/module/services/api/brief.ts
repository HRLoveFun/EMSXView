import type { BriefPeriodPreset, ExecutionBriefPayload, LastPreset } from '../../types';
import { buildMonitoringUrl, fetchMonitoringJson, joinFilter } from './client';
import type { ExportHtmlThresholdPayload } from './client';

// -- Execution brief（230）-----------------------------------------------------

/** 执行简报查询参数（期间预设或自定义区间；维度多值逗号拼接）。 */
export interface ExecutionBriefQuery {
  preset: BriefPeriodPreset;
  /** custom 模式必填（YYYY-MM-DD 或 YYYYMMDD） */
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
  /** Configure 阈值覆盖（与 Report 同契约；缺省用后端默认） */
  thresholds?: Record<string, ExportHtmlThresholdPayload>;
  /** formal=正式库（默认）；intraday=当日盘中临时（provisional） */
  source?: 'formal' | 'intraday';
}

/** GET /api/tca/brief：订单级执行摘要（概览 / 买卖 / 完成分桶 / 成本 / 异常）。 */
export async function fetchExecutionBrief(
  query: ExecutionBriefQuery,
): Promise<ExecutionBriefPayload> {
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries({
    trader: joinFilter(query.trader),
    ticker: joinFilter(query.ticker),
    exchange: joinFilter(query.exchange),
    side: joinFilter(query.side),
    strategy_type: joinFilter(query.strategyType),
    algo: joinFilter(query.algo),
    broker: joinFilter(query.broker),
  })) {
    if (value) extra[key] = value;
  }
  if (query.topN != null) extra.top_n = String(query.topN);
  if (query.source === 'intraday') extra.source = 'intraday';
  if (query.thresholds && Object.keys(query.thresholds).length) {
    extra.thresholds = JSON.stringify(query.thresholds);
  }
  const period = query.preset === 'custom'
    ? {
        startDate: query.startDate?.replace(/-/g, ''),
        endDate: query.endDate?.replace(/-/g, ''),
      }
    : { last: query.preset as LastPreset };
  return fetchMonitoringJson<ExecutionBriefPayload>(
    buildMonitoringUrl('/api/tca/brief', period, extra),
  );
}
