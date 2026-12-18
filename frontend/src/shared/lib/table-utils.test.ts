import { describe, expect, it } from 'vitest';
import { groupRows, sortRows } from './table-utils';

interface Row {
  id: string;
  group: string | null;
  sub?: string;
  score?: number;
  note?: string;
}

const rows: Row[] = [
  { id: 'a', group: 'X', sub: 's2', score: 2, note: '' },
  { id: 'b', group: 'Y', sub: 's1', score: 1 },
  { id: 'c', group: null, score: 3 },
];

describe('sortRows', () => {
  it('returns the original array when no field is selected', () => {
    expect(sortRows(rows, { field: null, direction: 'asc' })).toBe(rows);
  });

  it('sorts numbers/strings and keeps nullish last', () => {
    expect(sortRows(rows, { field: 'score', direction: 'asc' }).map((r) => r.id))
      .toEqual(['b', 'a', 'c']);
    expect(sortRows(rows, { field: 'score', direction: 'desc' }).map((r) => r.id))
      .toEqual(['c', 'a', 'b']);
    expect(sortRows(rows, { field: 'note', direction: 'asc' }).map((r) => r.id))
      .toEqual(['a', 'b', 'c']);
  });

  it('supports emptyStringAsNull and custom accessors', () => {
    const emptyRows: Row[] = [
      { id: 'x', group: 'X', note: '' },
      { id: 'y', group: 'Y', note: 'b' },
    ];
    expect(sortRows(emptyRows, { field: 'note', direction: 'asc' }).map((r) => r.id))
      .toEqual(['x', 'y']);
    expect(sortRows(emptyRows, { field: 'note', direction: 'asc' }, { emptyStringAsNull: true }).map((r) => r.id))
      .toEqual(['y', 'x']);
    const reversed = sortRows(rows, { field: 'id', direction: 'desc' }, {
      accessor: (row, field) => row[field as keyof Row],
    });
    expect(reversed.map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('groupRows', () => {
  it('returns _all when primary is none', () => {
    expect(groupRows(rows, { primary: 'none' })).toEqual([
      { key: '_all', rows, subGroups: null },
    ]);
  });

  it('groups single level with (empty) bucket and sorted keys', () => {
    const grouped = groupRows(rows, { primary: 'group' });
    expect(grouped.map((g) => g.key)).toEqual(['(empty)', 'X', 'Y']);
    expect(grouped.find((g) => g.key === 'X')?.rows.map((r) => r.id)).toEqual(['a']);
  });

  it('supports secondary groups and coerceFalsy semantics', () => {
    const grouped = groupRows(rows, { primary: 'group', secondary: 'sub', coerceFalsy: true });
    expect(grouped.find((g) => g.key === 'X')?.subGroups).toEqual([
      { key: 's2', rows: [rows[0]] },
    ]);
    expect(grouped.find((g) => g.key === '(empty)')?.subGroups?.map((s) => s.key)).toEqual(['(empty)']);
    expect(grouped.find((g) => g.key === '(empty)')?.subGroups?.[0]?.rows.map((r) => r.id)).toEqual(['c']);
  });

  it('preserves primary-only and primary=secondary=non-none empty edge', () => {
    const grouped = groupRows(rows, { primary: 'group', secondary: null });
    expect(grouped.find((g) => g.key === 'X')?.rows.map((r) => r.id)).toEqual(['a']);
    expect(grouped.find((g) => g.key === 'X')?.subGroups).toBeNull();
  });
});
