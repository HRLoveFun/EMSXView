import { Fragment } from 'react';
import { useMonitorBoardModel } from './monitor-board/use-monitor-board-model';
import { formatDate, getPmNote, getStrategyDetail } from './monitor-board/utils';
import type { SortConfig, SortField } from './monitor-board/types';
import {
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Layers,
  RotateCcw,
  ArrowUpRight,
} from 'lucide-react';
import {
  HEALTH_PALETTE,
  HEALTH_RANK,
  getOrderHealth,
} from '@execution/lib/health-palette';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { fmtNum, fmtInt, fmtDollar } from '@shared/lib/format-utils';
import { ORDER_GROUP_BY_OPTIONS, type OrderGroupByValue } from '@execution/lib';
import type { ConditionConfig } from '@execution/lib/monitor-conditions';
import {
  CONDITION_DEFS,
  getOrderFlags,
  type MonitorConditions,
} from '@execution/lib/monitor-conditions';
import { OrderStatusBadge } from '@execution/components/order-status-badge';
import { IntervalSeriesPanel } from '@execution/components/IntervalSeriesPanel';
import type { Order, Route } from '@execution/types'

// ─── Constants ───────────────────────────────────────────────────────────────
const TOTAL_COLS = 27; // Health strip + 25 data cols + jump action col

// ─── Types ───────────────────────────────────────────────────────────────────
// ─── 排序图标：根据当前排序状态渲染箭头或中性图标 ────────────────────────────
function SortIcon({ field, sortConfig }: { field: SortField; sortConfig: SortConfig }) {
  if (sortConfig.field !== field) return <ArrowUpDown className="h-3 w-3 opacity-40" aria-hidden="true" />;
  return sortConfig.direction === 'asc'
    ? <ArrowUp className="h-3 w-3 text-primary" aria-hidden="true" />
    : <ArrowDown className="h-3 w-3 text-primary" aria-hidden="true" />;
}

// ─── 可排序列头：按钮可键盘聚焦，th 带 aria-sort ─────────────────────────────
function ColHeader({
  label, field, className = '', sortConfig, onToggle,
}: {
  label: string;
  field: SortField;
  className?: string;
  sortConfig: SortConfig;
  onToggle: (field: SortField) => void;
}) {
  const ariaSort = sortConfig.field !== field
    ? 'none'
    : sortConfig.direction === 'asc' ? 'ascending' : 'descending';
  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className={`px-2 py-1.5 text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider select-none whitespace-nowrap ${className}`}
    >
      <button
        type="button"
        onClick={() => onToggle(field)}
        className="inline-flex items-center gap-1 rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      >
        {label}<SortIcon field={field} sortConfig={sortConfig} />
      </button>
    </th>
  );
}

// ─── Props ───────────────────────────────────────────────────────────────────
interface MonitorBoardProps {
  allOrders: Order[];
  allRoutes?: Route[];
  isLoading: boolean;
  conditions: MonitorConditions;
  onConditionsChange: (c: MonitorConditions) => void;
  onOpenConditionsSettings?: () => void;
  onExceptionCountChange?: (count: number) => void;
  /** 跳转到 Trade 页签并定位到指定订单 */
  onJumpToTrade?: (orderId: string) => void;
}

