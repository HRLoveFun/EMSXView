import type { Violation } from '@execution/types';

export type Phase = 'configure' | 'review' | 'submitting' | 'result';

interface BatchRouteOutcome {
  status?: 'SUCCESS' | 'BLOCKED' | 'FAILED';
  message?: string;
  violations: Violation[];
}

export type PerRouteOutcome = Record<string, BatchRouteOutcome>;

export interface OrderTypeOption {
  value: string;
  label: string;
  needsLimit: boolean;
  needsStop: boolean;
}

export interface TifOption {
  value: string;
  label: string;
}
