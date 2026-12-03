import { describe, expect, it, vi } from 'vitest';

import { importWithRetry, isChunkLoadError } from './dynamic-import';

describe('isChunkLoadError', () => {
  it('recognises dynamic-import and stale-dep failures', () => {
    expect(
      isChunkLoadError(new Error('Failed to fetch dynamically imported module: /@fs/x.tsx')),
    ).toBe(true);
    expect(isChunkLoadError(new Error('Outdated Optimize Dep'))).toBe(true);
  });

  it('ignores ordinary errors', () => {
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('importWithRetry', () => {
  it('retries a transient failure and returns the module', async () => {
    const loader = vi
      .fn<() => Promise<{ default: string }>>()
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
      .mockResolvedValue({ default: 'module' });

    await expect(importWithRetry(loader, [0, 0])).resolves.toEqual({ default: 'module' });
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('rethrows after the retry budget is exhausted', async () => {
    const error = new Error('boom');
    const loader = vi.fn<() => Promise<never>>().mockRejectedValue(error);

    await expect(importWithRetry(loader, [0])).rejects.toBe(error);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
