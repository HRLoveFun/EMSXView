import { beforeEach, describe, expect, it } from 'vitest';
import {
  readStorageItem,
  readStoredJson,
  removeStorageItem,
  writeStorageItem,
  writeStoredJson,
} from './storage';

describe('shared storage helpers', () => {
  beforeEach(() => localStorage.clear());

  it('reads/writes raw items and tolerates removal', () => {
    expect(readStorageItem('missing')).toBeNull();
    writeStorageItem('k', 'v');
    expect(readStorageItem('k')).toBe('v');
    removeStorageItem('k');
    expect(readStorageItem('k')).toBeNull();
  });

  it('falls back on corrupted JSON or validation failure', () => {
    writeStorageItem('bad', '{not-json');
    expect(readStoredJson('bad', { ok: true })).toEqual({ ok: true });

    writeStoredJson('num', 'not-a-number');
    const isNumber = (value: unknown): value is number => typeof value === 'number';
    expect(readStoredJson('num', 7, isNumber)).toBe(7);

    writeStoredJson('num', 42);
    expect(readStoredJson('num', 7, isNumber)).toBe(42);
  });
});
