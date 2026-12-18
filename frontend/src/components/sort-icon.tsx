import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

export interface SortIconProps {
  active: boolean;
  direction: 'asc' | 'desc';
  className?: string;
}

/** 表头排序指示图标（未激活→双向箭头；激活→升/降序箭头）。 */
export function SortIcon({ active, direction, className = 'h-3.5 w-3.5' }: SortIconProps) {
  if (!active) {
    return <ArrowUpDown className={`${className} text-muted-foreground/50`} aria-hidden="true" />;
  }
  return direction === 'asc'
    ? <ArrowUp className={`${className} text-primary`} aria-hidden="true" />
    : <ArrowDown className={`${className} text-primary`} aria-hidden="true" />;
}
