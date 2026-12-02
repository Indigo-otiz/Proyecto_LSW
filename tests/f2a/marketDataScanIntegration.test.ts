import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { Request, Response as ExpressResponse } from 'express';
import {
  CHAIN_MAX_PAGES, CHAIN_PAGE_SIZE, CspMarketService, MarketUnavailableError, selectSpot,
} from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { MarketDataController } from '../../projects/rest-api/options_api/src/controllers/marketDataController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';
import { createMarketDataRouter } from '../../projects/rest-api/options_api/src/routes/v2/marketDataRoutes.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { getRuntimeSettings, parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { UNCONFIGURED_SHARED_PERSISTENCE } from '../../projects/rest-api/options_api/src/services/f2a/sharedPersistencePort.js';
import { CoreFeedService, type FeedProviderPort } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';
import { AlpacaOHLCVAdapter } from '../../projects/rest-api/options_api/src/adapters/market/alpaca/ohlcvAdapter.js';
import { AlpacaCandleService } from '../../projects/rest-api/options_api/src/services/market/alpacaCandleService.js';
import { WebullSandboxService } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullSandboxService.js';
import {
  DEFAULT_QUOTA_BLOCK_MS, PROCESS_QUOTA, ProviderQuotaError, QuotaRegistry, quotaKey,
} from '../../projects/rest-api/options_api/src/services/f2a/providerQuota.js';

// Fase 6C.2, frente D2–D5 (Change v2-fase6c2-d2d5-datos-mercado). DOBLES: `fetch` simulado y reloj inyectado;
// ninguna solicitud real ni credencial real. Cada bloque nombra el requisito MDS que comprueba.

const NOW = new Date('2026-11-13T20:00:00.000Z'); // corte de la lectura: viernes 13, 15:00 en Nueva York
const DS = 'POSTGRES_SUPABASE' as const;
const FROM = '2026-12-12', TO = '2026-12-29'; // R+29 … R+46 con R = 2026-11-13
const RANGE = { from: FROM, to: TO };
/** Credencial general sintética de Webull (no es la clave de demostración del adaptador). */
const WEBULL_ENV = { WEBULL_APP_KEY: 'SYNTH_WEBULL_KEY', WEBULL_APP_SECRET: 'SYNTH_WEBULL_SECRET' };
const DATA_HOST = 'data.alpaca.markets';

let clockMs = NOW.getTime();
const clock = () => new Date(clockMs);

function service(env: Record<string, string> = {}) {
  const settings = getRuntimeSettings(parseConfiguration({ ALPACA_API_KEY_ID: 'SYNTH_KEY', ALPACA_API_SECRET_KEY: 'SYNTH_SECRET', ...env }));
  DualDatabaseManager.configure(settings);
  const repo = {
    async getGeneralMarketCredentials(code: string) {
      if (code === 'ALPACA') {
        const apiKey = env.ALPACA_API_KEY_ID ?? 'SYNTH_KEY';
        const secretKey = env.ALPACA_API_SECRET_KEY ?? 'SYNTH_SECRET';
        return apiKey ? { apiKey, secretKey, baseUrl: 'https://data.alpaca.markets', authType: 'API_KEY' } : {};
      }
      if (code === 'WEBULL') {
        const apiKey = env.WEBULL_APP_KEY;
        const secretKey = env.WEBULL_APP_SECRET;
        return apiKey ? { apiKey, secretKey, baseUrl: 'https://openapi-paper.webull.com', authType: 'AK_SK' } : {};
      }
      return {};
    },
    async updateProviderCredentials() { return { success: true, message: 'ok' }; },
  };
  return new CspMarketService(new InMemoryF2ARepository(), settings, UNCONFIGURED_SHARED_PERSISTENCE, clock, repo as any);
}

type Handler = (url: string, n: number, init?: RequestInit) => Response | Promise<Response>;
/** Sustituye el `fetch` global y cuenta cada solicitud emitida. */
function stubFetch(handler: Handler) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return handler(String(url), calls.length, init);
  }));
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const occ = (exp: string, side: 'C' | 'P', strike: number, sym = 'AAPL') => `${sym}${exp.slice(2).replaceAll('-', '')}${side}${String(strike * 1000).padStart(8, '0')}`;
const quoted = (over: Record<string, unknown> = {}) => ({ latestQuote: { bp: 2, ap: 2.2, t: '2026-11-13T19:59:00Z' }, impliedVolatility: 0.3, greeks: { delta: -0.3 }, ...over });
/** `n` strikes con ambas patas cotizadas para un vencimiento. */
const pairs = (exp: string, n: number, from = 100) => Object.fromEntries(Array.from({ length: n }, (_, i) => [
  [occ(exp, 'C', from + i), quoted({ greeks: { delta: 0.3 } })], [occ(exp, 'P', from + i), quoted()],
]).flat());
const failure = async (p: Promise<unknown>): Promise<MarketUnavailableError> => {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(MarketUnavailableError);
  return err as MarketUnavailableError;
};

