/** 跨模块共用的告警严重度展示口径（CostView / MarketView 同一套色板与文案）。 */

export type Severity = 'none' | 'normal' | 'warning' | 'critical';

export const getSeverityTone = (severity: Severity): string => {
  switch (severity) {
    case 'critical':
      return 'text-red-600 bg-red-500/10 border-red-500/30';
    case 'warning':
      return 'text-amber-600 bg-amber-500/10 border-amber-500/30';
    case 'normal':
      return 'text-emerald-600 bg-emerald-500/10 border-emerald-500/30';
    default:
      return 'text-muted-foreground bg-muted/40 border-border';
  }
};

export const getSeverityText = (severity: Severity): string => {
  switch (severity) {
    case 'critical':
      return 'Critical';
    case 'warning':
      return 'Warning';
    case 'normal':
      return 'Normal';
    default:
      return 'N/A';
  }
};
