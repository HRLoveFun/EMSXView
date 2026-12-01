/**
 * useBatchRouteInputs — top-section free-form inputs for BatchRouteOrderDialog.
 *
 * 拆分自 use-batch-route-state.ts（OE-07 债务清理）：tif / notes / customPct /
 * startTime / endTime / releaseTime（6 个 useState）。行为与原 hook 一致。
 */

import { useState } from 'react';
import type { TimeInForce } from '@execution/types';

export interface BatchRouteInputsState {
  tif: TimeInForce;
  setTif: (v: TimeInForce) => void;
  notes: string;
  setNotes: (v: string) => void;
  customPct: string;
  setCustomPct: (v: string) => void;
  startTime: string;
  setStartTime: (v: string) => void;
  endTime: string;
  setEndTime: (v: string) => void;
  releaseTime: string;
  setReleaseTime: (v: string) => void;
}

export function useBatchRouteInputs(): BatchRouteInputsState {
  const [tif, setTif] = useState<TimeInForce>('DAY');
  const [notes, setNotes] = useState('');
  // Quick-fill toolbar custom % input (free form). Defaults to 100.
  const [customPct, setCustomPct] = useState('100');
  // Shared start/end time for all selected brokers (HH:MM:SS).
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [releaseTime, setReleaseTime] = useState('');

  return {
    tif,
    setTif,
    notes,
    setNotes,
    customPct,
    setCustomPct,
    startTime,
    setStartTime,
    endTime,
    setEndTime,
    releaseTime,
    setReleaseTime,
  };
}
