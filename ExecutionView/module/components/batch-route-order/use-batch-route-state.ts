/**
 * useBatchRouteState — central state hook for BatchRouteOrderDialog.
 *
 * OE-07 债务清理：原本 ~600 行的单体 hook 已按职责拆到同目录下的子 hook
 * （inputs / catalog / rows / prefill / workflow），本文件只保留组合层状态、
 * 比例辅助与拼装返回对象。公开契约（入参 / 返回字段名、语义、顺序）不变。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BatchOperationResult } from '@execution/types';

import type {
  Phase,
  ParamsBuilder,
  ParamsSnapshot,
  FieldSetter,
  IdleShortfall,
  UseBatchRouteStateInput,
  UseBatchRouteStateReturn,
} from './types';
import { computeAllocQty, defaultStrategyFor, floorToLot, lotSizeOf } from './utils';
import { useBatchRouteInputs } from './use-batch-route-inputs';
import { useBatchRouteCatalog } from './use-batch-route-catalog';
import { useBatchRouteRows } from './use-batch-route-rows';
import { useBatchRoutePrefill } from './use-batch-route-prefill';
import { useBatchRouteWorkflow } from './use-batch-route-workflow';

export function useBatchRouteState(input: UseBatchRouteStateInput): UseBatchRouteStateReturn {
  const { orders, routes, open, onOpenChange, onComplete } = input;

  // ── Top-section inputs (tif / notes / quick-fill / time) ────────────────
  const {
    tif, setTif,
    notes, setNotes,
    customPct, setCustomPct,
    startTime, setStartTime,
    endTime, setEndTime,
    releaseTime, setReleaseTime,
  } = useBatchRouteInputs();

  // ── Broker selection + phase (composition layer) ────────────────────────
  const [selectedBrokers, setSelectedBrokers] = useState<string[]>([]);
  const [brokerStrategies, setBrokerStrategies] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>('configure');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [summary, setSummary] = useState<BatchOperationResult | null>(null);
  // Per-broker allocation ratios (%). Keyed by broker code.
  const [ratios, setRatios] = useState<Record<string, number>>({});

  // ── Broker ratio helpers ───────────────────────────────────────────────
  const ratioSum = useMemo(
    () => Object.values(ratios).reduce((s, v) => s + v, 0),
    [ratios],
  );
  const ratioTotalValid = ratioSum === 100;
  const setRatioForBroker = (broker: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0) return;
    setRatios(prev => ({ ...prev, [broker]: Math.round(value) }));
  };
  const resetRatios = () => {
    if (selectedBrokers.length === 0) return;
    const N = selectedBrokers.length;
    const base = Math.floor(100 / N);
    const rem = 100 - base * N;
    const next: Record<string, number> = {};
    selectedBrokers.forEach((b, i) => { next[b] = base + (i < rem ? 1 : 0); });
    setRatios(next);
  };

  // ── Refs ───────────────────────────────────────────────────────────────
  const prevBrokersRef = useRef<string[]>([]);
  const paramsBuildersRef = useRef<Map<string, ParamsBuilder>>(new Map());
  const paramsCacheRef = useRef<Map<string, ParamsSnapshot>>(new Map());
  const cacheKey = (broker: string, strategy: string) => `${broker}#${strategy}`;
  const fieldSettersRef = useRef<Map<string, FieldSetter>>(new Map());
  const prevOpenRef = useRef(false);

  // ── Ref-based registrations ────────────────────────────────────────────
  const registerFieldSetter = useCallback(
    (broker: string, setter: FieldSetter | null) => {
      if (setter === null) fieldSettersRef.current.delete(broker);
      else fieldSettersRef.current.set(broker, setter);
    },
    [],
  );
  const registerParamsBuilder = useCallback(
    (broker: string, builder: ParamsBuilder | null) => {
      if (builder === null) paramsBuildersRef.current.delete(broker);
      else paramsBuildersRef.current.set(broker, builder);
    },
    [],
  );

  // ── Catalog data (brokers / strategies / market mapping / param fields) ─
  const {
    allBrokers,
    visibleBrokers,
    strategiesFor,
    isBrokerAllowedFor,
    paramFields,
    paramFieldsError,
  } = useBatchRouteCatalog(orders);

  // ── Per-order rows + quick-fill actions ─────────────────────────────────
  const {
    rows,
    selectedOrders,
    orderMarkets,
    totalDestinations,
    routedAmountByOrder,
    routedAmountOf,
    effectiveRemainingOf,
    rowTotalQty,
    patchRow,
    patchAlloc,
    pruneBrokerAllocations,
    resetRows,
    applyPercentQty,
    applyPercentToBroker,
    applyTimeToAll,
    applyRatios,
    setRows,
  } = useBatchRouteRows({
    orders,
    routes,
    selectedBrokers,
    ratios,
    startTime,
    endTime,
    brokerStrategies,
    paramFields,
    paramFieldsError,
    fieldSettersRef,
    setError,
  });

  // ── Shadow prefill + rewrite reason ─────────────────────────────────────
  const {
    prefillUsed,
    prefillLoading,
    prefillMessage,
    prefillParams,
    shadowDecisionIds,
    rewriteReason,
    setRewriteReason,
    prefillFromShadow,
    resetPrefill,
  } = useBatchRoutePrefill({
    selectedOrders,
    setSelectedBrokers,
    setRatios,
    setBrokerStrategies,
  });

  // ── Validation gate ─────────────────────────────────────────────────────
  // 只做「硬约束」校验：至少一个目的地、币种/市场单一、整手、不超额度。
  // **不要求每单都分配满 idle**：未分配满的订单改为软提示（idleShortfalls），
  // 校验与提交都照常放行；未分配部分继续留在父单 idle 上。
  const canValidate = useMemo(() => {
    if (selectedOrders.length === 0) return false;
    if (prefillUsed && !rewriteReason) return false;
    if (selectedBrokers.length === 0) return false;
    if (orderMarkets.length > 1) return false;
    // 至少一个正数目的地。未分配的行（含整行 0）只进软提示，不在这里拦截。
    if (totalDestinations === 0) return false;
    for (const o of selectedOrders) {
      const r = rows[o.id];
      if (!r) return false;
      const lot = lotSizeOf(o);
      let total = 0;
      for (const b of selectedBrokers) {
        const q = computeAllocQty(r.allocations[b]);
        if (q <= 0) continue;
        if (lot > 1 && q % lot !== 0) return false;
        total += q;
      }
      if (total > effectiveRemainingOf(o)) return false;
    }
    return true;
  }, [selectedOrders, selectedBrokers, rows, effectiveRemainingOf, orderMarkets, prefillUsed, rewriteReason, totalDestinations]);

  // ── Idle shortfall (soft notice) ───────────────────────────────────────
  // 「没有选择全部 idle quantity」时只提示、不阻断：列出本次分配量 < 冻结 idle
  // 的选中订单（含 0 分配的行），由交易员自行决定是否补足或继续。
  const idleShortfalls = useMemo<IdleShortfall[]>(() => {
    const out: IdleShortfall[] = [];
    for (const o of selectedOrders) {
      const r = rows[o.id];
      if (!r) continue;
      const idle = effectiveRemainingOf(o);
      // 整手订单只能按 lot 取整分配，非整手尾巴不属于「可补足」的差额。
      const routable = floorToLot(idle, lotSizeOf(o));
      if (routable <= 0) continue;
      let allocated = 0;
      for (const b of selectedBrokers) {
        const a = r.allocations[b];
        // 与 runSubmit 的 buildRequest(false) 同口径：BLOCKED 目的地会被跳过。
        if (a?.status === 'BLOCKED') continue;
        allocated += computeAllocQty(a);
      }
      if (allocated >= routable) continue;
      out.push({
        orderId: o.id,
        symbol: o.symbol,
        allocated,
        idle: routable,
        remaining: routable - allocated,
      });
    }
    return out;
  }, [selectedOrders, selectedBrokers, rows, effectiveRemainingOf]);

  // ── Request building / validation / submit / result details ─────────────
  const {
    buildRequest,
    runValidation,
    runSubmit,
    close,
    editable,
    blockedDetails,
    failedDetails,
    warnDetails,
  } = useBatchRouteWorkflow({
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
  });

  // ── Ratio reconciliation on selectedBrokers change ─────────────────────
  useEffect(() => {
    if (!open) return;
    const prev = prevBrokersRef.current;
    if (
      prev.length === selectedBrokers.length &&
      prev.every((b, i) => b === selectedBrokers[i])
    ) return;
    prevBrokersRef.current = [...selectedBrokers];
    setRatios(prev => {
      const next = { ...prev };
      for (const b of selectedBrokers) {
        if (!(b in next)) next[b] = 0;
      }
      for (const b of Object.keys(next)) {
        if (!selectedBrokers.includes(b)) delete next[b];
      }
      const hasZero = selectedBrokers.some(b => (next[b] ?? 0) === 0);
      if (hasZero && selectedBrokers.length > 0) {
        const N = selectedBrokers.length;
        const base = Math.floor(100 / N);
        const rem = 100 - base * N;
        selectedBrokers.forEach((b_, i) => { next[b_] = base + (i < rem ? 1 : 0); });
      }
      return next;
    });
  }, [selectedBrokers, open]);

  // ── Reset on dialog open ────────────────────────────────────────────────
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setSelectedBrokers([]);
      setBrokerStrategies({});
      setTif('DAY');
      setNotes('');
      setError('');
      setPhase('configure');
      setProgress(0);
      setSummary(null);
      setCustomPct('100');
      setStartTime('');
      setEndTime('');
      setReleaseTime('');
      paramsBuildersRef.current.clear();
      paramsCacheRef.current.clear();
      resetPrefill();
      resetRows(orders);
    }
    prevOpenRef.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // ── 行/分配的对账改为**派生**（见 rows hook），此处只保留与 React 无关的附带清理 ──
  // 取消勾选券商时，把它已缓存的策略参数快照落盘、并移除其 builder。
  useEffect(() => {
    if (!open) return;
    for (const b of Array.from(paramsBuildersRef.current.keys())) {
      if (selectedBrokers.includes(b)) continue;
      const builder = paramsBuildersRef.current.get(b);
      const strat = brokerStrategies[b] || '';
      if (builder && strat) {
        try {
          const snap = builder();
          if (snap) paramsCacheRef.current.set(cacheKey(b, strat), snap);
        } catch { /* swallow */ }
      }
      paramsBuildersRef.current.delete(b);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBrokers, open]);

  // ── Mutations ───────────────────────────────────────────────────────────
  const toggleBroker = (b: string) => {
    const removing = selectedBrokers.includes(b);
    setSelectedBrokers(prev => {
      if (prev.includes(b)) return prev.filter(x => x !== b);
      return [...prev, b];
    });
    if (removing) {
      // 取消勾选时清掉各行该券商的分配槽：与派生视图「只含已选券商」一致，
      // 避免重新勾选时旧数量被复活（等价于原对账 effect 的剪枝）。
      // 事件回调内 setState，规则允许。
      pruneBrokerAllocations(b);
    }
    setBrokerStrategies(prev => {
      if (b in prev) return prev;
      const def = defaultStrategyFor(strategiesFor(b), b);
      return { ...prev, [b]: def };
    });
  };

  const setBrokerStrategy = (b: string, s: string) => {
    setBrokerStrategies(prev => ({ ...prev, [b]: s }));
    paramsBuildersRef.current.delete(b);
  };

  return {
    // Raw state
    selectedBrokers, brokerStrategies, tif, notes, rows, phase, error,
    progress, summary, customPct, startTime, endTime, releaseTime, ratios,
    // State setters
    setTif, setNotes, setCustomPct, setStartTime, setEndTime, setReleaseTime, setPhase,
    // Ratio helpers
    ratioSum, ratioTotalValid, setRatioForBroker, resetRatios,
    // Derived / computed
    routedAmountByOrder, routedAmountOf, effectiveRemainingOf, allBrokers, visibleBrokers,
    strategiesFor, isBrokerAllowedFor, selectedOrders, orderMarkets,
    totalDestinations, canValidate, idleShortfalls, blockedDetails, failedDetails, warnDetails,
    // Computed helpers
    computeAllocQty, rowTotalQty,
    // Mutations
    toggleBroker, setBrokerStrategy, patchRow, patchAlloc,
    // Quick-fill / ratio actions
    applyPercentQty, applyPercentToBroker, applyTimeToAll, applyRatios,
    // Workflow actions
    buildRequest, prefillFromShadow, prefillLoading, prefillUsed, prefillMessage,
    prefillParams, rewriteReason, setRewriteReason,
    runValidation, runSubmit, close,
    // Misc
    editable, registerParamsBuilder, registerFieldSetter, paramsCacheRef, cacheKey,
  };
}
