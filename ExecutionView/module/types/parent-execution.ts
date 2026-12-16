/**
 * Parent-child execution types — schedule-based algorithmic execution.
 *
 * P3-SRP: Extracted from types/index.ts.
 */

export type ScheduleType = 'TWAP' | 'VWAP' | 'POV' | 'IS' | 'MANUAL';
export type ExecutionStatus = 'PENDING' | 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
export type SliceStatus = 'PENDING' | 'SENT' | 'WORKING' | 'FILLED' | 'CANCELLED' | 'FAILED';

export interface CreateParentExecutionRequest {
  orderId: string;
  scheduleType: ScheduleType;
  targetQuantity: number;
  numSlices: number;
  startTime: string;
  endTime: string;
  participationRate?: number | null;
  volumeProfile?: number[] | null;
  broker?: string;
  urgency?: string;
  strategyParams?: Record<string, unknown>;
}
