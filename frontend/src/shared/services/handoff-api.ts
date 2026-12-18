/**
 * WBS-08 handoff contract API client.
 *
 * Three cross-module contracts backed by `platform_data.HandoffExchangeAdapter`:
 *   1. MarketView → ExecutionView   publishMarketCandidates / fetchActiveCandidateHandoff
 *   2. ExecutionView → CostView     publishPostTradeHandoff
 *   3. CostView → ExecutionView     pinBrokerRecommendation / fetchBrokerRecommendations
 *
 * 共享层 HTTP 认证/错误解析/请求封装统一走 `http-client`（PR-1 收敛）。
 * 响应体仍由 zod schema 校验（shared/lib/api-schema.ts），不信任裸 `as Xxx`。
 */

import {
  parseApiData,
  parseApiDataNullable,
  marketToExecutionHandoffSchema,
  brokerRecommendationSchema,
} from '@shared/lib/api-schema';
import { requestJson } from './http-client';

// ── Contract types ──────────────────────────────────────────────────────────

interface HandoffMetadata {
  contract_version: string;
  source: string;
  handoff_target: string;
  generated_at: string;
  trace_id: string;
  origin_trace_id?: string | null;
  /** 数据成熟度标记；可为空/缺省，用于前端展示 */
  source_maturity?: 'GA' | 'Beta' | 'Scaffold' | null;
}

interface CandidateRow {
  equ_ticker: string;
  trade_date: string;
  daily_close: number | null;
  total_volume: number | null;
  adv_20d: number | null;
  daily_volatility: number | null;
  intraday_volatility: number | null;
  liquidity_alert: string;
  volatility_alert: string;
}

interface CandidatePayload {
  source: string;
  handoff_target: string;
  trade_date: string | null;
  pool_id: string;
  pool_label: string | null;
  row_count: number;
  candidates: CandidateRow[];
}

export interface MarketToExecutionHandoff {
  metadata: HandoffMetadata;
  trade_date: string | null;
  pool_id: string;
  pool_label: string | null;
  candidate_payload: CandidatePayload;
  execution_hint: Record<string, unknown>;
  schema_version?: string;
  pretrade_items?: Record<string, unknown>[] | null;
}

export interface BrokerRecommendation {
  metadata: HandoffMetadata;
  cohort: string;
  asset_class: string | null;
  broker: string | null;
  strategy: string | null;
  urgency: string | null;
  sample_size: number;
  arrival_bps: number | null;
  implementation_bps: number | null;
  severity: string;
  rationale: string;
  source_report_trace_id: string | null;
}

// ── Contract 1: MarketView → ExecutionView ──────────────────────────────────

export interface PublishMarketCandidatesRequest {
  pool_id?: string;
  tickers?: string[];
  execution_hint?: Record<string, unknown>;
  include_pretrade_items?: boolean;
}

export async function publishMarketCandidates(
  req: PublishMarketCandidatesRequest,
): Promise<MarketToExecutionHandoff> {
  const body = await requestJson<unknown>('/api/marketview/handoff/execution', {
    method: 'POST',
    body: req,
    unwrap: 'raw',
  });
  return parseApiData(marketToExecutionHandoffSchema, body, 'publishMarketCandidates');
}

export async function fetchActiveCandidateHandoff(): Promise<MarketToExecutionHandoff | null> {
  const body = await requestJson<unknown>('/api/executions/handoff/candidates', {
    unwrap: 'raw',
  });
  return parseApiDataNullable(marketToExecutionHandoffSchema, body, 'fetchActiveCandidateHandoff');
}

// ── Contract 2: ExecutionView → CostView ────────────────────────────────────

export interface PublishPostTradeRequest {
  order_id: string;
  parent_execution_id?: string;
  broker?: string;
  strategy?: string;
  asset_class?: string;
  urgency?: string;
  route_ids?: string[];
  strategy_params?: Record<string, unknown>;
  candidate_trace_id?: string;
}

export async function publishPostTradeHandoff(req: PublishPostTradeRequest): Promise<unknown> {
  // P3 保护（A6）：策略参数过大时直接拒绝，避免超过 HANDOFF_MAX_STRATEGY_PARAMS_BYTES
  // (64KB) 限制——前端尽早失败并给出可读提示。
  const MAX_STRATEGY_PARAMS_BYTES = 64 * 1024;
  const paramsBytes = new TextEncoder().encode(
    JSON.stringify(req.strategy_params ?? {}),
  ).length;
  if (paramsBytes > MAX_STRATEGY_PARAMS_BYTES) {
    throw new Error(
      `strategy_params 过大: ${paramsBytes} bytes (max ${MAX_STRATEGY_PARAMS_BYTES}),已拒绝提交`,
    );
  }
  return requestJson<unknown>('/api/executions/handoff/post-trade', {
    method: 'POST',
    body: req,
    unwrap: 'raw',
  });
}

// ── Contract 3: CostView → ExecutionView ────────────────────────────────────

export interface PinRecommendationRequest {
  cohort: string;
  asset_class?: string;
  broker?: string;
  strategy?: string;
  urgency?: string;
  sample_size: number;
  arrival_bps?: number | null;
  implementation_bps?: number | null;
  severity?: string;
  rationale?: string;
  source_report_trace_id?: string;
}

export async function pinBrokerRecommendation(req: PinRecommendationRequest): Promise<unknown> {
  return requestJson<unknown>('/api/tca/recommendations/pin', {
    method: 'POST',
    body: req,
    unwrap: 'raw',
  });
}

export async function fetchBrokerRecommendations(
  params: { asset_class?: string; broker?: string; limit?: number } = {},
): Promise<BrokerRecommendation[]> {
  const body = await requestJson<{ data?: { recommendations?: unknown[] } }>(
    '/api/broker-recommendations',
    {
      query: {
        assetClass: params.asset_class,
        broker: params.broker,
        limit: params.limit,
      },
      unwrap: 'raw',
    },
  );
  const recs = body?.data?.recommendations ?? [];
  return parseApiData(
    brokerRecommendationSchema.array(),
    { data: recs },
    'fetchBrokerRecommendations',
  );
}
