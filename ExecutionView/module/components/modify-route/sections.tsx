import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { BrokerStrategyFields, type StrategyFieldState } from '@execution/components/broker-strategy-fields';
import type { Route } from '@execution/types';
import { FieldBlock } from './field-block';
import {
  dirtyClass,
  findVwapStrategy,
  type DiffEntry,
  type OrderTypeOption,
  type TifOption,
} from './utils';
import type {
  ModifyRouteDirtyFlags,
  ModifyRouteFormValues,
} from './use-modify-route-form';

type SetField = <K extends keyof ModifyRouteFormValues>(key: K, value: ModifyRouteFormValues[K]) => void;

export function RouteSnapshotHeader({ route }: { route: Route }) {
  return (
    <div className="grid grid-cols-5 gap-3 text-xs bg-secondary/50 p-3 rounded">
      <div><div className="text-muted-foreground">Route</div><div className="font-mono font-semibold">{route.sequence}.{route.routeId}</div></div>
      <div><div className="text-muted-foreground">Ticker</div><div className="font-semibold">{route.ticker || '-'}</div></div>
      <div><div className="text-muted-foreground">Side</div><div className="font-semibold">{route.side}</div></div>
      <div><div className="text-muted-foreground">Filled / Qty</div><div className="font-mono-numbers">{route.filled} / {route.amount}</div></div>
      <div><div className="text-muted-foreground">Status / Avg</div><div>{route.status} / {route.avgPrice ?? '-'}</div></div>
    </div>
  );
}

interface OrderFieldsRowProps {
  route: Route;
  values: ModifyRouteFormValues;
  setField: SetField;
  orderTypes: OrderTypeOption[];
  tifOptions: TifOption[];
  dirty: ModifyRouteDirtyFlags;
  showLimitPrice: boolean;
}

