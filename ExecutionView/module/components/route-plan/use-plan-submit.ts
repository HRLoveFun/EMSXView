import { useState } from 'react';
import { apiService } from '@execution/services/execution-api';
import type { CreateRoutePlanRequest, RoutePlan, UpdateRoutePlanRequest } from '@execution/types';
import type { PlanFormState } from './types';

interface PlanSubmitInput {
  form: PlanFormState;
  description: string;
  matchExchange: string;
  editPlan: RoutePlan | null;
  onSaved: () => void;
  onOpenChange: (open: boolean) => void;
}

export function usePlanSubmit({ form, description, matchExchange, editPlan, onSaved, onOpenChange }: PlanSubmitInput) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    const { name, matchMarket, splitType, allocations } = form;
    if (!name.trim()) { setError('Please enter a plan name'); return; }
    if (!matchMarket.trim()) { setError('Please select a market'); return; }

    if (splitType === 'BROKER_SPLIT' || splitType === 'HYBRID') {
      if (allocations.length === 0) { setError('Please add at least one Broker allocation'); return; }
      const pctSum = allocations
        .filter(a => a.allocationType === 'PERCENTAGE')
        .reduce((s, a) => s + a.allocationValue, 0);
      if (Math.abs(pctSum - 100) > 0.01) {
        setError(`Total percentage allocation is ${pctSum.toFixed(1)}%, expected 100%`);
        return;
      }
    }

    setError('');
    setIsSubmitting(true);

    const needsTime = splitType === 'TIME_SCHEDULE' || splitType === 'HYBRID';
    const needsBroker = splitType === 'BROKER_SPLIT' || splitType === 'HYBRID';

    try {
      if (editPlan) {
        const req: UpdateRoutePlanRequest = {
          name, description: description || null,
          matchMarket: matchMarket || undefined,
          matchSymbol: form.matchSymbol || null,
          matchSide: form.matchSide,
          matchPortfolio: form.matchPortfolio || null,
          matchTrader: form.matchTrader || null,
          matchExchange: matchExchange || null,
          matchCurrency: form.matchCurrency || null,
          activationMode: form.activationMode,
          splitType,
          scheduleType: needsTime ? form.scheduleType : null,
          numSlices: needsTime ? form.numSlices : null,
          defaultEndTimeLocal: needsTime ? form.defaultEndTimeLocal : null,
          allocations: needsBroker ? allocations : undefined,
        };
        await apiService.updateRoutePlan(editPlan.id, req);
      } else {
        const req: CreateRoutePlanRequest = {
          name, description: description || null,
          matchMarket: matchMarket.trim(),
          matchSymbol: form.matchSymbol || null,
          matchSide: form.matchSide,
          matchPortfolio: form.matchPortfolio || null,
          matchTrader: form.matchTrader || null,
          matchExchange: matchExchange || null,
          matchCurrency: form.matchCurrency || null,
          activationMode: form.activationMode,
          splitType,
          scheduleType: needsTime ? form.scheduleType : null,
          numSlices: needsTime ? form.numSlices : null,
          defaultEndTimeLocal: needsTime ? form.defaultEndTimeLocal : null,
          allocations: needsBroker ? allocations : undefined,
        };
        await apiService.createRoutePlan(req);
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  return { isSubmitting, error, handleSubmit };
}
