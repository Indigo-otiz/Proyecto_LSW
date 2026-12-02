import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos (script de verificación)
import * as V from '../../scripts/provider-verifier/verify-providers.mjs';
// @ts-expect-error módulo .mjs sin tipos (fixtures de simulación)
import * as FX from '../../scripts/provider-verifier/fixtures.mjs';

// Fase 6C.2 D2–D5, tarea 7.1 (DE-12): verificación de solo lectura de acciones y cadena por rango.
// SIMULACIÓN: transporte de fixtures; ninguna solicitud real ni credencial.
type LogEntry = { url: string; method: string; headers: string[] };
const KEYS = { alpaca: { 'APCA-API-KEY-ID': 'SYNTH_KEY_1234', 'APCA-API-SECRET-KEY': 'SYNTH_SECRET_5678' } };
const run = async (scenario: string) => {
  const log: LogEntry[] = [];
  const rep = await V.runMarketScanVerification({ transport: FX.makeTransport(scenario, log), keys: KEYS, asOf: FX.SIM_AS_OF, secrets: ['SYNTH_KEY_1234', 'SYNTH_SECRET_5678'] });
  return { rep, log };
};
afterEach(() => vi.unstubAllGlobals());

describe('lista cerrada ampliada para acciones (solo GET de lectura)', () => {
  it('acepta snapshot y quotes/latest de acciones; rechaza cualquier otra ruta, host o método', () => {
    expect(V.checkAllowed('GET', 'https://data.alpaca.markets/v2/stocks/AAPL/snapshot?feed=iex')).toEqual({ provider: 'ALPACA', endpoint: '/v2/stocks/{symbol}/snapshot' });
    expect(V.checkAllowed('GET', 'https://data.alpaca.markets/v2/stocks/F/quotes/latest?feed=iex').endpoint).toBe('/v2/stocks/{symbol}/quotes/latest');
    for (const [method, url] of [
      ['GET', 'https://data.alpaca.markets/v2/stocks/AAPL/trades/latest'],
      ['GET', 'https://data.alpaca.markets/v2/stocks/AAPL/bars'],
      ['GET', 'https://data.alpaca.markets/v2/stocks/snapshots?symbols=AAPL'],
      ['GET', 'https://paper-api.alpaca.markets/v2/stocks/AAPL/snapshot'],
      ['GET', 'https://paper-api.alpaca.markets/v2/orders'],
      ['GET', 'https://api.alpaca.markets/v2/account'],
      ['POST', 'https://data.alpaca.markets/v2/stocks/AAPL/snapshot'],
      ['GET', 'http://data.alpaca.markets/v2/stocks/AAPL/snapshot'],
      ['GET', 'https://data.alpaca.markets/v2/stocks/aapl/snapshot'],
    ] as const) expect(() => V.checkAllowed(method, url), `${method} ${url}`).toThrow();
  });
});

