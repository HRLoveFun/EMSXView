import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Order, Route } from '@execution/types';
import {
  computeIdleShareByOrder,
  isLazyOrder,
  type LazyContext,
} from '@execution/lib/health-palette';
import { ORDER_GROUP_BY_LABELS, type OrderGroupByValue } from '@execution/lib';
import {
  CONDITION_DEFS,
  DEFAULT_CONDITIONS,
  getOrderFlags,
  matchesAnyCondition,
  type ConditionId,
  type BoolConditionConfig,
  type ConditionConfig,
  type MonitorConditions,
} from '@execution/lib/monitor-conditions';
import { buildPreviewOrder } from '@execution/lib/interval-series';
import type { CondGroup, SortConfig, SortField, Subgroup } from './types';

export function useMonitorBoardModel({
  allOrders,
  allRoutes,
  conditions,
  onConditionsChange,
  onExceptionCountChange,
}: {
  allOrders: Order[];
  allRoutes: Route[];
  conditions: MonitorConditions;
  onConditionsChange: (conditions: MonitorConditions) => void;
  onExceptionCountChange?: (count: number) => void;
}) {
// ── Condition helpers ──────────────────────────────────────────────────────
const resetConditions = useCallback(() => {
  onConditionsChange(structuredClone(DEFAULT_CONDITIONS));
}, [onConditionsChange]);

// ── Sort / Subgroup state ─────────────────────────────────────────────────
const [sortConfig, setSortConfig] = useState<SortConfig>({ field: null, direction: 'asc' });
const [groupBy, setGroupBy] = useState<OrderGroupByValue>('exchange');
// 057 DL-30：点击 symbol 打开执行区间量价面板
const [intervalOrder, setIntervalOrder] = useState<Order | null>(null);
// 开发预览入口（仅 dev server；生产构建不显示）
const previewOrder = useMemo<Order | null>(
  () => (import.meta.env.DEV ? buildPreviewOrder() : null),
  [],
);
const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
  () => new Set([
    'c:__critical__',
    'c:__lazy__',
    ...CONDITION_DEFS.map(d => `c:${d.id}`),
  ]),
);

// ── Total unique alert count ──────────────────────────────────────────────
const totalAlerts = useMemo(
  () => allOrders.filter(o => matchesAnyCondition(o, conditions)).length,
  [allOrders, conditions],
);

// ── Lazy / critical context (shared across health resolution + synthetic groups) ──
// idle = 父单剩余量 − 在途路由量（Σ pending route.working）。
// 曾误用「总量 − route.amount」，会把已成交部分当成 idle，导致部分成交的
// 订单被误判为 Lazy。口径统一收敛到 computeIdleShareByOrder。
const idleShareByOrderId = useMemo(
  () => computeIdleShareByOrder(allOrders, allRoutes),
  [allOrders, allRoutes],
);

const lazyCtx = useMemo<LazyContext>(() => ({ idleShareByOrderId }), [idleShareByOrderId]);

const criticalOrders = useMemo(
  () => allOrders.filter(o => o.status === 'REJECTED' || o.status === 'PENDING_CANCEL'),
  [allOrders],
);
const lazyOrders = useMemo(
  () => allOrders.filter(o => isLazyOrder(o, lazyCtx)),
  [allOrders, lazyCtx],
);

// Report exception count upward (for Tab badges). Includes critical + condition-hit.
useEffect(() => {
  if (!onExceptionCountChange) return;
  const exceptions = new Set<string>();
  for (const o of criticalOrders) exceptions.add(o.id);
  for (const o of allOrders) if (matchesAnyCondition(o, conditions)) exceptions.add(o.id);
  onExceptionCountChange(exceptions.size);
}, [criticalOrders, allOrders, conditions, onExceptionCountChange]);

// ── Sort all flagged orders once ──────────────────────────────────────────
const sortedFlagged = useMemo(() => {
  const flagged = allOrders.filter(o => matchesAnyCondition(o, conditions));
  const { field, direction } = sortConfig;
  if (!field) return flagged;
  return [...flagged].sort((a, b) => {
    let va: unknown, vb: unknown;
    if (field === 'flagCount') {
      va = getOrderFlags(a, conditions).length;
      vb = getOrderFlags(b, conditions).length;
    } else {
      va = a[field]; vb = b[field];
    }
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string' && typeof vb === 'string')
      return direction === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
    if (typeof va === 'number' && typeof vb === 'number')
      return direction === 'asc' ? va - vb : vb - va;
    return 0;
  });
}, [allOrders, conditions, sortConfig]);

