import { Search, X, Filter } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

interface TextFilterPopoverProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** 输入值变换（如订单表 ticker/currency 统一转大写） */
  transform?: (value: string) => string;
  /** 自定义触发按钮样式（如嵌入表头的图标按钮） */
  triggerClassName?: string;
  /** 自定义输入框样式 */
  inputClassName?: string;
}

export function TextFilterPopover({
  value,
  onChange,
  placeholder,
  transform,
  triggerClassName,
  inputClassName,
}: TextFilterPopoverProps) {
  const active = value.length > 0;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(event) => event.stopPropagation()}
          className={triggerClassName ?? `inline-flex items-center ${active ? 'text-primary' : 'text-muted-foreground/50'}`}
        >
          <Filter className="h-3 w-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-44 p-2" align="start" side="bottom">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
          <Input
            value={value}
            onChange={(e) => onChange(transform ? transform(e.target.value) : e.target.value)}
            placeholder={placeholder}
            className={inputClassName ?? 'pl-7 h-7 text-xs'}
            autoFocus
          />
          {active && (
            <button
              type="button"
              aria-label="Clear filter"
              title="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2"
              onClick={() => onChange('')}
            >
              <X className="h-3 w-3 text-muted-foreground" />
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
