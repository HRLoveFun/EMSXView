import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePersistedState } from './use-persisted-state';

describe('usePersistedState', () => {
  beforeEach(() => localStorage.clear());

  it('initializes from localStorage and writes updates back as JSON', () => {
    localStorage.setItem('demo', JSON.stringify(['A']));
    const { result } = renderHook(() => usePersistedState<string[]>('demo', []));
    expect(result.current[0]).toEqual(['A']);

    act(() => result.current[1](['A', 'B']));
    expect(result.current[0]).toEqual(['A', 'B']);
    expect(JSON.parse(localStorage.getItem('demo') ?? 'null')).toEqual(['A', 'B']);
  });

  it('uses fallback when stored value fails validation', () => {
    localStorage.setItem('flag', '"broken"');
    const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
    const { result } = renderHook(() => usePersistedState('flag', true, { validate: isBoolean }));
    expect(result.current[0]).toBe(true);
  });
});
