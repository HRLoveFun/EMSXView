/**
 * Shared monitor-condition types, defaults, persistence, and matchers.
 * Used by MonitorBoard (condition panel) and App (toolbar alert count).
 */
import type { Order } from '@execution/types'
import { readStorageItem, readStoredJson, writeStoredJson } from '@shared/lib/storage';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ConditionConfig {
  enabled: boolean;
  threshold: number;
}

export interface BoolConditionConfig {
  enabled: boolean;
  value: boolean;
}

export interface MonitorConditions {
  dollarValueHigh:  ConditionConfig;
  qtyAdvRatio:      ConditionConfig;
  oddLot:          BoolConditionConfig;  // Odd lot orders (quantity < 100)
  pctChangeBuy:     ConditionConfig;
  pctChangeSell:    ConditionConfig;
  pctChangeSellUp:  ConditionConfig;  // %Chg > t% (Sell)
  pctChangeBuyDown: ConditionConfig;  // %Chg < -t% (Buy)
  dollarValueLow:   ConditionConfig;
  /**
   * Lazy order surfacing (evaluated in MonitorBoard with LazyContext — not part
   * of CONDITION_DEFS because it needs runtime context). When enabled, lazy
   * orders appear as a pinned synthetic group on the Monitor Board; when
   * disabled the synthetic group is hidden.
   */
  lazy:            BoolConditionConfig;
}

export type ConditionId = keyof MonitorConditions;

// ─── Defaults ────────────────────────────────────────────────────────────────

export const DEFAULT_CONDITIONS: MonitorConditions = {
  dollarValueHigh:  { enabled: true, threshold: 49_000_000 },
  qtyAdvRatio:      { enabled: true, threshold: 5 },
  oddLot:          { enabled: true, value: true },  // Default: show odd lot orders
  pctChangeBuy:     { enabled: true, threshold: 4.5 },
  pctChangeSell:    { enabled: true, threshold: 4.5 },
  pctChangeSellUp:  { enabled: true, threshold: 4.5 },
  pctChangeBuyDown: { enabled: true, threshold: 4.5 },
  dollarValueLow:   { enabled: true, threshold: 10_000 },
  lazy:            { enabled: true, value: true },  // Default: show lazy orders
};

// ─── Persistence ─────────────────────────────────────────────────────────────

const STORAGE_KEY = 'emsx-monitor-conditions';

/**
 * DL-15：MonitorBoard 阈值改由服务端统一下发（版本化），localStorage 只保留
 * 用户显式自定义。首次使用（无本地自定义）时以服务端数值为默认。
 */
export function hasSavedConditions(): boolean {
  return readStorageItem(STORAGE_KEY) !== null;
}

interface ServerThresholds {
  version?: string;
  monitor?: Partial<Record<ConditionId, number>>;
}

