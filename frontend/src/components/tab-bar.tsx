import type { ComponentType, ReactNode } from 'react';
import { cn } from '@shared/lib/utils';

export interface TabBarItem<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  badge?: ReactNode;
  title?: string;
  disabled?: boolean;
}

export interface TabBarProps<T extends string> {
  items: ReadonlyArray<TabBarItem<T>>;
  value: T;
  onChange: (value: T) => void;
  variant?: 'pill' | 'underline' | 'sidebar';
  ariaLabel?: string;
  className?: string;
  onHover?: (value: T) => void;
  /** 'tabs'（默认）输出 role=tablist/tab；'navigation' 输出普通按钮 + aria-current（侧边导航） */
  interaction?: 'tabs' | 'navigation';
}

/**
 * 共享标签栏：pill（模块切换）/ underline（页面内页签）/ sidebar（设置导航）。
 * 只负责切换控件与样式，内容切换由调用方渲染。
 */
export function TabBar<T extends string>({
  items,
  value,
  onChange,
  variant = 'pill',
  ariaLabel,
  className,
  onHover,
  interaction = 'tabs',
}: TabBarProps<T>) {
  const isNavigation = interaction === 'navigation';
  const containerClass = variant === 'underline'
    ? 'flex items-center gap-1 border-b border-border'
    : variant === 'sidebar'
      ? 'space-y-0.5'
      : 'flex flex-wrap items-center gap-2 rounded-xl border bg-card p-1.5';
  const buttonClass = (active: boolean) => {
    if (variant === 'underline') {
      return `px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
        active
          ? 'border-primary text-primary'
          : 'border-transparent text-muted-foreground hover:text-foreground'
      }`;
    }
    if (variant === 'sidebar') {
      return `w-full flex items-center gap-2 px-3 py-1.5 rounded-md text-sm text-left transition-colors ${
        active
          ? 'bg-primary/10 text-primary font-medium'
          : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground'
      }`;
    }
    return `rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
      active
        ? 'bg-primary text-primary-foreground'
        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
    }`;
  };

  return (
    <div
      role={isNavigation ? undefined : 'tablist'}
      aria-label={ariaLabel}
      className={cn(containerClass, className)}
    >
      {items.map((item) => {
        const active = value === item.value;
        const Icon = item.icon;
        return (
          <button
            key={item.value}
            type="button"
            {...(isNavigation
              ? { 'aria-current': active ? ('page' as const) : undefined }
              : { role: 'tab', 'aria-selected': active })}
            disabled={item.disabled}
            title={item.title}
            onClick={() => onChange(item.value)}
            onMouseEnter={onHover ? () => onHover(item.value) : undefined}
            onFocus={onHover ? () => onHover(item.value) : undefined}
            className={cn(
              buttonClass(active),
              variant !== 'sidebar' && (Icon || variant === 'underline') && 'inline-flex items-center',
            )}
          >
            {Icon ? <Icon className="h-4 w-4" /> : null}
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
