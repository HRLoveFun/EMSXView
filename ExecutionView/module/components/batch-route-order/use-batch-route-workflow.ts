/**
 * useBatchRouteWorkflow — request building, validation, submit, and result
 * detail derivation for BatchRouteOrderDialog.
 *
 * 拆分自 use-batch-route-state.ts（OE-07 债务清理）：0 个 useState。
 * 接收主 hook 的组合层状态与派生参数，行为与原先完全一致。
 */

import { useMemo } from 'react';
import type {
  Order,
  TimeInForce,
  BatchRouteOrderRequest,
  BatchRouteOrderItem,
  BatchOperationItemResult,
  BatchOperationResult,
  Violation,
} from '@execution/types';
import type { BrokerParamFields } from '@execution/types';
import { apiService } from '@execution/services/execution-api';
import { hhmmToEmsxInt } from '@execution/data/broker-common-params';
import { volumeCapFieldFor, isIntegerCapBroker } from '@execution/hooks/use-broker-param-fields';

import { type AllocState, type Phase, type RowState } from './types';
import type { FieldSetter, ParamsBuilder } from './types';
import { clientKeyOf, computeAllocQty } from './utils';

interface UseBatchRouteWorkflowArgs {
  orders: Order[];
  selectedOrders: Order[];
  selectedBrokers: string[];
  brokerStrategies: Record<string, string>;
  rows: Record<string, RowState>;
  ratios: Record<string, number>;
  tif: TimeInForce;
  notes: string;
  releaseTime: string;
  prefillUsed: boolean;
  rewriteReason: string;
  shadowDecisionIds: Record<string, string>;
  paramFields: BrokerParamFields | null;
  paramFieldsError: string;
  phase: Phase;
  paramsBuildersRef: React.MutableRefObject<Map<string, ParamsBuilder>>;
  fieldSettersRef: React.MutableRefObject<Map<string, FieldSetter>>;
  setRows: React.Dispatch<React.SetStateAction<Record<string, RowState>>>;
  setError: React.Dispatch<React.SetStateAction<string>>;
  setPhase: React.Dispatch<React.SetStateAction<Phase>>;
  setProgress: React.Dispatch<React.SetStateAction<number>>;
  setSummary: React.Dispatch<React.SetStateAction<BatchOperationResult | null>>;
  onOpenChange: (open: boolean) => void;
  onComplete?: () => void;
}