// ─── Component ───────────────────────────────────────────────────────────────
export function MonitorBoard({
  allOrders,
  allRoutes = [],
  isLoading,
  conditions,
  onConditionsChange,
  onOpenConditionsSettings,
  onExceptionCountChange,
  onJumpToTrade,
}: MonitorBoardProps) {

  const {
    sortConfig,
    groupBy,
    intervalOrder,
    setIntervalOrder,
    previewOrder,
    expandedKeys,
    totalAlerts,
    visibleOrderCount,
    incompleteOrders,
    incompleteFieldCounts,
    auxiliaryMissingOrders,
    auxiliaryFieldCounts,
    lazyCtx,
    condGroups,
    toggleKey,
    handleGroupByChange,
    toggleSort,
    resetConditions,
  } = useMonitorBoardModel({
    allOrders,
    allRoutes,
    conditions,
    onConditionsChange,
    onExceptionCountChange,
  });

  // ── Order row renderer ────────────────────────────────────────────────────
  const renderOrderRow = (order: Order, keyPrefix: string) => {
    const flags = getOrderFlags(order, conditions);
    const health = getOrderHealth({ order, conditions, ctx: lazyCtx });
    const palette = HEALTH_PALETTE[health];
    const rowTint = HEALTH_RANK[health] >= HEALTH_RANK.warning ? palette.rowClass : '';
    return (
      <tr key={`${keyPrefix}-${order.id}`} className={`border-b border-border/50 hover:bg-muted/30 transition-colors ${rowTint}`}>
          <td className="w-1 p-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <div className={`h-full min-h-[22px] w-1 ${palette.stripClass}`} aria-label={`Health: ${palette.label}`} />
              </TooltipTrigger>
              <TooltipContent side="right" className="text-xs">Health: {palette.label}</TooltipContent>
            </Tooltip>
          </td>
          <td className="sticky left-0 z-10 w-9 border-r border-border bg-card px-1 py-1.5 text-center">
            <button
              type="button"
              className="inline-flex h-5 w-5 items-center justify-center rounded border border-border text-muted-foreground hover:border-primary/50 hover:text-primary transition-colors disabled:opacity-40"
              title={`在 Trade 页签查看订单 ${order.id}`}
              aria-label={`Jump to order ${order.id} in Trade tab`}
              disabled={!onJumpToTrade}
              onClick={() => onJumpToTrade?.(order.id)}
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </td>
          <td className="px-2 py-1.5 font-mono text-xs">{order.id}</td>
          <td className="px-2 py-1.5 font-mono font-medium whitespace-nowrap">
            <button
              type="button"
              className="hover:underline"
              title="查看执行区间量价（DL-30）"
              onClick={() => setIntervalOrder(order)}
            >
              {order.symbol}
            </button>
          </td>
          <td className={`px-2 py-1.5 font-medium ${order.side === 'BUY' ? 'text-green-400' : 'text-red-400'}`}>{order.side}</td>
          <td className="px-2 py-1.5"><OrderStatusBadge status={order.status} /></td>
          <td className="px-2 py-1.5 text-muted-foreground">{order.orderType}</td>
          <td className={`px-2 py-1.5 text-right font-mono ${order.side === 'BUY' ? 'text-green-500' : 'text-red-500'}`}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="cursor-help">{fmtInt(order.quantity)}</span>
              </TooltipTrigger>
              <TooltipContent>
                <div className="text-xs space-y-1">
                  <div>Total: {order.quantity.toLocaleString()}</div>
                  <div className="text-green-400">Filled: {order.filledQuantity.toLocaleString()}</div>
                  <div className="text-yellow-400">Remaining: {order.remainingQuantity.toLocaleString()}</div>
                </div>
              </TooltipContent>
            </Tooltip>
          </td>
          <td className="px-2 py-1.5 text-right font-mono">{order.quantity > 0 ? order.percentFilled.toFixed(0) + '%' : ''}</td>
          <td className="px-2 py-1.5 text-right font-mono">{order.price != null ? fmtNum(order.price) : '—'}</td>
          <td className="px-2 py-1.5 text-right font-mono">{fmtNum(order.avgPrice)}</td>
          <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{order.arrivalPrice != null ? fmtNum(order.arrivalPrice) : ''}</td>
          <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{order.lastPrice != null ? fmtNum(order.lastPrice) : ''}</td>
          <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{order.mktVwap != null ? fmtNum(order.mktVwap) : ''}</td>
          <td className={`px-2 py-1.5 text-right font-mono ${(() => {
            const dv = order.dollarValueUsd;
            const lo = conditions.dollarValueLow;
            const hi = conditions.dollarValueHigh;
            return dv != null && ((lo.enabled && dv < lo.threshold) || (hi.enabled && dv > hi.threshold))
              ? 'text-red-600 font-semibold' : '';
          })()}`}>
            {order.dollarValueUsd != null ? fmtDollar(order.dollarValueUsd) : '—'}
          </td>
          <td className={`px-2 py-1.5 text-right font-mono ${
            order.pctChange != null
              ? (order.pctChange > 0 ? 'text-emerald-600' : order.pctChange < 0 ? 'text-red-600' : '')
              : ''
          }`}>
            {order.pctChange != null ? (order.pctChange > 0 ? '+' : '') + order.pctChange.toFixed(2) + '%' : ''}
          </td>
          <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{order.adv5d != null ? order.adv5d.toLocaleString() : ''}</td>
          <td className="px-2 py-1.5 truncate max-w-[100px]">
            <Tooltip><TooltipTrigger asChild><span>{order.portfolio}</span></TooltipTrigger>
              <TooltipContent side="top"><p>{order.portfolio}</p></TooltipContent>
            </Tooltip>
          </td>
          <td className="px-2 py-1.5">{order.trader}</td>
          <td className="px-2 py-1.5">{order.exchange || ''}</td>
          <td className="px-2 py-1.5">{order.currency}</td>
          <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{order.fxRate != null ? order.fxRate.toFixed(4) : ''}</td>
          <td className="px-2 py-1.5 text-xs font-medium">{order.strategyType || ''}</td>
          <td className="px-2 py-1.5 text-xs text-muted-foreground truncate max-w-[120px]" title={getStrategyDetail(order)}>{getStrategyDetail(order)}</td>
          <td className="px-2 py-1.5 text-xs truncate max-w-[150px]" title={getPmNote(order)}>{getPmNote(order)}</td>
          <td className="px-2 py-1.5 text-muted-foreground text-xs whitespace-nowrap">{formatDate(order.createdAt)}</td>
          <td className="px-2 py-1.5">
            <div className="flex flex-wrap gap-1">
              {flags.map((f, i) => (
                <span
                  key={i}
                  className={`inline-block px-1.5 py-0 rounded text-[10px] leading-4 font-medium ${f.bgColor} ${f.color}`}
                  title={f.title}
                >
                  {f.label}
                </span>
              ))}
            </div>
          </td>
      </tr>
    );
  };

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="rounded-lg border border-border bg-card">
      {/* Header bar */}
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-500" />
          <span className="text-sm font-semibold">Monitor Board</span>
          <Badge variant="secondary" className="text-xs">{totalAlerts} alerts</Badge>
          {incompleteOrders.length > 0 && (
            <Badge variant="secondary" className="text-xs bg-amber-100 text-amber-800">
              {incompleteOrders.length} data issues
            </Badge>
          )}
          {previewOrder ? (
            <button
              type="button"
              className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              title="Dev preview: 601398 CH Equity 2026-10-26 09:30-10:30"
              onClick={() => setIntervalOrder(previewOrder)}
            >
              Interval preview
            </button>
          ) : null}
        </div>
      </div>

      {/* ── Data-incomplete warning：核心行情缺失告警 + 辅助条件输入缺口提示 ── */}
      {incompleteOrders.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <div>
            <div className="font-semibold">
              Monitor data incomplete — {incompleteOrders.length} of {visibleOrderCount} active orders cannot be fully evaluated.
            </div>
            <div className="mt-0.5 text-[11px]">
              Missing: {incompleteFieldCounts.map((item) => `${item.field} ×${item.count}`).join(', ')}.
              {' '}Examples: {incompleteOrders.slice(0, 3).map((item) => item.order.symbol).join(', ')}
              {incompleteOrders.length > 3 ? ` +${incompleteOrders.length - 3} more` : ''}.
              {' '}Listed under “Data Incomplete” below — conditions may miss real alerts until data recovers. Not counted as order alerts.
            </div>
          </div>
        </div>
      )}
      {auxiliaryMissingOrders.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2 border-b border-border bg-secondary/20 px-4 py-1.5 text-[11px] text-muted-foreground"
        >
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <div>
            Condition inputs unavailable: {auxiliaryFieldCounts.map((item) => `${item.field} ×${item.count}`).join(', ')}
            {' '}— {auxiliaryMissingOrders.slice(0, 3).map((item) => item.order.symbol).join(', ')}
            {auxiliaryMissingOrders.length > 3 ? ` +${auxiliaryMissingOrders.length - 3} more` : ''}.
            {' '}Affected conditions were skipped (not counted as Data Incomplete or alerts).
          </div>
        </div>
      )}

      {/* ── Active conditions summary (readonly) ── */}
      <div className="border-b border-border px-4 py-2 bg-secondary/20 flex items-center gap-2 flex-wrap">
        <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Active conditions:</span>
        {!conditions.lazy.enabled && CONDITION_DEFS.filter(def => conditions[def.id].enabled).length === 0 && (
          <span className="text-[11px] text-muted-foreground italic">(none)</span>
        )}
        {conditions.lazy.enabled && (
          <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-100 text-sky-700">
            Lazy Orders
          </span>
        )}
        {CONDITION_DEFS.map(def => {
          const cfg = conditions[def.id];
          if (!cfg.enabled) return null;
          const label = def.isBool
            ? def.groupLabel(0)
            : def.groupLabel((cfg as ConditionConfig).threshold);
          return (
            <span
              key={def.id}
              className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${def.bgColor} ${def.color}`}
            >
              {label}
            </span>
          );
        })}
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={resetConditions}
            className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors"
            title="Reset conditions to defaults"
          >
            <RotateCcw className="h-3 w-3" />Reset
          </button>
          {onOpenConditionsSettings && (
            <button
              onClick={onOpenConditionsSettings}
              className="text-[10px] text-primary hover:underline"
            >
              Edit in Settings \u2192
            </button>
          )}
        </div>
      </div>

      {/* ── Subgroup-by bar ── */}
      <div className="border-b border-border px-4 py-1.5 bg-secondary/30 flex items-center gap-2 text-xs text-muted-foreground">
        <Layers className="h-3.5 w-3.5" />
        <span>Subgroup by</span>
        <Select value={groupBy} onValueChange={v => handleGroupByChange(v as OrderGroupByValue)}>
          <SelectTrigger className="h-6 text-xs w-36 border-0 bg-transparent focus:ring-0 p-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ORDER_GROUP_BY_OPTIONS.map(opt => (
              <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* ── Table ── */}
      {/* 原生滚动容器：避免 Radix ScrollArea 在 max-h 下不滚动导致底部内容穿出卡片 */}
      <TooltipProvider delayDuration={200}>
      <div className="max-h-[calc(100vh-380px)] overflow-auto overscroll-contain">
        <table className="w-full min-w-max text-xs">
          <thead className="sticky top-0 bg-card z-30 border-b border-border">
            <tr>
              <th className="w-1 p-0" aria-label="Health" />
              <th
                className="sticky left-0 z-20 w-9 bg-card px-1 py-1.5 text-center"
                aria-label="Jump to Trade tab"
                title="Jump to Trade tab"
              >
                <ArrowUpRight className="mx-auto h-3.5 w-3.5 text-muted-foreground" />
              </th>
              <ColHeader label="Order ID" field="id" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Ticker"    field="symbol" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Side"      field="side" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Status"    field="status" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Type"      field="orderType" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Qty"       field="quantity" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="%Filled"   field="percentFilled" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Limit Px"  field="price" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Avg Px"    field="avgPrice" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Arr Px"    field="arrivalPrice" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Last Px"   field="lastPrice" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Ivl VWAP"  field="mktVwap" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="$Value"    field="dollarValueUsd" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="%Change"   field="pctChange" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="ADV 5D"    field="adv5d" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Portfolio" field="portfolio" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Trader"    field="trader" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Exchange"  field="exchange" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Ccy"       field="currency" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="FX Rate"   field="fxRate" className="text-right" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Strategy"  field="strategyType" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Strat Params" field="strategyPartRate" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="PM Note"   field="notes" sortConfig={sortConfig} onToggle={toggleSort} />
              <ColHeader label="Created"   field="createdAt" sortConfig={sortConfig} onToggle={toggleSort} />
              <th className="px-2 py-1.5 text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                Flags
              </th>
            </tr>
          </thead>
          <tbody>
            {isLoading && totalAlerts === 0 && condGroups.length === 0 && (
              <tr><td colSpan={TOTAL_COLS} className="py-8 text-center text-muted-foreground">Loading…</td></tr>
            )}
            {!isLoading && condGroups.length === 0 && (
              <tr>
                <td colSpan={TOTAL_COLS} className="py-8 text-center text-muted-foreground">
                  {visibleOrderCount === 0
                    ? 'No active orders available for monitoring'
                    : auxiliaryMissingOrders.length > 0
                      ? `No orders match evaluated monitor conditions — ${auxiliaryMissingOrders.length} order(s) had unavailable condition inputs (see notice above).`
                      : 'No orders match monitor conditions'}
                </td>
              </tr>
            )}

            {condGroups.map(cg => {
              const condKey = `c:${cg.conditionId}`;
              const isCondExpanded = expandedKeys.has(condKey);
              return (
                <Fragment key={cg.conditionId}>
                  {/* Condition-group header */}
                  <tr className="transition-colors">
                    <td colSpan={TOTAL_COLS} className={`p-0 ${cg.bgColor}`}>
                      <button
                        type="button"
                        aria-expanded={isCondExpanded}
                        onClick={() => toggleKey(condKey)}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                      >
                        {isCondExpanded
                          ? <ChevronDown className={`h-3.5 w-3.5 ${cg.color}`} aria-hidden="true" />
                          : <ChevronRight className={`h-3.5 w-3.5 ${cg.color}`} aria-hidden="true" />}
                        <span className={`font-semibold text-xs ${cg.color}`}>{cg.label}</span>
                        <Badge variant="secondary" className="text-[10px]">{cg.count}</Badge>
                      </button>
                    </td>
                  </tr>

                  {/* Expanded content */}
                  {isCondExpanded && cg.subgroups.map(sg => {
                    // No subgrouping → render orders directly
                    if (groupBy === 'none') {
                      return sg.orders.map(o => renderOrderRow(o, cg.conditionId));
                    }
                    // With subgrouping → render subgroup header + expandable orders
                    const subKey = `s:${cg.conditionId}:${sg.key}`;
                    const isSubExpanded = expandedKeys.has(subKey);
                    return (
                      <Fragment key={sg.key}>
                        <tr className="transition-colors">
                          <td colSpan={TOTAL_COLS} className="bg-muted/40 p-0">
                            <button
                              type="button"
                              aria-expanded={isSubExpanded}
                              onClick={() => toggleKey(subKey)}
                              className="flex w-full items-center gap-2 px-6 py-1 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                            >
                              {isSubExpanded
                                ? <ChevronDown className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                                : <ChevronRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />}
                              <span className="font-medium text-xs">{sg.label}</span>
                              <span className="text-muted-foreground/60 text-[10px]">({sg.orders.length})</span>
                            </button>
                          </td>
                        </tr>
                        {isSubExpanded && sg.orders.map(o => renderOrderRow(o, `${cg.conditionId}:${sg.key}`))}
                      </Fragment>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      </TooltipProvider>

      {intervalOrder ? (
        <div className="mt-3">
          <IntervalSeriesPanel order={intervalOrder} onClose={() => setIntervalOrder(null)} />
        </div>
      ) : null}
    </div>
  );
}