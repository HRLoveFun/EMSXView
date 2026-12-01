import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';

interface FieldBlockProps {
  label: string;
  required?: boolean;
  dirty?: boolean;
  className?: string;
  hint?: string;
  children: ReactNode;
}

export function FieldBlock({ label, required, dirty, className, hint, children }: FieldBlockProps) {
  return (
    <div className={`space-y-1 ${className || ''}`} title={hint}>
      <Label className={`text-[11px] ${dirty ? 'text-amber-700 dark:text-amber-300 font-semibold' : 'text-muted-foreground'}`}>
        {label}{required && <span className="text-destructive">*</span>}
      </Label>
      {children}
      {hint && <p className="text-[10px] text-muted-foreground italic leading-tight">{hint}</p>}
    </div>
  );
}