export function OrderFieldsRow({
  route, values, setField, orderTypes, tifOptions, dirty, showLimitPrice,
}: OrderFieldsRowProps) {
  return (
    <div className="grid grid-cols-6 gap-2">
      <FieldBlock label="Side" required>
        <Input value={route.side} disabled className="h-8 font-mono" />
      </FieldBlock>
      <FieldBlock label="R Qty" required dirty={dirty.amount}>
        <Input
          type="number"
          value={values.amount}
          onChange={(e) => setField('amount', e.target.value)}
          min={route.filled}
          className={`h-8 font-mono ${dirtyClass(dirty.amount)}`}
        />
      </FieldBlock>
      <FieldBlock label="Ticker" required>
        <Input value={route.ticker || ''} disabled className="h-8 font-mono" />
      </FieldBlock>
      <FieldBlock label="Type" required dirty={dirty.orderType}>
        <Select value={values.orderType} onValueChange={(v) => setField('orderType', v)}>
          <SelectTrigger className={`h-8 ${dirtyClass(dirty.orderType)}`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {orderTypes.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </FieldBlock>
      <FieldBlock label="Limit Price" dirty={dirty.limitPrice}>
        <Input
          type="number"
          step="0.01"
          value={values.limitPrice}
          onChange={(e) => setField('limitPrice', e.target.value)}
          disabled={!showLimitPrice}
          placeholder={showLimitPrice ? '' : 'n/a'}
          className={`h-8 font-mono ${dirtyClass(dirty.limitPrice)}`}
        />
      </FieldBlock>
      <FieldBlock label="TIF" required dirty={dirty.tif}>
        <Select value={values.tif} onValueChange={(v) => setField('tif', v)}>
          <SelectTrigger className={`h-8 ${dirtyClass(dirty.tif)}`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {tifOptions.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </FieldBlock>
    </div>
  );
}

interface DestinationFieldsRowProps {
  broker: string;
  values: ModifyRouteFormValues;
  setField: SetField;
  strategies: string[];
  isLoadingStrategies: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  dirty: ModifyRouteDirtyFlags;
  showStopPrice: boolean;
}

export function DestinationFieldsRow({
  broker, values, setField, strategies, isLoadingStrategies, isRefreshing,
  onRefresh, dirty, showStopPrice,
}: DestinationFieldsRowProps) {
  const suggested = findVwapStrategy(strategies);
  return (
    <div className="grid grid-cols-6 gap-2">
      <FieldBlock
        label="R Dest (Broker)"
        required
        dirty={false}
        hint="Read-only — EMSX ModifyRouteEx does not support changing broker. To switch broker: Cancel this route, then Route to the new broker."
      >
        <Input
          value={broker}
          readOnly
          disabled
          className="h-8 font-mono opacity-70 cursor-not-allowed"
        />
      </FieldBlock>
      <FieldBlock label="Strategy" dirty={dirty.strategy} className="col-span-2">
        {isLoadingStrategies ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground h-8 px-2">
            <Loader2 className="h-3 w-3 animate-spin" /> Loading…
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <Select
                value={values.strategy || '__none__'}
                onValueChange={(v) => setField('strategy', v === '__none__' ? '' : v)}
                disabled={strategies.length === 0}
              >
                <SelectTrigger className={`h-8 flex-1 ${dirtyClass(dirty.strategy)}`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {strategies.map(s => <SelectItem key={s || '__none__'} value={s || '__none__'}>{s || '(None / DMA)'}</SelectItem>)}
                </SelectContent>
              </Select>
              <button type="button" onClick={onRefresh} disabled={isRefreshing || !broker}
                className="p-1 rounded hover:bg-secondary disabled:opacity-40" title="Refresh broker / strategy list">
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
            {suggested && suggested !== values.strategy && (
              <button
                type="button"
                onClick={() => setField('strategy', suggested)}
                className="self-start text-[10px] text-primary hover:underline"
                title="Apply the broker's VWAP variant as the strategy"
              >
                Suggested: {suggested}
              </button>
            )}
          </div>
        )}
      </FieldBlock>
      <FieldBlock label="Stop Price" dirty={dirty.stopPrice}>
        <Input
          type="number"
          step="0.01"
          value={values.stopPrice}
          onChange={(e) => setField('stopPrice', e.target.value)}
          disabled={!showStopPrice}
          placeholder={showStopPrice ? '' : 'n/a'}
          className={`h-8 font-mono ${dirtyClass(dirty.stopPrice)}`}
        />
      </FieldBlock>
      <FieldBlock label="Notes" dirty={dirty.notes} className="col-span-2">
        <Input value={values.notes} onChange={(e) => setField('notes', e.target.value)}
          className={`h-8 ${dirtyClass(dirty.notes)}`} />
      </FieldBlock>
    </div>
  );
}

interface StrategyParamsSectionProps {
  strategy: string;
  strategyFields: StrategyFieldState[];
  setStrategyFields: React.Dispatch<React.SetStateAction<StrategyFieldState[]>>;
  isLoadingFields: boolean;
}

export function StrategyParamsSection({
  strategy, strategyFields, setStrategyFields, isLoadingFields,
}: StrategyParamsSectionProps) {
  if (!strategy) return null;
  return (
    <BrokerStrategyFields
      fields={strategyFields}
      setFields={setStrategyFields}
      isLoading={isLoadingFields}
    />
  );
}

export function ChangeSummary({ diff }: { diff: DiffEntry[] }) {
  if (diff.length === 0) return null;
  return (
    <div className="border border-amber-500/40 bg-amber-50/60 dark:bg-amber-950/20 rounded p-2">
      <div className="flex items-center gap-2 text-xs font-medium mb-1 text-amber-900 dark:text-amber-100">
        <AlertCircle className="h-3.5 w-3.5" />
        Changes ({diff.length})
      </div>
      <table className="w-full text-[11px]">
        <tbody>
          {diff.map((e, i) => (
            <tr key={i}>
              <td className="pr-3 py-0.5 font-medium whitespace-nowrap">{e.label}</td>
              <td className="pr-2 py-0.5 font-mono text-muted-foreground line-through">{e.from}</td>
              <td className="pr-2 py-0.5 font-mono text-primary">→ {e.to}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
