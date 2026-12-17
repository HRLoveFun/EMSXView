import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildQueryString,
  downloadResponse,
  readApiError,
  requestJson,
} from './http-client';

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('buildQueryString', () => {
  it('skips empty values and joins arrays with commas by default', () => {
    expect(buildQueryString({
      trader: ['HRCHEN', 'ALICE'],
      empty: '',
      nothing: undefined,
      zero: 0,
      flag: false,
    })).toBe('trader=HRCHEN%2CALICE&zero=0&flag=false');
  });

  it('supports repeated array keys when requested', () => {
    expect(buildQueryString({ ticker: ['A', 'B'] }, { arrayFormat: 'repeat' }))
      .toBe('ticker=A&ticker=B');
  });
});

describe('readApiError', () => {
  it('renders structured {code, message} payloads with bracket prefix', async () => {
    await expect(readApiError(jsonResponse(503, {
      error: { code: 'data_not_ready', message: 'not ready' },
    }))).resolves.toBe('[data_not_ready] not ready');
  });

  it('falls back to status for unknown JSON payloads (422 validation array)', async () => {
    await expect(readApiError(jsonResponse(422, {
      detail: [{ loc: ['body'], msg: 'invalid' }],
    }))).resolves.toBe('Request failed: 422');
  });

  it('uses gatewayHint only for gateway statuses with empty/proxy-failure text', async () => {
    await expect(readApiError(new Response('', { status: 503 }), {
      gatewayHint: 'service unavailable',
    })).resolves.toBe('service unavailable');
    await expect(readApiError(new Response('Internal Server Error', { status: 500 }), {
      gatewayHint: 'service unavailable',
    })).resolves.toBe('Internal Server Error');
  });
});

describe('requestJson', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('unwraps json.data by default and supports raw responses', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: { total_orders: 2 } }))
      .mockResolvedValueOnce(jsonResponse(200, [{ pool_id: 'SPX' }]));
    vi.stubGlobal('fetch', fetchMock);

    await expect(requestJson<{ total_orders: number }>('/api/tca/analyze', {
      method: 'POST',
      body: { filters: {} },
      timeoutMs: 0,
    })).resolves.toEqual({ total_orders: 2 });
    await expect(requestJson<Array<{ pool_id: string }>>('/api/marketview/pools', {
      unwrap: 'raw',
      timeoutMs: 0,
    })).resolves.toEqual([{ pool_id: 'SPX' }]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/tca/analyze');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ filters: {} }));
  });

  it('throws readApiError text on non-2xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      jsonResponse(503, { detail: { code: 'data_not_ready', message: 'not ready' } }),
    ));
    await expect(requestJson('/api/tca/analyze', { timeoutMs: 0 }))
      .rejects.toThrow('[data_not_ready] not ready');
  });

  it('downloadResponse uses Content-Disposition filename', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const name = await downloadResponse(new Response('csv', {
      status: 200,
      headers: { 'Content-Disposition': 'attachment; filename="result.csv"' },
    }), 'fallback.csv');
    expect(name).toBe('result.csv');
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });
});
