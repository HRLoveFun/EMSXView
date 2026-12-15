import { beforeEach, describe, expect, it } from 'vitest';

import { getTokenRole, tokenService, TOKEN_KEY, TOKEN_CHANGED_EVENT } from './token-service';

function tokenWith(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
}

describe('getTokenRole', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('读取 JWT payload 中的角色', () => {
    tokenService.setToken(tokenWith({ sub: 'u1', role: 'admin' }));
    expect(getTokenRole()).toBe('admin');
  });

  it('没有 token 时返回 null', () => {
    expect(getTokenRole()).toBeNull();
  });

  it('格式错误时返回 null（不抛异常）', () => {
    tokenService.setToken('not-a-jwt');
    expect(getTokenRole()).toBeNull();
  });

  it('payload 缺 role 时返回 null', () => {
    tokenService.setToken(tokenWith({ sub: 'u1' }));
    expect(getTokenRole()).toBeNull();
  });
});

describe('tokenService 事件广播', () => {
  beforeEach(() => localStorage.clear());

  it('setToken / clearToken 派发 token 变更事件', () => {
    const events: Array<string | null> = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener(TOKEN_CHANGED_EVENT, listener);
    try {
      tokenService.setToken('abc');
      tokenService.clearToken();
      expect(events).toEqual(['abc', null]);
    } finally {
      window.removeEventListener(TOKEN_CHANGED_EVENT, listener);
    }
  });

  it('TOKEN_KEY 与 shared http-client 导出一致', async () => {
    const http = await import('./http-client');
    expect(http.TOKEN_KEY).toBe(TOKEN_KEY);
    expect(http.getToken()).toBeNull();
    tokenService.setToken('xyz');
    expect(http.getToken()).toBe('xyz');
  });
});
