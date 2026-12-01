/**
 * useBatchRouteRows — per-order row state, derived views, and row mutations.
 *
 * 拆分自 use-batch-route-state.ts（OE-07 债务清理）：rowState / idleByOrder
 * （2 个 useState）+ rows 派生、routed/effective、patch/apply* 等行操作。
 * 行为与原 hook 完全一致。
 */

import { useCallback, useMemo, useState } from 'react';
import type { Order, Route } from '@execution/types';
import type { BrokerParamFields } from '@execution/types';
import { deriveMarketKey } from '@execution/hooks/use-market-broker-mapping';
import { timeFieldsFor } from '@execution/hooks/use-broker-param-fields';
import { isValidTimeFormat } from '@execution/data/broker-common-params';

import {
  PENDING_ROUTE_STATUSES,
  type AllocState,
  type RowState,
  type FieldSetter,
} from './types';
import {
  computeAllocQty,
  lotSizeOf,
  floorToLot,
  equalSplit,
  remainingOf,
} from './utils';

export interface UseBatchRouteRowsArgs {
  orders: Order[];
  routes?: Route[];
  selectedBrokers: string[];
  ratios: Record<string, number>;
  startTime: string;
  endTime: string;
  brokerStrategies: Record<string, string>;
  paramFields: BrokerParamFields | null;
  paramFieldsError: string;
  fieldSettersRef: React.MutableRefObject<Map<string, FieldSetter>>;
  setError: React.Dispatch<React.SetStateAction<string>>;
}