// ── Condition-first grouping with optional subgroups ──────────────────────
const condGroups = useMemo<CondGroup[]>(() => {
  const result: CondGroup[] = [];

  // ── Synthetic pinned groups (always first) ──
  const makeSubgroups = (orders: Order[]): Subgroup[] => {
    if (orders.length === 0) return [];
    if (groupBy === 'none') return [{ key: '__all__', label: '', orders }];
    const map = new Map<string, Order[]>();
    for (const o of orders) {
      const k = String((o as unknown as Record<string, unknown>)[groupBy] ?? '(empty)');
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(o);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, orders]) => ({ key, label: `${ORDER_GROUP_BY_LABELS[groupBy]}: ${key}`, orders }));
  };
  if (criticalOrders.length > 0) {
    result.push({
      conditionId: '__critical__' as ConditionId,
      label: `\u26a0 Critical (REJECTED / PENDING_CANCEL)`,
      color: 'text-red-700',
      bgColor: 'bg-red-100',
      count: criticalOrders.length,
      subgroups: makeSubgroups(criticalOrders),
    });
  }
  if (lazyOrders.length > 0 && conditions.lazy?.enabled) {
    result.push({
      conditionId: '__lazy__' as ConditionId,
      label: `Lazy Orders (status not {WORKING, QUEUED, COMPLETED, FILLED, SUSPENDED} or idle share > 0)`,
      color: 'text-sky-700',
      bgColor: 'bg-sky-100',
      count: lazyOrders.length,
      subgroups: makeSubgroups(lazyOrders),
    });
  }

  for (const def of CONDITION_DEFS) {
    const cfg = conditions[def.id];
    if (!cfg.enabled) continue;

    const matching = sortedFlagged.filter(o => {
      if (def.isBool) {
        const boolCfg = cfg as BoolConditionConfig;
        return def.test(o, 0, boolCfg.value);
      }
      return def.test(o, (cfg as ConditionConfig).threshold);
    });
    if (matching.length === 0) continue;

    let subgroups: Subgroup[];
    if (groupBy === 'none') {
      subgroups = [{ key: '__all__', label: '', orders: matching }];
    } else {
      const map = new Map<string, Order[]>();
      for (const o of matching) {
        const k = String((o as unknown as Record<string, unknown>)[groupBy] ?? '(empty)');
        if (!map.has(k)) map.set(k, []);
        map.get(k)!.push(o);
      }
      subgroups = Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, orders]) => ({ key, label: `${ORDER_GROUP_BY_LABELS[groupBy]}: ${key}`, orders }));
    }

    result.push({
      conditionId: def.id,
      label: def.groupLabel((cfg as ConditionConfig).threshold),
      color: def.color,
      bgColor: def.bgColor,
      count: matching.length,
      subgroups,
    });
  }
  return result;
}, [conditions, sortedFlagged, groupBy, criticalOrders, lazyOrders]);

// ── Expand / collapse ─────────────────────────────────────────────────────
const toggleKey = useCallback((key: string) => {
  setExpandedKeys(prev => {
    const n = new Set(prev);
    if (n.has(key)) n.delete(key); else n.add(key);
    return n;
  });
}, []);

const handleGroupByChange = useCallback((v: OrderGroupByValue) => {
  setGroupBy(v);
  // Keep condition-level keys, drop subgroup keys
  setExpandedKeys(prev => {
    const n = new Set<string>();
    for (const k of prev) { if (k.startsWith('c:')) n.add(k); }
    return n;
  });
}, []);

// ── Sort ──────────────────────────────────────────────────────────────────
const toggleSort = useCallback((field: SortField) => {
  setSortConfig(prev =>
    prev.field === field
      ? { field, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
      : { field, direction: 'asc' },
  );
}, []);

  return {
    sortConfig,
    groupBy,
    intervalOrder,
    setIntervalOrder,
    previewOrder,
    expandedKeys,
    totalAlerts,
    lazyCtx,
    criticalOrders,
    lazyOrders,
    sortedFlagged,
    condGroups,
    toggleKey,
    handleGroupByChange,
    toggleSort,
    resetConditions,
  };
}