describe('verificación de datos de mercado del escáner (simulación)', () => {
  it('respeta el presupuesto: como mucho 8 solicitudes GET, todas a Alpaca Market Data, sin claves en la URL ni en el informe', async () => {
    const { rep, log } = await run('ok');
    expect(V.MARKET_SCAN_BUDGET).toMatchObject({ symbols: ['AAPL', 'F'], maxRequests: 8, pageSize: 1000, maxPages: 2 });
    expect(log).toHaveLength(8);
    expect(rep.meta).toMatchObject({ requestsUsed: 8, maxRequests: 8, stopped: null });
    expect(log.every((l) => l.method === 'GET' && new URL(l.url).hostname === 'data.alpaca.markets')).toBe(true);
    const paths = log.map((l) => `${new URL(l.url).pathname}?${new URL(l.url).searchParams.get('feed') ?? new URL(l.url).searchParams.get('page_token') ?? ''}`);
    expect(paths).toEqual([
      '/v2/stocks/AAPL/snapshot?iex', '/v2/stocks/F/snapshot?iex', '/v2/stocks/AAPL/snapshot?sip', '/v2/stocks/AAPL/quotes/latest?iex',
      '/v1beta1/options/snapshots/AAPL?', '/v1beta1/options/snapshots/AAPL?p2', '/v1beta1/options/snapshots/F?', '/v1beta1/options/snapshots/F?p2',
    ]);
    const text = JSON.stringify(rep.results) + V.formatMarkdown(rep) + log.map((l) => l.url).join(' ');
    for (const secret of ['SYNTH_KEY_1234', 'SYNTH_SECRET_5678']) expect(text).not.toContain(secret);
  });

  it('pide la cadena por el rango 30–45 DTE ampliado un día por extremo, con limit=1000 y hasta 2 páginas', async () => {
    const { rep, log } = await run('ok');
    const chain = log.filter((l) => l.url.includes('/options/snapshots/'));
    for (const l of chain) {
      const q = new URL(l.url).searchParams;
      expect([q.get('limit'), q.get('expiration_date_gte'), q.get('expiration_date_lte')]).toEqual(['1000', '2026-12-11', '2026-12-28']);
    }
    const entries = rep.results.filter((r: { endpoint: string }) => r.endpoint === '/v1beta1/options/snapshots/{underlying}');
    expect(entries).toHaveLength(2);
    for (const e of entries) {
      expect(e.result).toBe('PASS');
      expect(e.coverage).toMatchObject({ pagesRead: 2, paginationExhausted: true, contractsReceived: 12, withQuote: 12, withQuoteTime: 12, expirationsObserved: ['2026-12-18', '2026-12-24'], outsideRange: 0 });
    }
  });

  it('registra feed y fechas de observación; el 403 de feed=sip es el previsto y no detiene', async () => {
    const { rep } = await run('ok');
    const [aapl, f, sip, latest] = rep.results;
    for (const e of [aapl, f]) {
      expect(e).toMatchObject({ result: 'PASS', http: 200 });
      expect(e.coverage).toMatchObject({ feed: 'iex', hasTrade: true, tradeTimestamp: '2026-11-12T14:59:58.123456789Z', hasCoherentQuote: true, quoteTimestamp: '2026-11-12T14:59:59.5Z' });
    }
    expect(sip).toMatchObject({ result: 'INCONCLUSIVE', http: 403, variant: 'AAPL feed=sip' });
    expect(sip.coverage.errorClass).toBe('FORBIDDEN_OR_NO_SUBSCRIPTION');
    expect(latest.coverage.sameQuoteAsSnapshot).toBe(true);
    expect(latest.notes.join(' ')).toContain('no vuelve a ser respaldo');
    expect(rep.meta.stopped).toBeNull();
  });

  it('precio sin fecha de la fuente: FAIL (el spot quedaría no disponible)', async () => {
    const { rep } = await run('scan-undated');
    expect(rep.results[0]).toMatchObject({ result: 'FAIL', missing: ['latestTrade.t', 'latestQuote.t'] });
  });

  it('se detiene de inmediato ante 429, sin reintentos ni más solicitudes, y conserva las cabeceras observadas', async () => {
    const { rep, log } = await run('scan-rate-limited');
    expect(log).toHaveLength(1);
    expect(rep.meta.stopped).toContain('429');
    expect(rep.results).toHaveLength(1);
    expect(rep.results[0].coverage.rateLimitHeadersObserved).toMatchObject({ 'x-ratelimit-reset': '1789000000' });
  });

  it('se detiene ante el rechazo de limit=1000 y ante el segundo 5xx', async () => {
    const rejected = await run('scan-limit-rejected');
    expect(rejected.rep.meta.stopped).toBe('rechazo de limit=1000');
    expect(rejected.log).toHaveLength(5); // 4 de acciones y la primera página de la cadena
    const errors = await run('scan-server-errors');
    expect(errors.rep.meta.stopped).toBe('segundo error 5xx');
    expect(errors.log).toHaveLength(2);
  });

  it('token pendiente tras 2 páginas: INCONCLUSIVE y ninguna tercera página', async () => {
    const { rep, log } = await run('scan-token-pending');
    expect(log.filter((l) => l.url.includes('/options/snapshots/AAPL'))).toHaveLength(2);
    const chain = rep.results.find((r: { endpoint: string }) => r.endpoint === '/v1beta1/options/snapshots/{underlying}');
    expect(chain).toMatchObject({ result: 'INCONCLUSIVE' });
    expect(chain.coverage.paginationExhausted).toBe(false);
    expect(rep.meta.requestsUsed).toBeLessThanOrEqual(8);
  });

  it('401 o 403 no previsto detienen la verificación', async () => {
    const auth = await V.runMarketScanVerification({ transport: async () => new Response('{}', { status: 401 }), keys: KEYS, asOf: FX.SIM_AS_OF });
    expect(auth.meta).toMatchObject({ requestsUsed: 1, stopped: '401: credenciales rechazadas' });
    const forbidden = await V.runMarketScanVerification({ transport: async () => new Response('{}', { status: 403 }), keys: KEYS, asOf: FX.SIM_AS_OF });
    expect(forbidden.meta).toMatchObject({ requestsUsed: 1, stopped: '403 no previsto' });
  });
});

describe('CLI --market-scan', () => {
  it('la simulación no usa la red ni credenciales', async () => {
    const net = vi.fn(async () => { throw new Error('red no permitida'); });
    vi.stubGlobal('fetch', net);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => { logs.push(String(m)); });
    expect(await V.main(['--market-scan'], {})).toBe(0);
    expect(net).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('Solicitudes: 8/8');
    expect(await V.main(['--market-scan', '--scenario', 'scan-rate-limited'], {})).toBe(5);
    vi.restoreAllMocks();
  });

  it('--real sin autorización termina con código 4 sin tocar la red; con ella, símbolos y presupuesto no se pueden cambiar', async () => {
    const net = vi.fn(async () => { throw new Error('red no permitida'); });
    vi.stubGlobal('fetch', net);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await V.main(['--market-scan', '--real', '--providers', 'ALPACA'], {})).toBe(4);
    const env = { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN, ALPACA_API_KEY_ID: 'SYNTH_KEY_1234', ALPACA_API_SECRET_KEY: 'SYNTH_SECRET_5678' };
    expect(await V.main(['--market-scan', '--real', '--providers', 'ALPACA', '--max-requests', '30'], env)).toBe(2);
    expect(await V.main(['--market-scan', '--real', '--providers', 'ALPACA', '--symbol', 'TSLA'], env)).toBe(2);
    expect(net).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
