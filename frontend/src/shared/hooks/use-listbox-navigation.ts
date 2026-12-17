import { useCallback, useMemo, useState, type KeyboardEvent } from 'react';
import { matchesKeywords } from '@shared/lib/search-match';

export interface UseListboxNavigationOptions {
  options: ReadonlyArray<string>;
  selected?: ReadonlyArray<string>;
  displayNames?: Record<string, string>;
  /** 自定义可见选项排序（搜索过滤之后调用）；缺省：已选优先 + 字母序 */
  orderOptions?: (filtered: string[], selectedSet: ReadonlySet<string>, query: string) => string[];
  /** Enter：当前光标项（无光标时为 undefined） */
  onConfirm: (option: string | undefined) => void;
  onEscape: () => void;
  /** 空查询时按 Backspace */
  onBackspaceEmpty?: () => void;
}

export interface UseListboxNavigationResult {
  query: string;
  updateQuery: (value: string) => void;
  visibleOptions: string[];
  cursorValue: string | null;
  cursor: number;
  reset: () => void;
  moveCursor: (delta: number) => void;
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * 可搜索列表的键盘/查询状态机（SearchableSelect 与 MultiSelectFilterPopover 共用）：
 * 搜索过滤、排序、↑↓ 循环光标、Enter 确认、Esc 关闭、空查询 Backspace 删除末项。
 */
export function useListboxNavigation({
  options,
  selected = [],
  displayNames,
  orderOptions,
  onConfirm,
  onEscape,
  onBackspaceEmpty,
}: UseListboxNavigationOptions): UseListboxNavigationResult {
  const [query, setQuery] = useState('');
  const [cursorValue, setCursorValue] = useState<string | null>(null);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const visibleOptions = useMemo(() => {
    const filtered = options.filter((option) =>
      matchesKeywords(query, `${option} ${displayNames?.[option] ?? ''}`),
    );
    if (orderOptions) return orderOptions(filtered, selectedSet, query);
    return [...filtered].sort((a, b) => {
      const rank = (option: string) => (selectedSet.has(option) ? 0 : 1);
      return rank(a) - rank(b) || a.localeCompare(b, undefined, { sensitivity: 'base' });
    });
  }, [options, query, displayNames, orderOptions, selectedSet]);

  const cursor = cursorValue ? visibleOptions.indexOf(cursorValue) : -1;

  const updateQuery = useCallback((value: string) => {
    setQuery(value);
    setCursorValue(null);
  }, []);

  const reset = useCallback(() => {
    setQuery('');
    setCursorValue(null);
  }, []);

  const moveCursor = useCallback((delta: number) => {
    const count = visibleOptions.length;
    if (!count) return;
    const current = cursorValue ? visibleOptions.indexOf(cursorValue) : -1;
    const next = current < 0
      ? (delta > 0 ? 0 : count - 1)
      : (current + delta + count) % count;
    setCursorValue(visibleOptions[next] ?? null);
  }, [visibleOptions, cursorValue]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveCursor(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveCursor(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      onConfirm(cursor >= 0 ? visibleOptions[cursor] : undefined);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
      return;
    }
    if (event.key === 'Backspace' && !query && onBackspaceEmpty) {
      event.preventDefault();
      onBackspaceEmpty();
    }
  }, [moveCursor, onConfirm, cursor, visibleOptions, onEscape, query, onBackspaceEmpty]);

  return {
    query,
    updateQuery,
    visibleOptions,
    cursorValue,
    cursor,
    reset,
    moveCursor,
    handleKeyDown,
  };
}