beforeEach(() => { clockMs = NOW.getTime(); PROCESS_QUOTA.limpiar(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('MDS-01/MDS-02/MDS-03 — cadena de Alpaca por rango, paginada y con cobertura declarada', () => {
  it('pide el rango de vencimientos con páginas de 1000 y devuelve solo los contratos publicados de ese rango', async () => {
    // El doble publica vencimientos a 7, 35 y 42 días; solo los dos últimos están en la ventana pedida.
    const calls = stubFetch(() => json({ snapshots: { ...pairs('2026-11-20', 2), ...pairs('2026-12-18', 2), ...pairs('2026-12-25', 2) } }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain(`limit=${CHAIN_PAGE_SIZE}`);
    expect(calls[0]!.url).toContain(`expiration_date_gte=${FROM}`);
    expect(calls[0]!.url).toContain(`expiration_date_lte=${TO}`);
    expect(calls[0]!.url).not.toContain('expiration_date=');
    expect(out.expirations).toEqual(['2026-12-18', '2026-12-25']);
    expect(new Set(out.strikes.map((r) => r.put.expirationDate))).toEqual(new Set(['2026-12-18', '2026-12-25']));
    expect(out.coverage).toMatchObject({ status: 'COMPLETE', pagesFetched: 1, maxPages: CHAIN_MAX_PAGES, pageSize: 1000, contractsReceived: 12, filters: { expirationFrom: FROM, expirationTo: TO } });
    expect(out.provider).toBe('ALPACA');
  });

  it('una sola página sin token: una solicitud y cobertura COMPLETE', async () => {
    const calls = stubFetch(() => json({ snapshots: pairs('2026-12-18', 3), next_page_token: null }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(calls).toHaveLength(1);
    expect(out.coverage).toMatchObject({ status: 'COMPLETE', pagesFetched: 1 });
    expect(out.coverage.reason).toBeUndefined();
  });

  it('token agotado en la segunda página: reúne ambas con dos solicitudes y cobertura COMPLETE', async () => {
    const calls = stubFetch((_u, n) => (n === 1 ? json({ snapshots: pairs('2026-12-18', 2, 100), next_page_token: 'T2' }) : json({ snapshots: pairs('2026-12-18', 2, 200) })));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toContain('page_token=T2');
    expect(out.strikes.map((r) => r.strikeCents)).toEqual([10000, 10100, 20000, 20100]);
    expect(out.coverage).toMatchObject({ status: 'COMPLETE', pagesFetched: 2, contractsReceived: 8 });
  });

  it('token pendiente tras la segunda página: no hay tercera solicitud y la cobertura es INCOMPLETE PAGE_LIMIT_REACHED', async () => {
    const calls = stubFetch((_u, n) => json({ snapshots: pairs('2026-12-18', 2, 100 * n), next_page_token: `T${n + 1}` }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(calls).toHaveLength(2);
    expect(out.coverage).toMatchObject({ status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED', pagesFetched: 2 });
    expect(out.strikes).toHaveLength(4); // lo recibido se entrega, declarado como parcial
  });

  it('fallo en la segunda página: cadena no disponible con motivo; la primera página no se entrega como cadena', async () => {
    const calls = stubFetch((_u, n) => (n === 1 ? json({ snapshots: pairs('2026-12-18', 2), next_page_token: 'T2' }) : json({ message: 'boom' }, 500)));
    const err = await failure(service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE));
    expect(calls).toHaveLength(2);
    expect(err).toMatchObject({ reasonCode: 'PROVIDER_UNREACHABLE', provider: 'ALPACA' });
  });

  it('vencimiento de 202 contratos: se entregan los 101 strikes, sin recorte a 20', async () => {
    stubFetch(() => json({ snapshots: pairs('2026-12-18', 101) }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(out.strikes).toHaveLength(101);
    expect(out.coverage).toMatchObject({ contractsReceived: 202, withoutQuote: 0, unpaired: 0 });
    // La consulta por un vencimiento (ChainView) tampoco recorta.
    const single = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, '2026-12-18');
    expect(single.strikes).toHaveLength(101);
  });

  it('rango sin contratos publicados: cadena vacía con cobertura COMPLETE, distinta de «no disponible»', async () => {
    const calls = stubFetch(() => json({ snapshots: {} }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(calls).toHaveLength(1); // no se amplía el rango ni se elige otro vencimiento
    expect(out.strikes).toEqual([]);
    expect(out.unpaired).toEqual([]);
    expect(out.coverage).toMatchObject({ status: 'COMPLETE', contractsReceived: 0 });
  });

  it('contratos sin Greeks: se cuentan y no reciben valores supuestos', async () => {
    stubFetch(() => json({ snapshots: {
      [occ('2026-12-18', 'C', 100)]: { latestQuote: { bp: 1, ap: 1.1 } },
      [occ('2026-12-18', 'P', 100)]: { latestQuote: { bp: 1, ap: 1.1 }, impliedVolatility: 0.31 },
      [occ('2026-12-18', 'P', 105)]: { dailyBar: { c: 3 } }, // sin cotización: descartado y contado
    } }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(out.coverage).toMatchObject({ contractsReceived: 3, withoutQuote: 1, withoutGreeks: 2 });
    expect(out.strikes[0]!.call).toMatchObject({ impliedVolatility: null, delta: null });
    expect(out.strikes[0]!.put).toMatchObject({ impliedVolatility: 0.31, delta: null });
  });

  it('fallo del proveedor: no disponible con código de motivo, nunca una cadena vacía', async () => {
    stubFetch(() => json({ message: 'forbidden' }, 403));
    expect(await failure(service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE))).toMatchObject({ reasonCode: 'PROVIDER_REJECTED', provider: 'ALPACA' });
    stubFetch(() => { throw new TypeError('fetch failed'); });
    expect(await failure(service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE))).toMatchObject({ reasonCode: 'PROVIDER_UNREACHABLE' });
    const noCreds = new CspMarketService(new InMemoryF2ARepository(), getRuntimeSettings(parseConfiguration({})), UNCONFIGURED_SHARED_PERSISTENCE, clock);
    DualDatabaseManager.configure(getRuntimeSettings(parseConfiguration({})));
    expect(await failure(noCreds.getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE))).toMatchObject({ reasonCode: 'CREDENTIALS_MISSING' });
  });

  it('rango inválido: se rechaza con 400 antes de consultar al proveedor', async () => {
    const calls = stubFetch(() => json({ snapshots: {} }));
    const app = express();
    app.use('/market', createMarketRouter(new CspMarketController(service(), 'test')));
    for (const q of [
      'expirationFrom=2026-12-29&expirationTo=2026-12-12',            // invertido
      'expirationFrom=mañana&expirationTo=2026-12-29',                // mal formado
      'expirationFrom=2026-12-12',                                    // incompleto
      'expirationFrom=2026-12-12&expirationTo=2027-03-01',            // supera 60 días
      'expiration=2026-12-18&expirationFrom=2026-12-12&expirationTo=2026-12-29', // excluyentes
    ]) expect((await request(app).get(`/market/chain/AAPL?live=true&provider=ALPACA&${q}`)).status, q).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('MDS-09/MDS-06 — contratos sin pata opuesta y fecha de la cotización del contrato', () => {
  it('put cotizado sin call: va al campo aditivo, no hay fila emparejada ni se crea el call', async () => {
    stubFetch(() => json({ snapshots: {
      ...pairs('2026-12-18', 1, 100),
      [occ('2026-12-18', 'P', 95)]: quoted(),
      [occ('2026-12-18', 'C', 95)]: { dailyBar: { c: 9 } }, // el call no cotiza
    } }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(out.strikes.map((r) => r.strikeCents)).toEqual([10000]);
    expect(out.unpaired).toHaveLength(1);
    expect(out.unpaired[0]).toMatchObject({ symbol: occ('2026-12-18', 'P', 95), optionType: 'PUT', strikeCents: 9500, bidCents: 200, askCents: 220, delta: -0.3 });
    expect(JSON.stringify(out)).not.toContain(occ('2026-12-18', 'C', 95));
    expect(out.coverage.unpaired).toBe(1);
  });

  it('la fecha de la cotización se transporta cuando el proveedor la publica y queda ausente cuando no', async () => {
    stubFetch(() => json({ snapshots: {
      [occ('2026-12-18', 'C', 100)]: { latestQuote: { bp: 1, ap: 1.1, t: '2026-11-13T19:58:30.123456789Z' } },
      [occ('2026-12-18', 'P', 100)]: { latestQuote: { bp: 1, ap: 1.1 } },
    } }));
    const out = await service().getOptionChain('AAPL', 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    expect(out.strikes[0]!.call.quoteObservedAt).toBe('2026-11-13T19:58:30.123456789Z'); // original, sin normalizar
    expect(out.strikes[0]!.put.quoteObservedAt).toBeNull(); // nunca la hora de carga
  });

  it('el controlador entrega unpaired, coverage y provider junto a las filas emparejadas de siempre', async () => {
    stubFetch(() => json({ snapshots: { ...pairs('2026-12-18', 1), [occ('2026-12-18', 'P', 95)]: quoted() } }));
    const app = express();
    const svc = service();
    vi.spyOn(svc, 'getMarketCapabilities').mockResolvedValue([{ capability: 'OPTION_CHAIN', categoryName: '', activeProviderCode: 'ALPACA', activeProviderName: '', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] }]);
    app.use('/market', createMarketRouter(new CspMarketController(svc, 'test')));
    const res = await request(app).get(`/market/chain/AAPL?live=true&expirationFrom=${FROM}&expirationTo=${TO}`);
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('ALPACA');
    expect(res.body.data).toHaveLength(1);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(['call', 'put', 'strikeCents']);
    expect(res.body.unpaired).toHaveLength(1);
    expect(res.body.coverage.status).toBe('COMPLETE');
  });
});

describe('MDS-01/MDS-03 — Yahoo y Webull: vencimientos del rango y cobertura UNKNOWN', () => {
  const epoch = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
  const yahooContract = (exp: string, strike: number, side: 'C' | 'P') => ({ contractSymbol: occ(exp, side, strike), strike, expiration: epoch(exp), bid: 1, ask: 1.2, impliedVolatility: 0.3 });

  it('Yahoo: consulta cada vencimiento publicado del rango y declara cobertura UNKNOWN', async () => {
    const published = ['2026-11-20', '2026-12-18', '2026-12-25', '2027-01-15'];
    const calls = stubFetch((url) => {
      if (url.includes('fc.yahoo.com')) return new Response('', { status: 200, headers: { 'set-cookie': 'A=1; Path=/' } });
      if (url.includes('getcrumb')) return new Response('CRUMB', { status: 200 });
      const date = /[?&]date=(\d+)/.exec(url)?.[1];
      const exp = date ? new Date(Number(date) * 1000).toISOString().slice(0, 10) : published[0]!;
      return json({ optionChain: { result: [{ expirationDates: published.map(epoch), options: [{ expirationDate: epoch(exp), calls: [yahooContract(exp, 100, 'C')], puts: [yahooContract(exp, 100, 'P')] }] }] } });
    });
    const out = await service().getOptionChain('AAPL', 22400, true, 'YAHOO_FINANCE', DS, undefined, undefined, RANGE);
    const chainCalls = calls.filter((c) => c.url.includes('/v7/finance/options/'));
    expect(chainCalls).toHaveLength(3); // la primera (sin fecha) y una por vencimiento del rango
    expect(new Set(out.strikes.map((r) => r.call.expirationDate))).toEqual(new Set(['2026-12-18', '2026-12-25']));
    expect(out.coverage).toMatchObject({ status: 'UNKNOWN', contractsReceived: 6 });
    expect(out.provider).toBe('YAHOO_FINANCE');
  });

  it('Yahoo: con más vencimientos publicados en el rango que el tope, consulta como mucho 5 y declara el recorte', async () => {
    const published = ['2026-11-20', '2026-12-14', '2026-12-16', '2026-12-18', '2026-12-21', '2026-12-23', '2026-12-28'];
    const calls = stubFetch((url) => {
      if (url.includes('fc.yahoo.com')) return new Response('', { status: 200, headers: { 'set-cookie': 'A=1; Path=/' } });
      if (url.includes('getcrumb')) return new Response('CRUMB', { status: 200 });
      const date = /[?&]date=(\d+)/.exec(url)?.[1];
      const exp = date ? new Date(Number(date) * 1000).toISOString().slice(0, 10) : published[0]!;
      return json({ optionChain: { result: [{ expirationDates: published.map(epoch), options: [{ expirationDate: epoch(exp), calls: [yahooContract(exp, 100, 'C')], puts: [yahooContract(exp, 100, 'P')] }] }] } });
    });
    const out = await service().getOptionChain('AAPL', 22400, true, 'YAHOO_FINANCE', DS, undefined, undefined, RANGE);
    expect(calls.filter((c) => c.url.includes('/v7/finance/options/'))).toHaveLength(5);
    expect(out.coverage).toMatchObject({ status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED', pagesFetched: 5, maxPages: 5 });
    expect(out.coverage.pagesFetched).toBeLessThanOrEqual(out.coverage.maxPages);
  });

  it('Webull sin credencial general: CREDENTIALS_MISSING sin llamar al adaptador ni emitir solicitudes', async () => {
    const adapter = vi.spyOn(WebullSandboxService.getInstance(), 'getOptionChain');
    const calls = stubFetch(() => json({}));
    expect(await failure(service().getOptionChain('AAPL', 22400, true, 'WEBULL', DS, undefined, undefined, RANGE))).toMatchObject({ reasonCode: 'CREDENTIALS_MISSING', provider: 'WEBULL' });
    expect(adapter).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);

  });

  it('Webull: filtra lo recibido al rango y declara cobertura UNKNOWN, sin recorte', async () => {
    const item = (exp: string, strike: number, direction: 'CALL' | 'PUT') => ({ symbol: occ(exp, direction === 'CALL' ? 'C' : 'P', strike), strikePrice: String(strike), direction, expireDate: exp, bid: '1.4', ask: '1.5' });
    const contracts = [...Array.from({ length: 30 }, (_, i) => [item('2026-12-18', 100 + i, 'CALL'), item('2026-12-18', 100 + i, 'PUT')]).flat(), item('2026-11-20', 100, 'CALL'), item('2026-11-20', 100, 'PUT')];
    vi.spyOn(WebullSandboxService.getInstance(), 'getOptionChain').mockResolvedValue(contracts);
    const out = await service(WEBULL_ENV).getOptionChain('AAPL', 22400, true, 'WEBULL', DS, undefined, undefined, RANGE);
    expect(out.strikes).toHaveLength(30);
    expect(out.strikes.every((r) => r.call.expirationDate === '2026-12-18')).toBe(true);
    expect(out.coverage).toMatchObject({ status: 'UNKNOWN', contractsReceived: 62 });
  });
});

describe('MDS-04 — proveedor activo por capacidad, sin sustitución', () => {
  const res = () => { const r = { status: vi.fn(), json: vi.fn() }; r.status.mockReturnValue(r); return r; };
  const cap = (capability: string, activeProviderCode: string, supported: string[]) => ({ capability, activeProviderCode, supportedProviders: supported.map((code) => ({ code, displayName: code })) });
  const req = (params: Record<string, string>, query: Record<string, string> = { live: 'true' }) => ({ params, query, headers: { 'x-datastore-mode': 'MONGODB' } }) as unknown as Request;

  it('QUOTE y OPTION_CHAIN con proveedores distintos: cada consulta usa el suyo y la respuesta lo identifica', async () => {
    const quote = vi.fn(async () => ({ symbol: 'AAPL', spotPriceCents: 10000, provider: 'YAHOO_FINANCE' }));
    const chain = vi.fn(async () => ({ strikes: [], unpaired: [], source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', coverage: { status: 'COMPLETE' } }));
    const svc = { getMarketCapabilities: vi.fn(async () => [cap('QUOTE', 'YAHOO_FINANCE', ['ALPACA', 'YAHOO_FINANCE']), cap('OPTION_CHAIN', 'ALPACA', ['ALPACA', 'YAHOO_FINANCE'])]), getSpotQuote: quote, getOptionChain: chain } as unknown as CspMarketService;
    const controller = new CspMarketController(svc, 'production');
    const q = res(), c = res();
    await controller.getQuote(req({ symbol: 'AAPL' }), q as unknown as ExpressResponse);
    await controller.getOptionChain(req({ underlying: 'AAPL' }, { live: 'true', expirationFrom: FROM, expirationTo: TO }), c as unknown as ExpressResponse);
    expect(quote).toHaveBeenCalledWith('AAPL', true, 'YAHOO_FINANCE', 'MONGODB');
    expect(chain.mock.calls[0]!.slice(3, 4)).toEqual(['ALPACA']);
    expect(chain.mock.calls[0]!.at(-1)).toEqual(RANGE);
    expect(q.json.mock.calls[0]![0]).toMatchObject({ provider: 'YAHOO_FINANCE' });
    expect(c.json.mock.calls[0]![0]).toMatchObject({ provider: 'ALPACA' });
  });

  it('capacidad sin proveedor activo → PROVIDER_NOT_CONFIGURED; catálogo ilegible → STORE_UNAVAILABLE; nunca un proveedor por defecto', async () => {
    const quote = vi.fn();
    const empty = new CspMarketController({ getMarketCapabilities: vi.fn(async () => [cap('QUOTE', '', ['ALPACA'])]), getSpotQuote: quote } as unknown as CspMarketService, 'production');
    const a = res();
    await empty.getQuote(req({ symbol: 'AAPL' }), a as unknown as ExpressResponse);
    expect(a.status).toHaveBeenCalledWith(503);
    expect(a.json.mock.calls[0]![0].error).toMatchObject({ reasonCode: 'PROVIDER_NOT_CONFIGURED' });
    const broken = new CspMarketController({ getMarketCapabilities: vi.fn(async () => { throw new Error('db down'); }), getSpotQuote: quote, getOptionChain: quote } as unknown as CspMarketService, 'production');
    const b = res(), c = res();
    await broken.getQuote(req({ symbol: 'AAPL' }), b as unknown as ExpressResponse);
    await broken.getOptionChain(req({ underlying: 'AAPL' }), c as unknown as ExpressResponse);
    for (const r of [b, c]) {
      expect(r.status).toHaveBeenCalledWith(503);
      expect(r.json.mock.calls[0]![0].error).toMatchObject({ reasonCode: 'STORE_UNAVAILABLE' });
    }
    expect(quote).not.toHaveBeenCalled();
  });

  it('TRADINGVIEW como proveedor de QUOTE: PROVIDER_NOT_SUPPORTED, sin consultar Yahoo ni ningún otro proveedor', async () => {
    const calls = stubFetch(() => json({}));
    const err = await failure(service().getSpotQuote('AAPL', true, 'TRADINGVIEW', DS));
    expect(err).toMatchObject({ reasonCode: 'PROVIDER_NOT_SUPPORTED', provider: 'TRADINGVIEW' });
    expect(calls).toHaveLength(0);
  });

  it('BARS: sin adaptador, sin proveedor o con el catálogo ilegible las velas son no disponibles y no se consulta otro proveedor', async () => {
    const getCandles = vi.fn(async () => ({ symbol: 'AAPL', timeframe: '1Day' as const, bars: [], count: 0, source: 'ALPACA' as const, asOf: NOW.toISOString() }));
    const app = (reader: () => Promise<{ capability: string; activeProviderCode: string }[]>) => {
      const a = express();
      a.use('/md', createMarketDataRouter(new MarketDataController({ getCandles }, reader)));
      return a;
    };
    const unsupported = await request(app(async () => [{ capability: 'BARS', activeProviderCode: 'WEBULL' }])).get('/md/candles?symbol=AAPL');
    expect(unsupported.status).toBe(503);
    expect(unsupported.body).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_SUPPORTED', provider: 'WEBULL' });
    expect((await request(app(async () => [{ capability: 'BARS', activeProviderCode: '' }])).get('/md/candles?symbol=AAPL')).body.reasonCode).toBe('PROVIDER_NOT_CONFIGURED');
    expect((await request(app(async () => { throw new Error('db down'); })).get('/md/candles?symbol=AAPL')).body.reasonCode).toBe('STORE_UNAVAILABLE');
    expect(getCandles).not.toHaveBeenCalled();
    expect((await request(app(async () => [{ capability: 'BARS', activeProviderCode: 'ALPACA' }])).get('/md/candles?symbol=AAPL')).status).toBe(200);
    expect(getCandles).toHaveBeenCalledTimes(1);
  });
});

describe('MDS-05/MDS-06/MDS-12 — spot con base, feed e instantes originales', () => {
  const TRADE_TODAY = '2026-11-13T15:00:00Z', QUOTE_TODAY = '2026-11-13T19:59:00Z';
  const TRADE_YESTERDAY = '2026-11-12T20:59:00Z', AFTER = '2026-11-13T20:00:05Z';
  const spot = async (snap: unknown, env: Record<string, string> = {}) => {
    const calls = stubFetch(() => json(snap));
    return { calls, quote: await service(env).getSpotQuote('AAPL', true, 'ALPACA', DS) };
  };
  const unavailable = async (snap: unknown) => {
    const calls = stubFetch(() => json(snap));
    return { calls, err: await failure(service().getSpotQuote('AAPL', true, 'ALPACA', DS)) };
  };

  it('una sola solicitud con el feed configurado; la respuesta declara el feed (por defecto iex, el de las velas)', async () => {
    const { calls, quote } = await spot({ latestTrade: { p: 224.23, t: TRADE_TODAY } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://${DATA_HOST}/v2/stocks/AAPL/snapshot?feed=iex`);
    expect(quote).toMatchObject({ feed: 'iex', provider: 'ALPACA', capturedAt: NOW.toISOString() });
    const sip = await spot({ latestTrade: { p: 224.23, t: TRADE_TODAY } }, { ALPACA_STOCK_FEED: 'sip' });
    expect(sip.calls[0]!.url).toContain('feed=sip');
    expect(sip.quote.feed).toBe('sip');
  });

  it('feed rechazado: no disponible con el motivo del rechazo, sin cambiar de feed ni de endpoint (antes: respaldo a quotes/latest)', async () => {
    const calls = stubFetch(() => json({ message: 'subscription does not permit querying recent SIP data' }, 403));
    const err = await failure(service().getSpotQuote('AAPL', true, 'ALPACA', DS));
    expect(calls).toHaveLength(1);
    expect(calls.some((c) => c.url.includes('quotes/latest'))).toBe(false);
    expect(err).toMatchObject({ reasonCode: 'PROVIDER_REJECTED', provider: 'ALPACA' });
  });

  it('operación y cotización del mismo día: LAST_TRADE con la fecha de la operación; se conserva el instante de la cotización', async () => {
    const { quote } = await spot({ latestTrade: { p: 224.23, t: TRADE_TODAY }, latestQuote: { bp: 224.5, ap: 224.7, t: QUOTE_TODAY } });
    expect(quote).toMatchObject({ spotPriceCents: 22423, priceBasis: 'LAST_TRADE', observedAt: TRADE_TODAY, timestamp: TRADE_TODAY, tradeObservedAt: TRADE_TODAY, quoteObservedAt: QUOTE_TODAY, bidCents: 22450, askCents: 22470 });
  });

  it('cotización de una fecha posterior a la operación: QUOTE_MID con la fecha de la cotización (antes: el bid o el ask como spot)', async () => {
    const { quote } = await spot({ latestTrade: { p: 220, t: TRADE_YESTERDAY }, latestQuote: { bp: 224.5, ap: 224.7, t: QUOTE_TODAY } });
    expect(quote).toMatchObject({ spotPriceCents: 22460, priceBasis: 'QUOTE_MID', observedAt: QUOTE_TODAY, tradeObservedAt: TRADE_YESTERDAY, quoteObservedAt: QUOTE_TODAY });
  });

  it('operación de una fecha posterior a la cotización: LAST_TRADE', async () => {
    const { quote } = await spot({ latestTrade: { p: 224.23, t: TRADE_TODAY }, latestQuote: { bp: 219, ap: 219.2, t: TRADE_YESTERDAY } });
    expect(quote).toMatchObject({ spotPriceCents: 22423, priceBasis: 'LAST_TRADE', observedAt: TRADE_TODAY });
  });

  it('solo cotización bid/ask coherente: QUOTE_MID; el spot no es el bid ni el ask', async () => {
    const { quote } = await spot({ latestQuote: { bp: 224.5, ap: 224.7, t: QUOTE_TODAY } });
    expect(quote).toMatchObject({ spotPriceCents: 22460, priceBasis: 'QUOTE_MID', observedAt: QUOTE_TODAY, tradeObservedAt: null });
  });

  it('operación posterior al corte junto a una cotización válida: no se usa ni se recorta; QUOTE_MID', async () => {
    const { quote } = await spot({ latestTrade: { p: 230, t: AFTER }, latestQuote: { bp: 224.5, ap: 224.7, t: QUOTE_TODAY } });
    expect(quote).toMatchObject({ spotPriceCents: 22460, priceBasis: 'QUOTE_MID', observedAt: QUOTE_TODAY, tradeObservedAt: AFTER });
  });

  it('todas las observaciones posteriores al corte → OBSERVATION_AFTER_CUTOFF', async () => {
    expect((await unavailable({ latestTrade: { p: 230, t: AFTER }, latestQuote: { bp: 229, ap: 231, t: AFTER } })).err.reasonCode).toBe('OBSERVATION_AFTER_CUTOFF');
  });

  it('solo cierre de barra, o un solo lado de la cotización → NO_CURRENT_PRICE (antes: el cierre o el lado suelto como spot)', async () => {
    expect((await unavailable({ minuteBar: { c: 224, t: QUOTE_TODAY }, dailyBar: { c: 223 } })).err.reasonCode).toBe('NO_CURRENT_PRICE');
    expect((await unavailable({ latestQuote: { bp: 224.5, ap: 0, t: QUOTE_TODAY } })).err.reasonCode).toBe('NO_CURRENT_PRICE');
    expect((await unavailable({ latestQuote: { bp: 0, ap: 224.7, t: QUOTE_TODAY }, dailyBar: { c: 223 } })).err.reasonCode).toBe('NO_CURRENT_PRICE');
  });

  it('precio sin fecha publicada → OBSERVATION_TIME_UNKNOWN (antes: se le asignaba la hora actual)', async () => {
    expect((await unavailable({ latestTrade: { p: 224.23 } })).err.reasonCode).toBe('OBSERVATION_TIME_UNKNOWN');
  });

  it('precio antiguo: se entrega con su fecha original y su base, sin rejuvenecerlo ni aplicar un umbral nuevo', async () => {
    const old = '2026-11-06T20:59:59Z';
    const { quote } = await spot({ latestTrade: { p: 210, t: old } });
    expect(quote).toMatchObject({ spotPriceCents: 21000, priceBasis: 'LAST_TRADE', observedAt: old, timestamp: old });
  });

  it('misma entrada y mismo corte: mismo resultado', () => {
    const snap = { latestTrade: { p: 220, t: TRADE_YESTERDAY }, latestQuote: { bp: 224.5, ap: 224.7, t: QUOTE_TODAY } };
    expect(selectSpot(snap, NOW.toISOString())).toEqual(selectSpot(structuredClone(snap), NOW.toISOString()));
  });

  it('Webull: precio sin last_trade_time → OBSERVATION_TIME_UNKNOWN tras su GET, sin fallback', async () => {
    const calls = stubFetch((_url, _n, init) => {
      expect(init?.method).toBe('GET');
      return json([{ symbol: 'AAPL', price: '224.23', bid: '224.20', ask: '224.26' }]);
    });
    expect(await failure(service(WEBULL_ENV).getSpotQuote('AAPL', true, 'WEBULL', DS))).toMatchObject({ reasonCode: 'OBSERVATION_TIME_UNKNOWN', provider: 'WEBULL' });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe('https://api.sandbox.webull.com');
    expect(url.pathname).toBe('/market-data/stocks/snapshots/list');
    expect(url.searchParams.get('symbols')).toBe('AAPL');
    expect(url.searchParams.get('category')).toBe('US_STOCK');
  });

  it('Webull: conserva last_trade_time en epoch ms y nunca lo sustituye por el instante de captura', async () => {
    const observedAt = new Date(TRADE_TODAY).toISOString();
    const calls = stubFetch((_url, _n, init) => {
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('error');
      return json([{ symbol: 'AAPL', price: '224.23', bid: '224.20', ask: '224.26',
        last_trade_time: String(Date.parse(TRADE_TODAY)) }]);
    });
    expect(await service(WEBULL_ENV).getSpotQuote('AAPL', true, 'WEBULL', DS)).toMatchObject({
      spotPriceCents: 22423, bidCents: 22420, askCents: 22426, priceBasis: 'LAST_TRADE',
      observedAt, timestamp: observedAt, tradeObservedAt: observedAt, quoteObservedAt: null,
      capturedAt: NOW.toISOString(), provider: 'WEBULL', feed: 'WEBULL_SANDBOX', source: 'WEBULL_OPENAPI_SANDBOX',
    });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.url).origin).toBe('https://api.sandbox.webull.com');
  });

  it('Yahoo sin fecha publicada del precio → no disponible, sin asignarle la hora de captura', async () => {
    stubFetch((url) => {
      if (url.includes('/v8/finance/chart/')) return json({ chart: { result: [{ meta: { regularMarketPrice: 224.23 } }] } });
      if (url.includes('fc.yahoo.com')) return new Response('', { status: 200, headers: { 'set-cookie': 'A=1; Path=/' } });
      if (url.includes('getcrumb')) return new Response('CRUMB', { status: 200 });
      return json({ optionChain: { result: [{ quote: { regularMarketPrice: 224.23 } }] } });
    });
    expect(await failure(service().getSpotQuote('AAPL', true, 'YAHOO_FINANCE', DS))).toMatchObject({ reasonCode: 'OBSERVATION_TIME_UNKNOWN', provider: 'YAHOO_FINANCE' });
    stubFetch(() => json({ chart: { result: [{ meta: { regularMarketPrice: 224.23, regularMarketTime: Date.parse(TRADE_TODAY) / 1000 } }] } }));
    expect(await service().getSpotQuote('AAPL', true, 'YAHOO_FINANCE', DS)).toMatchObject({ spotPriceCents: 22423, priceBasis: 'LAST_TRADE', observedAt: '2026-11-13T15:00:00.000Z', bidCents: null, askCents: null });
  });
});

describe('MDS-13 — registro de bloqueos: instante de reanudación', () => {
  const T = NOW.getTime();
  const headers = (h: Record<string, string>) => new Headers(h);
  const until = (alpaca: boolean, h: Record<string, string>) => new QuotaRegistry().registrar429('k', alpaca, headers(h), T);

  it('Retry-After estándar: segundos o fecha HTTP', () => {
    expect(until(false, { 'Retry-After': '30' })).toBe(T + 30_000);
    expect(until(false, { 'Retry-After': new Date(T + 90_000).toUTCString() })).toBe(T + 90_000);
  });

  it('X-RateLimit-Reset de Alpaca como época Unix en segundos; con dos indicaciones válidas, la más lejana', () => {
    expect(until(true, { 'X-RateLimit-Reset': String(T / 1000 + 45) })).toBe(T + 45_000);
    expect(until(true, { 'Retry-After': '10', 'X-RateLimit-Reset': String(T / 1000 + 45) })).toBe(T + 45_000);
    expect(until(true, { 'Retry-After': '120', 'X-RateLimit-Reset': String(T / 1000 + 45) })).toBe(T + 120_000);
  });

  it('X-RateLimit-Reset de un proveedor sin formato documentado no se interpreta: 60 s', () => {
    expect(until(false, { 'X-RateLimit-Reset': String(T / 1000 + 45) })).toBe(T + DEFAULT_QUOTA_BLOCK_MS);
  });

  it('indicación ausente, mal formada o ya pasada: 60 s; sin heurísticas por magnitud', () => {
    expect(until(true, {})).toBe(T + DEFAULT_QUOTA_BLOCK_MS);
    expect(new QuotaRegistry().registrar429('k', true, undefined, T)).toBe(T + DEFAULT_QUOTA_BLOCK_MS);
    for (const h of [{ 'Retry-After': 'pronto' }, { 'Retry-After': '1.5' }, { 'Retry-After': '-5' }, { 'Retry-After': '0' }, { 'Retry-After': new Date(T - 1000).toUTCString() },
      { 'X-RateLimit-Reset': String(T / 1000 - 5) }, { 'X-RateLimit-Reset': '12s' }, { 'X-RateLimit-Reset': new Date(T + 5000).toISOString() }]) {
      expect(until(true, h), JSON.stringify(h)).toBe(T + DEFAULT_QUOTA_BLOCK_MS);
    }
    // Un valor en milisegundos no se «detecta»: se interpreta según la documentación (segundos) y se respeta.
    expect(until(true, { 'X-RateLimit-Reset': String(T + 45_000) })).toBe((T + 45_000) * 1000);
  });

  it('instante lejano respetado sin recorte; el bloqueo vence exactamente en ese instante', () => {
    const q = new QuotaRegistry();
    const sixHours = 6 * 3600_000;
    expect(q.registrar429('k', false, headers({ 'Retry-After': String(sixHours / 1000) }), T)).toBe(T + sixHours);
    expect(q.bloqueadoHasta('k', T + sixHours - 1)).toBe(T + sixHours);
    expect(q.bloqueadoHasta('k', T + sixHours)).toBeNull();
  });

  it('respuestas 429 concurrentes: conserva el instante más lejano y nunca lo acorta; tras vencer, un 429 nuevo registra otro bloqueo', () => {
    const q = new QuotaRegistry();
    q.registrar429('k', false, headers({ 'Retry-After': '300' }), T);
    expect(q.registrar429('k', false, headers({ 'Retry-After': '20' }), T + 1)).toBe(T + 300_000);
    expect(q.registrar429('k', false, headers({}), T + 2)).toBe(T + 300_000);
    expect(q.bloqueadoHasta('otra', T)).toBeNull();
    expect(q.bloqueadoHasta('k', T + 300_000)).toBeNull();
    expect(q.registrar429('k', false, headers({ 'Retry-After': '15' }), T + 400_000)).toBe(T + 415_000);
  });
});

describe('MDS-13/MDS-07 — límite de tasa y bloqueo de cuota en las lecturas', () => {
  const limited = (h: Record<string, string> = {}) => json({ message: 'too many requests' }, 429, h);
  const chain = (s = service(), creds?: { apiKey: string; secretKey: string }) => s.getOptionChain('AAPL', 22400, true, 'ALPACA', DS, creds, undefined, RANGE);
  const quote = (s = service(), creds?: { apiKey: string; secretKey: string }) => s.getSpotQuote('AAPL', true, 'ALPACA', DS, creds);

  it('primer 429 → RATE_LIMITED sin reintento; las lecturas siguientes → PROVIDER_QUOTA_EXHAUSTED con retryAt y cero solicitudes', async () => {
    const calls = stubFetch(() => limited({ 'Retry-After': '30' }));
    const first = await failure(chain());
    expect(first).toMatchObject({ reasonCode: 'RATE_LIMITED', provider: 'ALPACA', retryAt: new Date(NOW.getTime() + 30_000).toISOString() });
    expect(calls).toHaveLength(1); // sin reintento
    for (const read of [() => chain(), () => quote()]) {
      expect(await failure(read())).toMatchObject({ reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: new Date(NOW.getTime() + 30_000).toISOString() });
    }
    expect(calls).toHaveLength(1); // ninguna solicitud emitida durante el bloqueo
  });

  it('429 a mitad de la paginación: el bucle se detiene ahí', async () => {
    const calls = stubFetch((_u, n) => (n === 1 ? json({ snapshots: pairs('2026-12-18', 1), next_page_token: 'T2' }) : limited()));
    expect((await failure(chain())).reasonCode).toBe('RATE_LIMITED');
    expect(calls).toHaveLength(2);
  });

  it('instante a varias horas: respetado sin recorte ni solicitud anticipada; al vencer, la siguiente sale con normalidad', async () => {
    const reset = NOW.getTime() / 1000 + 4 * 3600;
    const calls = stubFetch((_u, n) => (n === 1 ? limited({ 'X-RateLimit-Reset': String(reset) }) : json({ latestTrade: { p: 224.23, t: '2026-11-13T15:00:00Z' } })));
    expect((await failure(quote())).retryAt).toBe(new Date(reset * 1000).toISOString());
    clockMs = reset * 1000 - 1;
    expect((await failure(quote())).reasonCode).toBe('PROVIDER_QUOTA_EXHAUSTED');
    expect(calls).toHaveLength(1);
    clockMs = reset * 1000;
    expect((await quote()).spotPriceCents).toBe(22423);
    expect(calls).toHaveLength(2);
  });

  it('recuperación: si tras vencer vuelve a recibir 429, se registra un bloqueo nuevo', async () => {
    const calls = stubFetch(() => limited());
    await failure(quote());
    clockMs += DEFAULT_QUOTA_BLOCK_MS;
    expect(await failure(quote())).toMatchObject({ reasonCode: 'RATE_LIMITED', retryAt: new Date(clockMs + DEFAULT_QUOTA_BLOCK_MS).toISOString() });
    expect(calls).toHaveLength(2);
  });

  it('otra credencial del mismo proveedor sigue respondiendo; si recibe su propio 429 se bloquea con su propia entrada', async () => {
    const other = { apiKey: 'OTHER_KEY', secretKey: 'OTHER_SECRET' };
    const calls = stubFetch((_u, _n, init) => ((init?.headers as Record<string, string>)['APCA-API-KEY-ID'] === 'SYNTH_KEY' ? limited({ 'Retry-After': '30' }) : json({ snapshots: pairs('2026-12-18', 1) })));
    await failure(chain());
    expect((await chain(service(), other)).strikes).toHaveLength(1); // credencial distinta: se emite
    expect(calls).toHaveLength(2);
    // Cuota compartida por cuenta: la segunda credencial recibe su propio 429 y entonces se bloquea aparte.
    const shared = stubFetch(() => limited({ 'Retry-After': '90' }));
    expect(await failure(chain(service(), other))).toMatchObject({ reasonCode: 'RATE_LIMITED', retryAt: new Date(NOW.getTime() + 90_000).toISOString() });
    expect(await failure(chain(service(), other))).toMatchObject({ reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', retryAt: new Date(NOW.getTime() + 90_000).toISOString() });
    expect((await failure(chain())).retryAt).toBe(new Date(NOW.getTime() + 30_000).toISOString()); // la primera conserva su instante
    expect(shared).toHaveLength(1);
  });

  it('otro proveedor no se ve afectado por el bloqueo', async () => {
    const calls = stubFetch((url) => (url.includes(DATA_HOST) ? limited() : json({ chart: { result: [{ meta: { regularMarketPrice: 224.23, regularMarketTime: Date.parse('2026-11-13T15:00:00Z') / 1000 } }] } })));
    await failure(quote());
    expect((await service().getSpotQuote('AAPL', true, 'YAHOO_FINANCE', DS)).spotPriceCents).toBe(22423);
    expect(calls.filter((c) => c.url.includes('yahoo'))).toHaveLength(1);
  });

  it('401, 403, 5xx y fallo de red no registran bloqueo', async () => {
    for (const respond of [() => json({}, 401), () => json({}, 403), () => json({}, 500), () => json({}, 503), () => { throw new TypeError('fetch failed'); }]) {
      const calls = stubFetch(respond as Handler);
      await failure(quote());
      await failure(quote());
      expect(calls).toHaveLength(2); // la segunda lectura sí se emitió
    }
  });

  it('ni la credencial ni su huella aparecen en el error ni en la respuesta', async () => {
    stubFetch(() => limited());
    const fingerprint = quotaKey(DATA_HOST, 'SYNTH_KEY').split('|')[1]!;
    const errors = [await failure(chain()), await failure(chain())];
    const app = express();
    const svc = service();
    vi.spyOn(svc, 'getMarketCapabilities').mockResolvedValue([{ capability: 'QUOTE', categoryName: '', activeProviderCode: 'ALPACA', activeProviderName: '', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] }]);
    app.use('/market', createMarketRouter(new CspMarketController(svc, 'test')));
    const res = await request(app).get('/market/quotes/AAPL?live=true');
    expect(res.body.error).toMatchObject({ reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: new Date(NOW.getTime() + DEFAULT_QUOTA_BLOCK_MS).toISOString() });
    const text = JSON.stringify([errors.map((e) => ({ ...e, message: e.message })), res.body]);
    for (const secret of ['SYNTH_KEY', 'SYNTH_SECRET', fingerprint]) expect(text).not.toContain(secret);
  });

  it('feeds de cores: el 429 es RATE_LIMITED (antes PROVIDER_UNREACHABLE) y bloquea las lecturas siguientes sin emitirlas', async () => {
    let n = 0;
    const fetcher = (async () => { n += 1; return limited({ 'Retry-After': '30' }); }) as never;
    const providers: FeedProviderPort = { resolve: async () => ({ ok: true, providerCode: 'FINNHUB', credentials: { apiKey: 'SYNTH_FIN' } }) };
    const feeds = new CoreFeedService({ providers, fetcher, now: clock });
    expect(await feeds.fundamental('AAPL', DS)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'RATE_LIMITED' });
    expect(await feeds.fundamental('MSFT', DS)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', retryAt: new Date(NOW.getTime() + 30_000).toISOString() });
    expect(n).toBe(1);
  });

  it('velas: tras un 429 la siguiente lectura no se emite y responde PROVIDER_QUOTA_EXHAUSTED con retryAt, sin reintentos', async () => {
    let n = 0;
    const fetcher = (async () => { n += 1; return limited({ 'Retry-After': '120' }); }) as never;
    const candles = new AlpacaCandleService(new AlpacaOHLCVAdapter({ apiKey: 'SYNTH_KEY', apiSecret: 'SYNTH_SECRET', fetcher }), { sleep: async () => {} });
    const app = express();
    app.use('/md', createMarketDataRouter(new MarketDataController(candles)));
    const first = await request(app).get('/md/candles?symbol=AAPL');
    expect(first.status).toBe(429);
    expect(first.body.reasonCode).toBe('RATE_LIMITED');
    const second = await request(app).get('/md/candles?symbol=AAPL');
    expect(second.body).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA' });
    expect(Date.parse(second.body.retryAt)).toBeGreaterThan(Date.now() + 60_000);
    expect(n).toBe(1);
  });

  it('un mismo registro une cadena, feeds y velas: un 429 en cualquiera bloquea a las demás para ese host y credencial', async () => {
    const quota = new QuotaRegistry();
    let n = 0;
    const adapter = new AlpacaOHLCVAdapter({ apiKey: 'SYNTH_KEY', apiSecret: 'SYNTH_SECRET', quota, fetcher: (async () => { n += 1; return limited({ 'Retry-After': '120' }); }) as never });
    await expect(adapter.getCandles({ symbol: 'AAPL', timeframe: '1Day' })).rejects.toThrow(/429/);
    let feedCalls = 0;
    const providers: FeedProviderPort = { resolve: async () => ({ ok: true, providerCode: 'ALPACA', credentials: { apiKey: 'SYNTH_KEY', secretKey: 'SYNTH_SECRET' } }) };
    const feeds = new CoreFeedService({ providers, quota, now: () => new Date(), fetcher: (async () => { feedCalls += 1; return json({}); }) as never });
    const history = await feeds.optionVolumeHistory(occ('2026-12-18', 'P', 100), new Date().toISOString(), DS);
    expect(history).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED' });
    expect(feedCalls).toBe(0);
    await expect(adapter.getCandles({ symbol: 'MSFT', timeframe: '1Day' })).rejects.toBeInstanceOf(ProviderQuotaError);
    expect(n).toBe(1);
  });

  it('presupuesto por símbolo (DE-11): spot 1 y cadena ≤ 2 a Alpaca Market Data; 12 símbolos ≤ 12 y ≤ 24', async () => {
    const calls = stubFetch((url) => (url.includes('/v2/stocks/')
      ? json({ latestTrade: { p: 224.23, t: '2026-11-13T15:00:00Z' } })
      : url.includes('page_token') ? json({ snapshots: pairs('2026-12-25', 2) }) : json({ snapshots: pairs('2026-12-18', 2), next_page_token: 'T2' })));
    const s = service();
    const symbols = ['SPY', 'QQQ', 'IWM', 'DIA', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AMD'];
    for (const symbol of symbols) {
      await s.getSpotQuote(symbol, true, 'ALPACA', DS);
      await s.getOptionChain(symbol, 22400, true, 'ALPACA', DS, undefined, undefined, RANGE);
    }
    const perSymbol = (sym: string, path: string) => calls.filter((c) => c.url.includes(path) && c.url.includes(`/${sym}`)).length;
    for (const symbol of symbols) {
      expect(perSymbol(symbol, '/v2/stocks/')).toBe(1);
      expect(perSymbol(symbol, '/options/snapshots/')).toBeLessThanOrEqual(2);
    }
    expect(calls.every((c) => new URL(c.url).host === DATA_HOST)).toBe(true);
    expect(calls.filter((c) => c.url.includes('/v2/stocks/'))).toHaveLength(12);
    expect(calls.filter((c) => c.url.includes('/options/snapshots/')).length).toBeLessThanOrEqual(24);
  });
});
