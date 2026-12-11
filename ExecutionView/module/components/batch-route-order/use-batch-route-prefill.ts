/**
 * useBatchRoutePrefill — shadow-decision prefill for BatchRouteOrderDialog.
 *
 * 拆分自 use-batch-route-state.ts（OE-07 债务清理）：prefillUsed / Loading /
 * Message / Params、shadowDecisionIds、rewriteReason（6 个 useState）+
 * loadBrokerScoreHints + prefillFromShadow。行为与原 hook 一致。
 */

import { useCallback, useRef, useState } from 'react';
import type { Order } from '@execution/types';
import type { ShadowDecisionRecord } from '@execution/types';
import { apiService } from '@execution/services/execution-api';
import { derivePrefill, type BrokerScoreHint } from './prefill';

// ── DL-24 → DL-25: broker score hints (components only, no composite) ───────

function toDateKey(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

async function loadBrokerScoreHints(): Promise<{
  hints: Record<string, BrokerScoreHint>;
  note: string;
}> {
  try {
    const end = new Date();
    const start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
    const res = await apiService.getBrokerScores({
      startDate: toDateKey(start),
      endDate: toDateKey(end),
    });
    if (!res.success || !res.data) {
      return { hints: {}, note: 'Broker score snapshot request failed.' };
    }
    if (res.data.enabled === false) {
      return { hints: {}, note: 'Broker scores disabled (TCA_EVAL_ENABLED=0).' };
    }
    const hints: Record<string, BrokerScoreHint> = {};
    for (const snapshot of res.data.snapshots ?? []) {
      const cost = (snapshot.components ?? []).find(component => component.name === 'cost');
      if (!cost || !cost.available || cost.value === null || !Number.isFinite(cost.value)) {
        continue;
      }
      hints[snapshot.broker] = {
        costValue: cost.value,
        costSampleSize: cost.sample_size,
        asOf: snapshot.as_of,
        windowStart: snapshot.window_start,
        windowEnd: snapshot.window_end,
      };
    }
    return { hints, note: '' };
  } catch {
    return { hints: {}, note: 'Broker score snapshot unavailable.' };
  }
}

interface UseBatchRoutePrefillArgs {
  selectedOrders: Order[];
  setSelectedBrokers: React.Dispatch<React.SetStateAction<string[]>>;
  setRatios: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  setBrokerStrategies: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}

export function useBatchRoutePrefill({
  selectedOrders,
  setSelectedBrokers,
  setRatios,
  setBrokerStrategies,
}: UseBatchRoutePrefillArgs) {
  // DL-25/219: shadow prefill + trader rewrite reason
  const [prefillUsed, setPrefillUsed] = useState(false);
  const [prefillLoading, setPrefillLoading] = useState(false);
  const [prefillMessage, setPrefillMessage] = useState('');
  const [prefillParams, setPrefillParams] = useState<Record<string, Record<string, unknown>>>({});
  const [shadowDecisionIds, setShadowDecisionIds] = useState<Record<string, string>>({});
  const [rewriteReason, setRewriteReason] = useState('');
  // 预填请求代次：关闭/重开对话框时自增，较旧的异步结果不得回写到新一轮。
  const prefillSeqRef = useRef(0);

  /** 清空预填与改写原因（对话框每次打开时调用，避免跨批次归因串味）。 */
  const resetPrefill = useCallback(() => {
    prefillSeqRef.current += 1;
    setPrefillUsed(false);
    setPrefillLoading(false);
    setPrefillMessage('');
    setPrefillParams({});
    setShadowDecisionIds({});
    setRewriteReason('');
  }, []);

  const prefillFromShadow = useCallback(async () => {
    if (selectedOrders.length === 0) return;
    const seq = ++prefillSeqRef.current;
    setPrefillLoading(true);
    setPrefillMessage('');
    try {
      const records: Record<string, ShadowDecisionRecord | null> = {};
      for (const order of selectedOrders) {
        const res = await apiService.getRoutingDecisions(order.id);
        records[order.id] = res.success && res.data?.records?.length
          ? res.data.records[0]
          : null;
      }
      const { hints: scoreHints, note: scoreNote } = await loadBrokerScoreHints();
      if (seq !== prefillSeqRef.current) return;   // 已关闭/重开，丢弃旧结果
      const derived = derivePrefill(records, scoreHints);
      if (derived.brokers.length === 0) {
        setPrefillMessage('No shadow decision for the selected orders; configuration unchanged.');
        return;
      }
      setSelectedBrokers(derived.brokers);
      setRatios(derived.ratios);
      setBrokerStrategies(prev => ({ ...prev, ...derived.strategies }));
      setShadowDecisionIds(derived.decisionIds);
      setPrefillParams(derived.paramsByBroker);
      setPrefillUsed(true);
      const scoreSummary = derived.scoresUsed > 0
        ? ` Cost scores: ${derived.brokers
            .filter(broker => derived.scoreNotes[broker])
            .slice(0, 4)
            .map(broker => `${broker} ${derived.scoreNotes[broker]}`)
            .join('; ')}${derived.scoreWindow
            ? ` (${derived.scoreWindow.start}–${derived.scoreWindow.end})`
            : ''}.`
        : (scoreNote ? ` ${scoreNote}` : '');
      setPrefillMessage(
        `Prefilled ${derived.brokers.length} broker(s) from ${derived.ordersWithDecision} order(s). Review and confirm.${scoreSummary}`,
      );
    } catch {
      if (seq === prefillSeqRef.current) {
        setPrefillMessage('Prefill failed; existing configuration unchanged.');
      }
    } finally {
      if (seq === prefillSeqRef.current) setPrefillLoading(false);
    }
  }, [selectedOrders, setSelectedBrokers, setRatios, setBrokerStrategies]);

  return {
    prefillUsed,
    prefillLoading,
    prefillMessage,
    prefillParams,
    shadowDecisionIds,
    rewriteReason,
    setRewriteReason,
    prefillFromShadow,
    resetPrefill,
  };
}
