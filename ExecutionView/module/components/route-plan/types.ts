import type { ActivationMode, MatchSide, RoutePlanAllocation, SplitType } from '@execution/types';

export interface RoutePlanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editPlan: import('@execution/types').RoutePlan | null;
  onSaved: () => void;
}

export interface PlanFormState {
  name: string;
  matchMarket: string;
  matchSymbol: string;
  matchSide: MatchSide;
  matchPortfolio: string;
  matchTrader: string;
  matchCurrency: string;
  activationMode: ActivationMode;
  splitType: SplitType;
  scheduleType: string;
  numSlices: number;
  defaultEndTimeLocal: string;
  allocations: RoutePlanAllocation[];
}
