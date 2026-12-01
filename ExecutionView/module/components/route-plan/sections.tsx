import { GripVertical, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import type { ActivationMode, MatchSide, RoutePlanAllocation, SplitType } from '@execution/types';
import { scheduleTypeOptions, splitTypeOptions } from './constants';
import type { PlanFormState } from './types';

type SetField = <K extends keyof PlanFormState>(key: K, value: PlanFormState[K]) => void;

export function BasicMatchSection({ form, setField, marketOptions }: {
  form: PlanFormState; setField: SetField; marketOptions: string[];
}) {
  return (
    <>
      <div className="grid grid-cols-4 items-center gap-4">
        <Label className="text-right">Name *</Label>
        <Input
          value={form.name}
          onChange={e => setField('name', e.target.value)}
          className="col-span-3"
          placeholder="e.g. AAPL Multi-Broker Split"
        />
      </div>

      <div className="border-t pt-4 mt-2">
        <Label className="text-sm font-semibold mb-2 block">Match Conditions (Market is required)</Label>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label className="text-xs text-muted-foreground">Market *</Label>
            <Select value={form.matchMarket} onValueChange={v => setField('matchMarket', v)}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select market..." /></SelectTrigger>
              <SelectContent>
                {marketOptions.map(m => (
                  <SelectItem key={m} value={m}>{m}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Currency (optional)</Label>
            <Input
              value={form.matchCurrency}
              onChange={e => setField('matchCurrency', e.target.value.toUpperCase())}
              placeholder="e.g. USD, JPY"
              className="mt-1"
              maxLength={8}
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Symbol (supports * wildcard)</Label>
            <Input
              value={form.matchSymbol}
              onChange={e => setField('matchSymbol', e.target.value)}
              placeholder="e.g. AAPL, 700.*"
              className="mt-1"
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Side</Label>
            <Select value={form.matchSide} onValueChange={v => setField('matchSide', v as MatchSide)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="BOTH">Buy+Sell</SelectItem>
                <SelectItem value="BUY">Buy Only</SelectItem>
                <SelectItem value="SELL">Sell Only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Portfolio</Label>
            <Input
              value={form.matchPortfolio}
              onChange={e => setField('matchPortfolio', e.target.value)}
              placeholder="e.g. ASIA_EQ"
              className="mt-1"
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Trader</Label>
            <Input
              value={form.matchTrader}
              onChange={e => setField('matchTrader', e.target.value)}
              placeholder="Trader name"
              className="mt-1"
            />
          </div>
        </div>
      </div>
    </>
  );
}

export function SplitStrategySection({ form, setField }: { form: PlanFormState; setField: SetField }) {
  return (
    <div className="border-t pt-4 mt-2">
      <Label className="text-sm font-semibold mb-2 block">Split Strategy</Label>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="text-xs text-muted-foreground">Split Method</Label>
          <Select value={form.splitType} onValueChange={v => setField('splitType', v as SplitType)}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              {splitTypeOptions.map(opt => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Activation Mode</Label>
          <Select value={form.activationMode} onValueChange={v => setField('activationMode', v as ActivationMode)}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="MANUAL">Manual Trigger</SelectItem>
              <SelectItem value="AUTO">Auto Match</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}

export function TimeParamsSection({ form, setField }: { form: PlanFormState; setField: SetField }) {
  return (
    <div className="border-t pt-4 mt-2">
      <Label className="text-sm font-semibold mb-2 block">Time Split Parameters</Label>
      <div className="grid grid-cols-3 gap-3">
        <div>
          <Label className="text-xs text-muted-foreground">Algorithm</Label>
          <Select value={form.scheduleType} onValueChange={v => setField('scheduleType', v)}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              {scheduleTypeOptions.map(opt => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Slices</Label>
          <Input
            type="number"
            value={form.numSlices}
            onChange={e => setField('numSlices', Number(e.target.value))}
            className="mt-1"
            min={1} max={100}
          />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">End Time</Label>
          <Input
            value={form.defaultEndTimeLocal}
            onChange={e => setField('defaultEndTimeLocal', e.target.value)}
            className="mt-1"
            placeholder="16:00"
          />
        </div>
      </div>
    </div>
  );
}

interface AllocationsSectionProps {
  form: PlanFormState;
  brokerOptions: string[];
  addAllocation: () => void;
  removeAllocation: (idx: number) => void;
  updateAllocation: (idx: number, field: Partial<RoutePlanAllocation>) => void;
}

export function AllocationsSection({
  form, brokerOptions, addAllocation, removeAllocation, updateAllocation,
}: AllocationsSectionProps) {
  const allocations = form.allocations;
  const pctAllocations = allocations.filter(a => a.allocationType === 'PERCENTAGE');
  return (
    <div className="border-t pt-4 mt-2">
      <div className="flex items-center justify-between mb-2">
        <Label className="text-sm font-semibold">Broker Allocation</Label>
        <div className="flex items-center gap-2">
          {brokerOptions.length > 0 && (
            <span className="text-xs text-muted-foreground">
              {brokerOptions.length} broker{brokerOptions.length === 1 ? '' : 's'} available
            </span>
          )}
          <Button variant="outline" size="sm" onClick={addAllocation}>
            <Plus className="h-3 w-3 mr-1" /> Add
          </Button>
        </div>
      </div>
      {allocations.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {form.matchMarket ? 'Click "Add" to add a Broker allocation' : 'Please select a market first to load available brokers'}
        </p>
      ) : (
        <div className="space-y-2">
          {allocations.map((alloc, idx) => (
            <div key={idx} className="flex items-center gap-2 p-2 rounded-md border bg-muted/20">
              <GripVertical className="h-4 w-4 text-muted-foreground shrink-0" />
              <div className="relative w-24">
                <Input
                  value={alloc.broker}
                  onChange={e => updateAllocation(idx, { broker: e.target.value.toUpperCase() })}
                  placeholder="Broker"
                  className="w-24"
                  list={`broker-suggestions-${idx}`}
                />
                {brokerOptions.length > 0 && (
                  <datalist id={`broker-suggestions-${idx}`}>
                    {brokerOptions.map(b => <option key={b} value={b} />)}
                  </datalist>
                )}
              </div>
              <Select
                value={alloc.allocationType}
                onValueChange={v => updateAllocation(idx, { allocationType: v as 'PERCENTAGE' | 'FIXED' })}
              >
                <SelectTrigger className="w-20"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PERCENTAGE">%</SelectItem>
                  <SelectItem value="FIXED">shares</SelectItem>
                </SelectContent>
              </Select>
              <Input
                type="number"
                value={alloc.allocationValue}
                onChange={e => updateAllocation(idx, { allocationValue: Number(e.target.value) })}
                className="w-20"
                min={0}
                step={alloc.allocationType === 'PERCENTAGE' ? 1 : 100}
              />
              <Button
                variant="ghost" size="icon" className="h-7 w-7 text-destructive shrink-0"
                onClick={() => removeAllocation(idx)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          {pctAllocations.length > 0 && (
            <p className="text-xs text-muted-foreground text-right">
              Total percentage: {pctAllocations.reduce((s, a) => s + a.allocationValue, 0).toFixed(1)}%
            </p>
          )}
        </div>
      )}
    </div>
  );
}
