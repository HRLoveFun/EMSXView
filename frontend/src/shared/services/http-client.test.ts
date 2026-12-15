import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isAuthErrorMessage } from './http-client';

describe('isAuthErrorMessage', () => {
  it('matches all backend auth error variants', () => {
    for (const message of [
      'Not authenticated',
      'Invalid token: missing subject',
      'Invalid or expired token: signature',
      'Unauthorized',
      '401',
      'Authentication required',
    ]) {
      expect(isAuthErrorMessage(message)).toBe(true);
    }
    expect(isAuthErrorMessage('Backend unavailable')).toBe(false);
  });
});

describe('apiFetch timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('aborts and returns a timeout error when fetch hangs', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    })));

    const pending = apiFetch('/api/slow', { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(150);
    const result = await pending;

    expect(result.success).toBe(false);
    expect(result.error).toContain('timed out after 100ms');
  });

  it('propagates caller abort without reporting timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    })));

    const controller = new AbortController();
    const pending = apiFetch('/api/slow', { timeoutMs: 0, signal: controller.signal });
    controller.abort();
    const result = await pending;

    expect(result.success).toBe(false);
    expect(result.error).not.toContain('timed out');
  });
});
