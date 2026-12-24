import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Order, Route } from '@execution/types';
import { ORDER_GROUP_BY_LABELS, type OrderGroupByValue } from '@execution/lib';
import {
  CONDITION_DEFS,
  DEFAULT_CONDITIONS,
  getOrderFlags,
  type ConditionId,
  type BoolConditionConfig,
  type ConditionConfig,
  type MonitorConditions,
} from '@execution/lib/monitor-conditions';
import { partitionMonitorOrders } from '@execution/lib/monitor-alerts';
import { buildPreviewOrder } from '@execution/lib/interval-series';
import type { CondGroup, SortConfig, SortField, Subgroup } from './types';

// ── Sort helper（普通条件组与 Critical/Lazy 固定组共用同一排序口径）──
function sortOrders(orders: Order[], sortConfig: SortConfig, conditions: MonitorConditions): Order[] {
  const { field, direction } = sortConfig;
  if (!field) return orders;
  return [...orders].sort((a, b) => {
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
}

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
    'c:__incomplete__',
    'c:__lazy__',
    ...CONDITION_DEFS.map(d => `c:${d.id}`),
  ]),
);

// ── Unified partitions：隐藏 COMPLETED/SUSPENDED，并统一告警计数口径 ──────
const {
  visibleOrders,
  criticalOrders,
  lazyOrders,
  conditionOrders,
  incompleteOrders,
  auxiliaryMissingOrders,
  missingFieldsByOrderId,
  incompleteFieldCounts,
  auxiliaryFieldCounts,
  lazyCtx,
  alertCount,
} = useMemo(
  () => partitionMonitorOrders(allOrders, allRoutes, conditions),
  [allOrders, allRoutes, conditions],
);

const totalAlerts = alertCount;
const visibleOrderCount = visibleOrders.length;

const sortedCriticalOrders = useMemo(
  () => sortOrders(criticalOrders, sortConfig, conditions),
  [criticalOrders, sortConfig, conditions],
);
const sortedIncompleteOrders = useMemo(
  () => sortOrders(incompleteOrders.map((item) => item.order), sortConfig, conditions),
  [incompleteOrders, sortConfig, conditions],
);
const sortedLazyOrders = useMemo(
  () => sortOrders(lazyOrders, sortConfig, conditions),
  [lazyOrders, sortConfig, conditions],
);

// Report unified alert count upward (Tab badge) — same口径 as card header and toolbar.
useEffect(() => {
  onExceptionCountChange?.(alertCount);
}, [alertCount, onExceptionCountChange]);

// ── Sort all flagged orders once ──────────────────────────────────────────
const sortedFlagged = useMemo(
  () => sortOrders(conditionOrders, sortConfig, conditions),
  [conditionOrders, sortConfig, conditions],
);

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
  if (sortedCriticalOrders.length > 0) {
    result.push({
      conditionId: '__critical__' as ConditionId,
      label: `\u26a0 Critical (REJECTED / PENDING_CANCEL)`,
      color: 'text-red-700',
      bgColor: 'bg-red-100',
      count: sortedCriticalOrders.length,
      subgroups: makeSubgroups(sortedCriticalOrders),
    });
  }
  if (sortedIncompleteOrders.length > 0) {
    result.push({
      conditionId: '__incomplete__' as ConditionId,
      label: `\u26a0 Data Incomplete (missing monitor inputs)`,
      color: 'text-amber-700',
      bgColor: 'bg-amber-100',
      count: sortedIncompleteOrders.length,
      subgroups: makeSubgroups(sortedIncompleteOrders),
    });
  }
  if (sortedLazyOrders.length > 0 && conditions.lazy?.enabled) {
    result.push({
      conditionId: '__lazy__' as ConditionId,
      label: `Lazy Orders (status not {WORKING, QUEUED, FILLED} or idle share > 0)`,
      color: 'text-sky-700',
      bgColor: 'bg-sky-100',
      count: sortedLazyOrders.length,
      subgroups: makeSubgroups(sortedLazyOrders),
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
}, [conditions, sortedFlagged, groupBy, sortedCriticalOrders, sortedIncompleteOrders, sortedLazyOrders]);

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
    visibleOrderCount,
    incompleteOrders,
    auxiliaryMissingOrders,
    incompleteFieldCounts,
    auxiliaryFieldCounts,
    missingFieldsByOrderId,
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
