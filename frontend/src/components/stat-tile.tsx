import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@shared/lib/utils';

export interface StatTileProps {
  label: ReactNode;
  value: ReactNode;
  /** 小卡：底部说明/数据来源 */
  sub?: ReactNode;
  /** 小卡：title 提示（与 title 二选一） */
  note?: string;
  title?: string;
  tone?: string;
  warn?: boolean;
  /** sm = 紧凑指标格（默认），md = Card 大指标卡 */
  size?: 'sm' | 'md';
  className?: string;
}

/** 指标卡/指标格共用组件：sm 用于面板内指标条，md 用于 Scorecard 汇总卡。 */
export function StatTile({
  label,
  value,
  sub,
  note,
  title,
  tone,
  warn = false,
  size = 'sm',
  className,
}: StatTileProps) {
  if (size === 'md') {
    return (
      <Card className={className} title={title ?? note}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{label}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className={cn('text-2xl font-semibold', warn && 'text-amber-600', tone)}>{value}</div>
          {sub ? <div className="mt-1 text-xs text-muted-foreground">{sub}</div> : null}
        </CardContent>
      </Card>
    );
  }
  return (
    <div className={cn('rounded border p-2', className)} title={title ?? note}>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn('font-medium', warn && 'text-amber-600', tone)}>{value}</div>
      {sub ? <div className="mt-0.5 text-[10px] text-muted-foreground">{sub}</div> : null}
    </div>
  );
}
