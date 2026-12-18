export const DIMENSION_LABELS: Record<string, string> = {
  broker: '券商',
  strategy: '算法',
  broker_strategy: '券商 × 算法',
  asset_class: '资产类别',
  intent_family: '意图 × 算法族',
  time_of_day: '交易时段',
  liquidity_adv20: '流动性（ADV20）',
  volatility: '波动率',
};

export const CONFIDENCE_LABELS: Record<string, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

import { fmtNumber, fmtSignedNumber } from '@shared/lib/format-utils';

export const fmt = (value: number | null | undefined, digits = 2, suffix = ''): string => {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${fmtNumber(value, { digits, grouped: false })}${suffix}`;
};

export const signed = (value: number | null | undefined, digits = 2): string => {
  if (value == null || !Number.isFinite(value)) return '—';
  return value >= 0
    ? `+${fmtNumber(Math.abs(value), { digits, grouped: false })}`
    : fmtSignedNumber(value, { digits });
};
