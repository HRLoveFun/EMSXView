import { useCallback, useMemo, useState } from 'react';
import type { ModifyRouteRequest, Route } from '@execution/types';
import type { StrategyFieldState } from '@execution/components/broker-strategy-fields';
import {
  displayValue,
  type DiffEntry,
  type OrderTypeOption,
} from './utils';
import type {
  ModifyRouteDirtyFlags,
  ModifyRouteFormInitial,
  ModifyRouteFormValues,
} from './use-modify-route-form';

interface ModifyRouteSubmitInput {
  route: Route | null;
  values: ModifyRouteFormValues;
  initial: ModifyRouteFormInitial;
  broker: string;
  dirty: ModifyRouteDirtyFlags;
  orderTypes: OrderTypeOption[];
  strategyFields: StrategyFieldState[];
  dirtyStrategyFields: boolean;
  toStrategyParams: (strategyName: string) => {
    strategyName: string;
    fields: Array<{ value: string; disabled: boolean }>;
  } | null;
  onSubmit: (request: ModifyRouteRequest) => Promise<void>;
  onOpenChange: (open: boolean) => void;
}

export function useModifyRouteSubmit({
  route, values, initial, broker, dirty, orderTypes,
  strategyFields, dirtyStrategyFields, toStrategyParams, onSubmit, onOpenChange,
}: ModifyRouteSubmitInput) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const currentOrderType = orderTypes.find(o => o.value === values.orderType);
  const dirtyTypeGroup = dirty.orderType || dirty.limitPrice || dirty.stopPrice || dirty.tif;
  const dirtyBrokerStrategyGroup = dirty.broker || dirty.strategy || dirtyStrategyFields;
  const anyDirty = dirty.amount || dirtyTypeGroup || dirtyBrokerStrategyGroup || dirty.notes;
  const showLimitPrice = currentOrderType?.needsLimit ?? false;
  const showStopPrice = currentOrderType?.needsStop ?? false;

  const buildRequest = useCallback((): ModifyRouteRequest => {
    if (!route) throw new Error('No route selected');
    const req: ModifyRouteRequest = {
      sequence: route.sequence,
      routeId: route.routeId,
    };

    if (dirty.amount) {
      const parsed = parseInt(values.amount, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('Quantity must be a positive integer');
      if (parsed < route.filled) throw new Error(`Quantity cannot be below filled (${route.filled})`);
      req.amount = parsed;
    }

    if (dirtyTypeGroup) {
      if (!values.orderType) throw new Error('Order Type is required');
      req.orderType = values.orderType;
      req.tif = values.tif || 'DAY';
      const needsLimit = currentOrderType?.needsLimit ?? false;
      const needsStop = currentOrderType?.needsStop ?? false;
      if (needsLimit) {
        if (!values.limitPrice) throw new Error('Limit Price is required for LMT / STOP_LIMIT');
        req.limitPrice = parseFloat(values.limitPrice);
      } else {
        req.limitPrice = null;
      }
      if (needsStop) {
        if (!values.stopPrice) throw new Error('Stop Price is required for STP / STOP_LIMIT');
        req.stopPrice = parseFloat(values.stopPrice);
      } else {
        req.stopPrice = null;
      }
    }

    if (dirtyBrokerStrategyGroup) {
      if (!values.strategy) throw new Error('Please select a strategy');
      if (dirty.broker) {
        if (!broker.trim()) throw new Error('Please enter a broker code');
        req.broker = broker.trim().toUpperCase();
      }
      req.strategyParams = toStrategyParams(values.strategy) ?? {
        strategyName: values.strategy,
        fields: [],
      };
    }

    if (dirty.notes) req.notes = values.notes;

    return req;
  }, [route, dirty, dirtyTypeGroup, dirtyBrokerStrategyGroup, values, broker,
      toStrategyParams, currentOrderType]);

  const diff = useMemo<DiffEntry[]>(() => {
    if (!route || !anyDirty) return [];
    const entries: DiffEntry[] = [];
    if (dirty.amount) entries.push({ label: 'Qty', from: displayValue(initial.amount), to: displayValue(values.amount) });
    if (dirty.orderType) entries.push({ label: 'Type', from: displayValue(initial.orderType), to: displayValue(values.orderType) });
    if (dirty.limitPrice) entries.push({ label: 'Limit Price', from: displayValue(initial.limitPrice), to: displayValue(values.limitPrice) });
    if (dirty.stopPrice) entries.push({ label: 'Stop Price', from: displayValue(initial.stopPrice), to: displayValue(values.stopPrice) });
    if (dirty.tif) entries.push({ label: 'TIF', from: displayValue(initial.tif), to: displayValue(values.tif) });
    if (dirty.broker) entries.push({ label: 'Broker', from: displayValue(initial.broker), to: displayValue(broker.toUpperCase()) });
    if (dirty.strategy) entries.push({ label: 'Strategy', from: displayValue(initial.strategy), to: displayValue(values.strategy) });
    strategyFields.forEach(f => {
      if (f.value !== f.originalValue) {
        entries.push({ label: `  └ ${f.fieldName}`, from: displayValue(f.originalValue), to: displayValue(f.value) });
      } else if (f.disabled !== f.originalDisabled) {
        entries.push({ label: `  └ ${f.fieldName}`, from: f.originalDisabled ? '(off)' : '(on)', to: f.disabled ? '(off)' : '(on)' });
      }
    });
    if (dirty.notes) entries.push({ label: 'Notes', from: displayValue(initial.notes), to: displayValue(values.notes) });
    return entries;
  }, [route, anyDirty, dirty, initial, values, broker, strategyFields]);

  const handleSubmit = async () => {
    setError('');
    if (!anyDirty) { setError('No changes to submit'); return; }
    setIsSubmitting(true);
    try {
      const req = buildRequest();
      await onSubmit(req);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    anyDirty,
    diff,
    isSubmitting,
    error,
    handleSubmit,
    currentOrderType,
    showLimitPrice,
    showStopPrice,
  };
}
