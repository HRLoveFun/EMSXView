import { describe, expect, it } from 'vitest';

import { resolveMarketStateStreamUrl } from './api';

describe('resolveMarketStateStreamUrl', () => {
  it('small pools keep the explicit ticker whitelist', () => {
    const url = resolveMarketStateStreamUrl(['AAPL US Equity', 'MSFT US Equity'], 'SPX');
    expect(url).toContain('tickers=');
    expect(url).not.toContain('pool_id');
  });

  it('full index pools switch to pool_id to keep the handshake line short', () => {
    // SPX 503 只：ticker 拼进 URL 会超过 uvicorn/websockets 的 ~8KB 握手上限
    const tickers = Array.from({ length: 503 }, (_, i) => `T${i} US Equity`);
    const url = resolveMarketStateStreamUrl(tickers, 'SPX');
    expect(url).toContain('pool_id=SPX');
    expect(url).not.toContain('tickers=');
    expect(url.length).toBeLessThan(200);
  });

  it('without a pool id the tickers are the only whitelist', () => {
    const tickers = Array.from({ length: 503 }, (_, i) => `T${i} US Equity`);
    const url = resolveMarketStateStreamUrl(tickers);
    expect(url).toContain('tickers=');
    expect(url).not.toContain('pool_id');
  });

  it('appends token query when localStorage has emsx_token', () => {
    localStorage.setItem('emsx_token', 'abc.def.ghi');
    try {
      const url = resolveMarketStateStreamUrl(['AAPL US Equity'], 'SPX');
      expect(new URL(url).searchParams.get('token')).toBe('abc.def.ghi');
    } finally {
      localStorage.removeItem('emsx_token');
    }
  });
});
