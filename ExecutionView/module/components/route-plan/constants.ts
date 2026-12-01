import type { SplitType } from '@execution/types';

export const splitTypeOptions: { value: SplitType; label: string }[] = [
  { value: 'BROKER_SPLIT', label: 'Broker Split' },
  { value: 'TIME_SCHEDULE', label: 'Time Split' },
  { value: 'HYBRID', label: 'Broker + Time (Hybrid)' },
];

export const scheduleTypeOptions = [
  { value: 'TWAP', label: 'TWAP' },
  { value: 'VWAP', label: 'VWAP' },
  { value: 'POV', label: 'POV' },
];