/** 以服务端数值覆盖数值型阈值（不动 enabled 开关；忽略未知键与非数值）。 */
export function applyServerThresholds(
  conditions: MonitorConditions,
  server: ServerThresholds | null | undefined,
): MonitorConditions {
  const monitor = (server?.monitor ?? {}) as Record<string, unknown>;
  const num = (key: string, fallback: number): number => {
    const value = monitor[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    dollarValueHigh:  { ...conditions.dollarValueHigh,  threshold: num('dollarValueHigh',  conditions.dollarValueHigh.threshold) },
    qtyAdvRatio:      { ...conditions.qtyAdvRatio,      threshold: num('qtyAdvRatio',      conditions.qtyAdvRatio.threshold) },
    oddLot:           { ...conditions.oddLot },
    pctChangeBuy:     { ...conditions.pctChangeBuy,     threshold: num('pctChangeBuy',     conditions.pctChangeBuy.threshold) },
    pctChangeSell:    { ...conditions.pctChangeSell,    threshold: num('pctChangeSell',    conditions.pctChangeSell.threshold) },
    pctChangeSellUp:  { ...conditions.pctChangeSellUp,  threshold: num('pctChangeSellUp',  conditions.pctChangeSellUp.threshold) },
    pctChangeBuyDown: { ...conditions.pctChangeBuyDown, threshold: num('pctChangeBuyDown', conditions.pctChangeBuyDown.threshold) },
    dollarValueLow:   { ...conditions.dollarValueLow,   threshold: num('dollarValueLow',   conditions.dollarValueLow.threshold) },
    lazy:             { ...conditions.lazy },
  };
}

export function loadConditions(): MonitorConditions {
  const isConditionsObject = (value: unknown): value is Partial<MonitorConditions> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const p = readStoredJson<Partial<MonitorConditions>>(STORAGE_KEY, {}, isConditionsObject);
  return {
    dollarValueHigh:  { ...DEFAULT_CONDITIONS.dollarValueHigh,  ...p.dollarValueHigh },
    qtyAdvRatio:      { ...DEFAULT_CONDITIONS.qtyAdvRatio,      ...p.qtyAdvRatio },
    oddLot:           { ...DEFAULT_CONDITIONS.oddLot,           ...p.oddLot },
    pctChangeBuy:     { ...DEFAULT_CONDITIONS.pctChangeBuy,     ...p.pctChangeBuy },
    pctChangeSell:    { ...DEFAULT_CONDITIONS.pctChangeSell,    ...p.pctChangeSell },
    pctChangeSellUp:  { ...DEFAULT_CONDITIONS.pctChangeSellUp,  ...p.pctChangeSellUp },
    pctChangeBuyDown: { ...DEFAULT_CONDITIONS.pctChangeBuyDown, ...p.pctChangeBuyDown },
    dollarValueLow:   { ...DEFAULT_CONDITIONS.dollarValueLow,   ...p.dollarValueLow },
    lazy:             { ...DEFAULT_CONDITIONS.lazy,             ...p.lazy },
  };
}

export function saveConditions(c: MonitorConditions): void {
  writeStoredJson(STORAGE_KEY, c);
}

// ─── Condition definitions ───────────────────────────────────────────────────

function fmtThreshold(v: number): string {
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${parseFloat(m.toFixed(1))}M`;
  }
  if (v >= 1_000) {
    const k = v / 1_000;
    return Number.isInteger(k) ? `${k}K` : `${parseFloat(k.toFixed(1))}K`;
  }
  return v.toLocaleString();
}

interface ConditionDef {
  id: ConditionId;
  label: string;
  unit: string;
  groupLabel: (threshold: number) => string;
  color: string;
  bgColor: string;
  test: (order: Order, threshold: number, boolValue?: boolean) => boolean;
  isBool?: boolean;  // True for boolean conditions without threshold
  boolValue?: boolean;  // The boolean value to test against (for isBool conditions)
}

export const CONDITION_DEFS: ConditionDef[] = [
  {
    id: 'dollarValueHigh',
    label: '$Value >',
    unit: '',
    groupLabel: t => `$Value > ${fmtThreshold(t)}`,
    color: 'text-red-700',
    bgColor: 'bg-red-100',
    test: (o, t) => { const dv = o.dollarValueUsd; return dv != null && dv > t; },
  },
  {
    id: 'qtyAdvRatio',
    label: 'Qty/ADV >',
    unit: '%',
    groupLabel: t => `Qty/ADV > ${t}%`,
    color: 'text-violet-700',
    bgColor: 'bg-violet-100',
    test: (o, t) => o.adv5d != null && o.adv5d > 0 && (o.quantity / o.adv5d) * 100 > t,
  },
  {
    id: 'oddLot',
    label: 'Odd Lot (JP)',
    unit: '',
    groupLabel: () => 'Odd Lot (JP)',
    color: 'text-blue-700',
    bgColor: 'bg-blue-100',
    test: (o: Order, threshold: number) => {
      void threshold;
      // isOddLot is computed by backend based on PX_ROUND_LOT_SIZE
      // Only applies to Japan market (JP exchange)
      return o.isOddLot === true;
    },
    isBool: true,
    boolValue: true,
  },
  {
    id: 'pctChangeBuy',
    label: '%Chg >',
    unit: '% (Buy)',
    groupLabel: t => `%Chg > ${t}% (Buy)`,
    color: 'text-rose-700',
    bgColor: 'bg-rose-100',
    test: (o, t) => o.pctChange != null && o.side === 'BUY' && o.pctChange > t,
  },
  {
    id: 'pctChangeSell',
    label: '%Chg < \u2212',
    unit: '% (Sell)',
    groupLabel: t => `%Chg < \u2212${t}% (Sell)`,
    color: 'text-rose-700',
    bgColor: 'bg-rose-100',
    test: (o, t) => o.pctChange != null && o.side === 'SELL' && o.pctChange < -t,
  },
  {
    id: 'pctChangeSellUp',
    label: '%Chg >',
    unit: '% (Sell)',
    groupLabel: t => `%Chg > ${t}% (Sell)`,
    color: 'text-emerald-700',
    bgColor: 'bg-emerald-100',
    test: (o, t) => o.pctChange != null && o.side === 'SELL' && o.pctChange > t,
  },
  {
    id: 'pctChangeBuyDown',
    label: '%Chg < \u2212',
    unit: '% (Buy)',
    groupLabel: t => `%Chg < \u2212${t}% (Buy)`,
    color: 'text-emerald-700',
    bgColor: 'bg-emerald-100',
    test: (o, t) => o.pctChange != null && o.side === 'BUY' && o.pctChange < -t,
  },
  {
    id: 'dollarValueLow',
    label: '$Value <',
    unit: '',
    groupLabel: t => `$Value < ${fmtThreshold(t)}`,
    color: 'text-amber-700',
    bgColor: 'bg-amber-100',
    test: (o, t) => { const dv = o.dollarValueUsd; return dv != null && dv < t; },
  },
];

// ─── Visibility ──────────────────────────────────────────────────────────────

/** Monitor 页面不展示的终态/暂停订单状态 */
export const MONITOR_HIDDEN_STATUSES: ReadonlySet<Order['status']> = new Set([
  'COMPLETED',
  'SUSPENDED',
]);

/** 订单是否应在 Monitor 页面展示（过滤 COMPLETED / SUSPENDED） */
export function isMonitorVisibleOrder(order: Order): boolean {
  return !MONITOR_HIDDEN_STATUSES.has(order.status);
}

// ─── Matchers ────────────────────────────────────────────────────────────────

// ── Missing monitor inputs ──────────────────────────────────────────────────

const pctConditionEnabledForSide = (
  conditions: MonitorConditions,
  side: Order['side'],
): boolean => (
  side === 'BUY'
    ? Boolean(conditions.pctChangeBuy?.enabled || conditions.pctChangeBuyDown?.enabled)
    : Boolean(conditions.pctChangeSell?.enabled || conditions.pctChangeSellUp?.enabled)
);

/** 核心行情字段缺失：订单整体无法可靠评估，进入 Data Incomplete；其余缺失仅作辅助条件缺口提示。 */
export const CORE_MISSING_MONITOR_FIELDS: ReadonlySet<string> = new Set(['$Value', '%Change', 'FX Rate']);

/**
 * 检查订单是否缺少当前启用条件所需的字段。
 * 缺失字段会导致条件静默判为 false，必须显式提示而不是当作“未命中”。
 * %Change 条件按买卖方向生效，只要求对应方向启用的字段。
 */
export function getMissingMonitorFields(order: Order, conditions: MonitorConditions): string[] {
  const missing: string[] = [];
  const needsDollar = Boolean(conditions.dollarValueHigh?.enabled || conditions.dollarValueLow?.enabled);
  if (needsDollar && order.dollarValueUsd == null) {
    missing.push('$Value');
    if (order.currency && order.currency.toUpperCase() !== 'USD' && order.fxRate == null) {
      missing.push('FX Rate');
    }
  }
  if (pctConditionEnabledForSide(conditions, order.side) && order.pctChange == null) {
    missing.push('%Change');
  }
  if (conditions.qtyAdvRatio?.enabled && (order.adv5d == null || order.adv5d <= 0)) {
    missing.push('ADV 5D');
  }
  if (conditions.oddLot?.enabled && order.isOddLot == null) {
    missing.push('Odd Lot');
  }
  return missing;
}

/** Check if an order matches any enabled condition. */
export function matchesAnyCondition(order: Order, conditions: MonitorConditions): boolean {
  return CONDITION_DEFS.some(def => {
    const cfg = conditions[def.id];
    if (!cfg.enabled) return false;
    if (def.isBool) {
      // Boolean condition: use value property instead of threshold
      const boolCfg = cfg as BoolConditionConfig;
      return def.test(order, 0, boolCfg.value);
    }
    return def.test(order, (cfg as ConditionConfig).threshold);
  });
}

/** Per-order flag badges for the Flags column. */
interface MonitorFlag {
  label: string;
  color: string;
  bgColor: string;
  title?: string;
}

export function getOrderFlags(order: Order, conditions: MonitorConditions): MonitorFlag[] {
  const flags: MonitorFlag[] = [];
  for (const def of CONDITION_DEFS) {
    const cfg = conditions[def.id];
    if (!cfg.enabled) continue;
    if (def.isBool) {
      // Boolean condition: use value property instead of threshold
      const boolCfg = cfg as BoolConditionConfig;
      if (!def.test(order, 0, boolCfg.value)) continue;
      flags.push({ label: def.groupLabel(0), color: def.color, bgColor: def.bgColor });
    } else {
      if (!def.test(order, (cfg as ConditionConfig).threshold)) continue;
      let label: string;
      if (
        def.id === 'pctChangeBuy'
        || def.id === 'pctChangeSell'
        || def.id === 'pctChangeSellUp'
        || def.id === 'pctChangeBuyDown'
      ) {
        label = `%Chg ${order.pctChange!.toFixed(2)}%`;
      } else if (def.id === 'qtyAdvRatio') {
        const ratio = (order.quantity / order.adv5d!) * 100;
        label = `Qty/ADV ${ratio.toFixed(1)}%`;
      } else {
        label = def.groupLabel((cfg as ConditionConfig).threshold);
      }
      flags.push({ label, color: def.color, bgColor: def.bgColor });
    }
  }
  for (const field of getMissingMonitorFields(order, conditions)) {
    flags.push({
      label: `Missing ${field}`,
      color: 'text-amber-800',
      bgColor: 'bg-amber-100',
      title: `Missing market data required by monitor conditions: ${field}`,
    });
  }
  return flags;
}
