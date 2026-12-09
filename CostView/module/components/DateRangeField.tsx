import { DateField } from './DateField';

interface DateRangeFieldProps {
  startValue: string;
  endValue: string;
  onChange: (patch: { startDate?: string; endDate?: string }) => void;
  /** 可选上界 YYYY-MM-DD（通常为本地今天）：两个输入都不接受更晚的日期 */
  max?: string;
  disabled?: boolean;
  /** 区间不完整或倒置时的行内提示 */
  error?: string | null;
  /** 区间可留空时的说明（如「留空表示不限日期」），有 error 时不显示 */
  hint?: string | null;
}

/**
 * 起止日期成对输入：一段区间在一行内完成，避免两个独立日期框各自为政。
 *
 * 只保留一个可见标签「日期区间」，两个输入各带 aria-label；
 * 起始 ≤ 截止由互相的 min/max 在控件层约束，未来日期由 max 挡住。
 */
export function DateRangeField({
  startValue,
  endValue,
  onChange,
  max,
  disabled = false,
  error = null,
  hint = null,
}: DateRangeFieldProps) {
  return (
    <div className="space-y-1" data-testid="filter-field-date-range">
      <span className="text-xs text-muted-foreground">日期区间</span>
      <div className="flex items-center gap-2">
        <DateField
          label="起始日期"
          value={startValue}
          max={endValue || max}
          disabled={disabled}
          onChange={(value) => onChange({ startDate: value })}
        />
        <span aria-hidden className="text-xs text-muted-foreground">至</span>
        <DateField
          label="截止日期"
          value={endValue}
          min={startValue || undefined}
          max={max}
          disabled={disabled}
          onChange={(value) => onChange({ endDate: value })}
        />
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
