import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@shared/lib/utils';

export interface AsyncStatePanelProps {
  state?: 'loading' | 'empty' | 'error';
  message: ReactNode;
  className?: string;
  showSpinner?: boolean;
  icon?: ReactNode;
  role?: 'status' | 'alert';
}

/** 统一的空态 / 加载态 / 错误态虚线面板（替代各视图手写重复容器）。 */
export function AsyncStatePanel({
  state = 'loading',
  message,
  className,
  showSpinner = false,
  icon,
  role,
}: AsyncStatePanelProps) {
  const content = (
    <>
      {showSpinner ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
      {icon}
      <span>{message}</span>
    </>
  );
  return (
    <div
      role={role}
      className={cn(
        'flex items-center justify-center gap-2 rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground',
        icon && 'flex-col gap-3',
        state === 'error' && 'border-red-500/30 bg-red-500/5 text-red-700',
        className,
      )}
    >
      {content}
    </div>
  );
}
