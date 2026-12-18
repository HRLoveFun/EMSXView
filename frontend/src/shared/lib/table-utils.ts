/** 表格排序/分组通用纯函数（OrderTable、RouteTable 及后续表格复用）。 */

export type SortDirection = 'asc' | 'desc';

export interface TableSortConfig<TField extends string = string> {
  field: TField | null;
  direction: SortDirection;
}

export interface SortRowsOptions<T> {
  accessor?: (row: T, field: string) => unknown;
  /** 是否把空字符串视为 null（RouteTable 行为）；默认 false（OrderTable 行为） */
  emptyStringAsNull?: boolean;
}

/** 字段排序：null/undefined 永远排最后；支持字符串 localeCompare 与数值差。 */
export function sortRows<T>(
  rows: T[],
  config: TableSortConfig,
  options: SortRowsOptions<T> = {},
): T[] {
  if (!config.field) return rows;
  const field = config.field;
  const accessor = options.accessor
    ?? ((row: T, key: string) => (row as Record<string, unknown>)[key]);
  const emptyIsNull = options.emptyStringAsNull === true;
  return [...rows].sort((a, b) => {
    const aValue = accessor(a, field);
    const bValue = accessor(b, field);
    const aNull = aValue === undefined || aValue === null || (emptyIsNull && aValue === '');
    const bNull = bValue === undefined || bValue === null || (emptyIsNull && bValue === '');
    if (aNull && bNull) return 0;
    if (aNull) return 1;
    if (bNull) return -1;
    if (typeof aValue === 'string' && typeof bValue === 'string') {
      return config.direction === 'asc'
        ? aValue.localeCompare(bValue)
        : bValue.localeCompare(aValue);
    }
    if (typeof aValue === 'number' && typeof bValue === 'number') {
      return config.direction === 'asc' ? aValue - bValue : bValue - aValue;
    }
    return 0;
  });
}

export interface GroupRowsOptions<T> {
  primary: string;
  secondary?: string | null;
  accessor?: (row: T, field: string) => unknown;
  /** 空值判定使用 `value || '(empty)'`（RouteTable 行为）；默认 null/undefined/'' 判空 */
  coerceFalsy?: boolean;
}

export interface GroupedRows<T> {
  key: string;
  rows: T[];
  subGroups: Array<{ key: string; rows: T[] }> | null;
}

/** 按字段分组（支持一级/二级分组），组间按 key 字母序。 */
export function groupRows<T>(
  rows: T[],
  options: GroupRowsOptions<T>,
): GroupedRows<T>[] {
  const { primary, secondary = null, coerceFalsy = false } = options;
  if (primary === 'none' && (secondary === null || secondary === 'none')) {
    return [{ key: '_all', rows, subGroups: null }];
  }
  const accessor = options.accessor
    ?? ((row: T, key: string) => (row as Record<string, unknown>)[key]);
  const keyOf = (value: unknown): string => {
    if (coerceFalsy) return String(value || '(empty)');
    return value != null && value !== '' ? String(value) : '(empty)';
  };
  const hasSecondary = secondary !== null && secondary !== 'none';
  const groups: Record<string, { rows: T[]; subGroups: Record<string, T[]> | null }> = {};

  for (const row of rows) {
    const primaryKey = primary !== 'none' ? keyOf(accessor(row, primary)) : '_all';
    if (!groups[primaryKey]) {
      groups[primaryKey] = { rows: [], subGroups: hasSecondary ? {} : null };
    }
    if (hasSecondary && primary !== 'none' && secondary) {
      const secondaryKey = keyOf(accessor(row, secondary));
      const subGroups = groups[primaryKey].subGroups!;
      if (!subGroups[secondaryKey]) subGroups[secondaryKey] = [];
      subGroups[secondaryKey].push(row);
    } else {
      groups[primaryKey].rows.push(row);
    }
  }

  return Object.entries(groups)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, data]) => ({
      key,
      rows: data.rows,
      subGroups: data.subGroups
        ? Object.entries(data.subGroups)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([subKey, subRows]) => ({ key: subKey, rows: subRows }))
        : null,
    }));
}
