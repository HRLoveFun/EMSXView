import type { Order } from '@execution/types';
import type { ConditionId } from '@execution/lib/monitor-conditions';

export type SortField = keyof Order | 'flagCount' | null;
export type SortDirection = 'asc' | 'desc';
export interface SortConfig { field: SortField; direction: SortDirection }

export interface Subgroup { key: string; label: string; orders: Order[] }
export interface CondGroup {
  conditionId: ConditionId;
  label: string;
  color: string;
  bgColor: string;
  count: number;
  subgroups: Subgroup[];
}