export function useBatchRouteWorkflow({
  orders,
  selectedOrders,
  selectedBrokers,
  brokerStrategies,
  rows,
  ratios,
  tif,
  notes,
  releaseTime,
  prefillUsed,
  rewriteReason,
  shadowDecisionIds,
  paramFields,
  paramFieldsError,
  phase,
  paramsBuildersRef,
  fieldSettersRef,
  setRows,
  setError,
  setPhase,
  setProgress,
  setSummary,
  onOpenChange,
  onComplete,
}: UseBatchRouteWorkflowArgs) {
  // ── Build the API request payload ───────────────────────────────────────
  const buildRequest = (dryRun: boolean): BatchRouteOrderRequest => {
    const template: BatchRouteOrderRequest['template'] = {
      timeInForce: tif,
      notes: notes || undefined,
    };

    const items: BatchRouteOrderItem[] = [];
    for (const o of selectedOrders) {
      const r = rows[o.id];
      if (!r) continue;
      for (const b of selectedBrokers) {
        const alloc = r.allocations[b];
        const qty = computeAllocQty(alloc);
        if (qty <= 0) continue;
        if (!dryRun && alloc?.status === 'BLOCKED') continue;
        const strat = brokerStrategies[b] || '';
        const rt = releaseTime ? hhmmToEmsxInt(releaseTime) : null;
        const override: Partial<BatchRouteOrderRequest['template']> & {
          quantity?: number;
        } = {
          broker: b,
          quantity: qty,
          orderType: o.orderType,
          ...(strat ? { strategy: strat } : {}),
          ...(rt !== null ? { releaseTime: rt } : {}),
        };
        if ((o.orderType === 'LIMIT' || o.orderType === 'STOP_LIMIT') && o.price != null) {
          override.price = o.price;
        }
        if ((o.orderType === 'STOP' || o.orderType === 'STOP_LIMIT') && o.stopPrice != null) {
          override.stopPrice = o.stopPrice;
        }
        if (strat) {
          const buildParams = paramsBuildersRef.current.get(b);
          if (buildParams) {
            const sp = buildParams();
            if (sp) override.strategyParams = sp;
          }
        }
        items.push({
          orderId: o.id,
          clientKey: clientKeyOf(o.id, b),
          override,
          ...(shadowDecisionIds[o.id] ? { decisionId: shadowDecisionIds[o.id] } : {}),
          ...(prefillUsed && rewriteReason ? { rewriteReason } : {}),
        });
      }
    }

    return { template, items, dryRun };
  };

  // ── Derived result details ──────────────────────────────────────────────
  const blockedDetails = useMemo(() => {
    const out: { orderId: string; symbol: string; broker: string; message?: string; violations: Violation[] }[] = [];
    const orderById: Record<string, Order> = {};
    for (const o of orders) orderById[o.id] = o;
    for (const [oid, row] of Object.entries(rows)) {
      const o = orderById[oid];
      if (!o) continue;
      for (const [broker, alloc] of Object.entries(row.allocations)) {
        if (alloc.status !== 'BLOCKED') continue;
        out.push({
          orderId: oid,
          symbol: o.symbol,
          broker,
          message: alloc.message,
          violations: alloc.violations ?? [],
        });
      }
    }
    return out;
  }, [orders, rows]);

  const failedDetails = useMemo(() => {
    const out: { orderId: string; symbol: string; broker: string; message: string }[] = [];
    const orderById: Record<string, Order> = {};
    for (const o of orders) orderById[o.id] = o;
    for (const [oid, row] of Object.entries(rows)) {
      const o = orderById[oid];
      if (!o) continue;
      for (const [broker, alloc] of Object.entries(row.allocations)) {
        if (alloc.status !== 'FAILED') continue;
        out.push({
          orderId: oid,
          symbol: o.symbol,
          broker,
          message: alloc.message ?? '(no error detail returned)',
        });
      }
    }
    return out;
  }, [orders, rows]);

  const warnDetails = useMemo(() => {
    const out: { orderId: string; symbol: string; broker: string; violations: Violation[] }[] = [];
    const orderById: Record<string, Order> = {};
    for (const o of orders) orderById[o.id] = o;
    for (const [oid, row] of Object.entries(rows)) {
      const o = orderById[oid];
      if (!o) continue;
      for (const [broker, alloc] of Object.entries(row.allocations)) {
        if (alloc.status !== 'SUCCESS') continue;
        const warns = (alloc.violations ?? []).filter(v => v.severity === 'WARN');
        if (warns.length === 0) continue;
        out.push({ orderId: oid, symbol: o.symbol, broker, violations: warns });
      }
    }
    return out;
  }, [orders, rows]);

  // ── Apply results back onto allocation state ────────────────────────────
  const applyResults = (results: BatchOperationItemResult[]) => {
    setRows(prev => {
      const next: Record<string, RowState> = { ...prev };
      for (const item of results) {
        const hashIdx = item.key.indexOf('#');
        if (hashIdx < 0) continue;
        const oid = item.key.slice(0, hashIdx);
        const broker = item.key.slice(hashIdx + 1);
        const r = next[oid] ?? rows[oid];   // 派生视图兜底（未被编辑过的行不在 rowState 中）
        if (!r) continue;
        const cur = r.allocations[broker];
        if (!cur) continue;
        next[oid] = {
          ...r,
          allocations: {
            ...r.allocations,
            [broker]: {
              ...cur,
              status: item.status,
              message: item.message,
              violations: item.violations,
              routeId: item.routeId ?? null,
            },
          },
        };
      }
      return next;
    });
  };

  // ── Workflow actions ────────────────────────────────────────────────────
  const runValidation = async () => {
    setError('');
    setPhase('submitting');
    const req = buildRequest(true);
    const res = await apiService.dryRunBatchRoute(req);
    if (!res.success || !res.data) {
      setError(res.error || 'Validation failed');
      setPhase('configure');
      return;
    }
    applyResults(res.data.items);
    // Auto-set volume cap for each broker based on allocation ratio.
    // 注册表未就绪 → 跳过并明确提示（不静默写错字段）。
    if (paramFields) {
      const multiplier = paramFields.volumeCapMultiplier;
      for (const b of selectedBrokers) {
        const r = ratios[b] ?? 0;
        if (r <= 0) continue;
        const raw = multiplier * r / 100;
        const rounded3 = Math.round(raw * 1000) / 1000;
        const integerCap = isIntegerCapBroker(paramFields, b);
        const cap = integerCap
          ? Math.max(1, Math.round(rounded3))
          : Math.max(1, Math.round(rounded3 * 10) / 10);
        const capStr = integerCap ? String(cap) : cap.toFixed(1);
        const strat = brokerStrategies[b] || '';
        const fieldName = volumeCapFieldFor(paramFields, b, strat);
        if (fieldName) {
          const setter = fieldSettersRef.current.get(b);
          if (setter) setter(fieldName, capStr);
        }
      }
    }
    setSummary(res.data);
    setPhase('review');
    if (res.data.blocked > 0) {
      setError('Some destinations failed pre-trade checks. See the banner for which broker on which order; fix the flagged item (qty, price or strategy) and Validate again, or proceed to Submit (blocked items will be skipped).');
    } else if (!paramFields) {
      setError(
        (paramFieldsError || 'Broker parameter registry unavailable.')
        + ' Volume cap was not auto-filled; set it manually before submit.',
      );
    }
  };

  const runSubmit = async () => {
    setError('');
    setPhase('submitting');
    setProgress(0);
    setRows(prev => {
      const next: Record<string, RowState> = {};
      for (const [oid, r] of Object.entries(prev)) {
        const allocs: Record<string, AllocState> = {};
        for (const [b, a] of Object.entries(r.allocations)) {
          allocs[b] = { ...a, status: undefined, message: undefined, routeId: undefined };
        }
        next[oid] = { ...r, allocations: allocs };
      }
      return next;
    });
    const req = buildRequest(false);
    let count = 0;
    try {
      const res = await apiService.streamBatchRoute(
        req,
        (item: BatchOperationItemResult) => {
          count += 1;
          setProgress(count);
          applyResults([item]);
        },
        (s: BatchOperationResult) => setSummary(s),
      );
      if (!res.success) setError(res.error || 'Submission failed');
    } catch (err) {
      setError(`Submission error: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
    setPhase('result');
  };

  const close = () => {
    if (phase === 'submitting') return;
    if (phase === 'result') onComplete?.();
    onOpenChange(false);
  };

  const editable = phase === 'configure' || phase === 'review';

  return {
    buildRequest,
    runValidation,
    runSubmit,
    close,
    editable,
    blockedDetails,
    failedDetails,
    warnDetails,
  };
}