export function useBatchRouteRows({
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
}: UseBatchRouteRowsArgs) {
  // ── Per-order state ─────────────────────────────────────────────────────
  // 行的「可写来源」：打开时初始化 + 用户编辑 + 校验/提交结果回填。
  // 对外读取一律走下方派生的 rows 视图（保证「每个订单都有一行」等不变量）。
  const [rowState, setRows] = useState<Record<string, RowState>>({});

  // ── Routed (pending) quantity per parent order ────────────────────────
  //  Sum of each pending route's `working`, keyed by parent sequence. Only
  //  statuses in PENDING_ROUTE_STATUSES still consume parent capacity —
  //  terminal routes (FILLED/CANCEL/DONE/REJECTED…) release their amount back
  //  to idle.
  //
  //  口径必须与后端 batch_route_service._validate_split_totals 完全一致：
  //  effective = max(0, order.remainingQuantity − Σ pending route.working)
  //  这里扣 `working` 而非 `amount`：route.amount = working + 已成交，而父单
  //  remainingQuantity 已经扣掉了子路由的成交量，若前端再按 amount 扣减就会
  //  对已成交部分二次扣减，导致可路由额度被低估。
  const routedAmountByOrder = useMemo(() => {
    const map: Record<string, number> = {};
    if (!routes || routes.length === 0) return map;
    for (const r of routes) {
      if (!PENDING_ROUTE_STATUSES.has(r.status)) continue;
      const oid = String(r.sequence);
      const w = Number(r.working ?? 0);
      if (!Number.isFinite(w) || w <= 0) continue;
      map[oid] = (map[oid] ?? 0) + w;
    }
    return map;
  }, [routes]);

  /** 已在途（pending）的路由量，用于 UI 展示 "remain − routed = idle" 的分解。 */
  const routedAmountOf = useCallback(
    (o: Order): number => routedAmountByOrder[o.id] ?? 0,
    [routedAmountByOrder],
  );

  //  Idle shares are locked at dialog-open time: the streaming `routes` feed
  //  keeps updating as batch routing proceeds, but allocation capacity must
  //  stay frozen so already-computed splits don't shift mid-flight.
  const [idleByOrder, setIdleByOrder] = useState<Record<string, number>>({});

  /**
   * 每单可路由额度（idle）= 父单剩余量 − 在途路由量。
   * 注意基数取 remaining 而非 quantity，否则部分成交的订单会把已成交量
   * 当成可路由额度，前端放行、后端 BLOCK。
   */
  const effectiveRemainingOf = useCallback(
    (o: Order): number => idleByOrder[o.id] ?? 0,
    [idleByOrder],
  );

  // ── Selectors ───────────────────────────────────────────────────────────
  /**
   * rows 视图（由 orders / 可写 rowState / selectedBrokers 派生）—— T12 第二步。
   *
   * 不变量（此前由两个 effect 内的 setRows 对账维持，现改为读侧保证）：
   * 1. **每个订单都有一行**：列表新增订单自动出现在视图里（默认 `selected:false`）；
   *    消失的订单自动消失（rowState 中的残留不影响读取）。
   * 2. **只含当前选中的 broker**：取消勾选即从视图移除（槽位在 rowState 中保留，
   *    由 toggleBroker 在取消勾选时清除，行为与原先的剪枝一致）。
   * 3. **缺省值补齐**：未编辑过的槽位为 `{ qty:'0', violations: [] }`。
   *
   * 「打开时存在的订单默认选中」由打开时写入的 rowState 承担（见 reset effect）。
   */
  const rows = useMemo(() => {
    const next: Record<string, RowState> = {};
    for (const o of orders) {
      const r = rowState[o.id];
      const allocations: Record<string, AllocState> = {};
      for (const b of selectedBrokers) {
        allocations[b] = r?.allocations[b] ?? { qty: '0', violations: [] };
      }
      next[o.id] = { selected: r?.selected ?? false, allocations };
    }
    return next;
  }, [orders, rowState, selectedBrokers]);

  const selectedOrders = useMemo(
    () => orders.filter(o => rows[o.id]?.selected),
    [orders, rows],
  );

  const orderMarkets = useMemo(() => {
    const m = new Set<string>();
    for (const o of selectedOrders) {
      const key = deriveMarketKey(o.exchange, o.currency);
      if (key) m.add(key);
    }
    return Array.from(m);
  }, [selectedOrders]);

  const rowTotalQty = (r: RowState): number =>
    Object.values(r.allocations).reduce((acc, a) => acc + computeAllocQty(a), 0);

  const totalDestinations = useMemo(() => {
    let c = 0;
    for (const o of selectedOrders) {
      const r = rows[o.id];
      if (!r) continue;
      for (const b of selectedBrokers) {
        if (computeAllocQty(r.allocations[b]) > 0) c += 1;
      }
    }
    return c;
  }, [selectedOrders, rows, selectedBrokers]);

  // ── Mutations ───────────────────────────────────────────────────────────
  // 写入以**派生视图**为基准：新订单（尚未写入 rowState）也能被正确编辑
  const patchRow = (oid: string, patch: Partial<RowState>) =>
    setRows(prev => ({ ...prev, [oid]: { ...(prev[oid] ?? rows[oid]), ...patch } }));

  const patchAlloc = (oid: string, broker: string, patch: Partial<AllocState>) => {
    const base = rows[oid];
    if (!base) return;
    const cur = base.allocations[broker];
    if (!cur) return;
    setRows(prev => ({
      ...prev,
      [oid]: {
        ...base,
        allocations: { ...base.allocations, [broker]: { ...cur, ...patch } },
      },
    }));
  };

  /** 取消勾选券商时清掉各行该券商的分配槽（toggleBroker 调用）。 */
  const pruneBrokerAllocations = (b: string) => {
    // 与派生视图「只含已选券商」一致，避免重新勾选时旧数量被复活
    //（等价于原对账 effect 的剪枝）。事件回调内 setState，规则允许。
    setRows(prev => {
      const next = { ...prev };
      for (const [oid, r] of Object.entries(next)) {
        if (!(b in r.allocations)) continue;
        const rest = { ...r.allocations };
        delete rest[b];
        next[oid] = { ...r, allocations: rest };
      }
      return next;
    });
  };

  /** 打开对话框时初始化每一行，并冻结每单 idle 额度。 */
  const resetRows = useCallback((orderList: Order[]) => {
    const init: Record<string, RowState> = {};
    const idle: Record<string, number> = {};
    for (const o of orderList) {
      init[o.id] = { selected: true, allocations: {} };
      const routed = routedAmountByOrder[o.id] ?? 0;
      idle[o.id] = Math.max(0, remainingOf(o) - routed);
    }
    setIdleByOrder(idle);
    setRows(init);
  }, [routedAmountByOrder]);

  // ── Quick-fill actions ──────────────────────────────────────────────────
  const applyPercentQty = (pct: number) => {
    if (selectedBrokers.length === 0) {
      setError('Pick at least one broker first.');
      return;
    }
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      setError('Please enter a percentage between 1 and 100.');
      return;
    }
    setError('');
    setRows(prev => {
      const next: Record<string, RowState> = { ...prev };
      // 以派生视图为迭代源：列表新增的订单也在批量填充范围内
      for (const [oid, r] of Object.entries(rows)) {
        if (!r.selected) continue;
        const o = orders.find(x => x.id === oid);
        if (!o) continue;
        const lot = lotSizeOf(o);
        const target = floorToLot((effectiveRemainingOf(o) * pct) / 100, lot);
        const splits = equalSplit(target, lot, selectedBrokers.length);
        const allocs: Record<string, AllocState> = { ...r.allocations };
        selectedBrokers.forEach((b, i) => {
          const cur = allocs[b];
          allocs[b] = {
            qty: String(splits[i] ?? 0),
            violations: cur?.violations ?? [],
            status: cur?.status,
            message: cur?.message,
            routeId: cur?.routeId,
          };
        });
        next[oid] = { ...r, allocations: allocs };
      }
      return next;
    });
  };

  const applyPercentToBroker = (broker: string, pct: number) => {
    if (!selectedBrokers.includes(broker)) {
      setError(`Pick broker ${broker} first.`);
      return;
    }
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      setError('Please pick a percentage between 1 and 100.');
      return;
    }
    setError('');
    setRows(prev => {
      const next: Record<string, RowState> = { ...prev };
      // 以派生视图为迭代源：列表新增的订单也在批量填充范围内
      for (const [oid, r] of Object.entries(rows)) {
        if (!r.selected) continue;
        const o = orders.find(x => x.id === oid);
        if (!o) continue;
        const lot = lotSizeOf(o);
        const target = floorToLot((effectiveRemainingOf(o) * pct) / 100, lot);
        const cur = r.allocations[broker];
        next[oid] = {
          ...r,
          allocations: {
            ...r.allocations,
            [broker]: {
              qty: String(target),
              violations: cur?.violations ?? [],
              status: cur?.status,
              message: cur?.message,
              routeId: cur?.routeId,
            },
          },
        };
      }
      return next;
    });
  };

  const applyTimeToAll = () => {
    if (selectedBrokers.length === 0) {
      setError('Pick at least one broker first.');
      return;
    }
    if (!paramFields) {
      setError(paramFieldsError || 'Broker parameter registry unavailable; time fields cannot be auto-filled.');
      return;
    }
    if (startTime && !isValidTimeFormat(startTime)) {
      setError('Start time must be in HH:MM:SS format.');
      return;
    }
    if (endTime && !isValidTimeFormat(endTime)) {
      setError('End time must be in HH:MM:SS format.');
      return;
    }
    if (!startTime && !endTime) {
      setError('Enter a start time and/or end time.');
      return;
    }
    setError('');
    for (const b of selectedBrokers) {
      const strat = brokerStrategies[b] || '';
      const setter = fieldSettersRef.current.get(b);
      if (!setter) continue;
      const fields = timeFieldsFor(paramFields, b, strat);
      if (startTime && fields.start) setter(fields.start, startTime);
      if (endTime && fields.end) setter(fields.end, endTime);
    }
  };

  const applyRatios = () => {
    if (selectedBrokers.length === 0 || selectedOrders.length === 0) return;
    setRows(prev => {
      const next: Record<string, RowState> = { ...prev };
      // 以派生视图为迭代源：列表新增的订单也在批量填充范围内
      for (const [oid, r] of Object.entries(rows)) {
        if (!r.selected) continue;
        const o = orders.find(x => x.id === oid);
        if (!o) continue;
        const remain = effectiveRemainingOf(o);
        const lot = lotSizeOf(o);
        const totalLots = Math.floor(remain / lot);
        const allocs: Record<string, AllocState> = {};
        if (totalLots <= 0) {
          selectedBrokers.forEach(b => {
            const cur = r.allocations[b];
            allocs[b] = {
              qty: '0',
              violations: cur?.violations ?? [],
              status: cur?.status,
              message: cur?.message,
              routeId: cur?.routeId,
            };
          });
        } else {
          const rawLots = selectedBrokers.map(b => (ratios[b] ?? 0) / 100 * totalLots);
          const baseLots = rawLots.map(v => Math.floor(v));
          const used = baseLots.reduce((s, v) => s + v, 0);
          const extra = totalLots - used;

          if (extra > 0) {
            const indices = selectedBrokers
              .map((_, i) => i)
              .sort((a, b) => (rawLots[b] - baseLots[b]) - (rawLots[a] - baseLots[a]));
            for (let i = 0; i < extra; i++) baseLots[indices[i]] += 1;
          }

          selectedBrokers.forEach((b, i) => {
            const cur = r.allocations[b];
            allocs[b] = {
              qty: String(baseLots[i] * lot),
              violations: cur?.violations ?? [],
              status: cur?.status,
              message: cur?.message,
              routeId: cur?.routeId,
            };
          });
        }
        next[oid] = { ...r, allocations: allocs };
      }
      return next;
    });
  };

  return {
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
  };
}
