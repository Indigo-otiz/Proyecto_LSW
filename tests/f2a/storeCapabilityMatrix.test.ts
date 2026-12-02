import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createDefaultV2Router } from '../../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { PROCESS_QUOTA } from '../../projects/rest-api/options_api/src/services/f2a/providerQuota.js';

// Matriz por almacén y capacidad (QUOTE, OPTION_CHAIN, BARS) a través del arranque predeterminado real.
// DOBLES: catálogo de PostgreSQL/Supabase por `fetch` sintético y cliente de MongoDB sintético; credenciales sintéticas.
// Ninguna lectura ni escritura remota ni consulta a un proveedor financiero.

type Store = 'POSTGRES_SUPABASE' | 'MONGODB';
type Prefs = { QUOTE: string; OPTION_CHAIN: string; BARS: string };

const mongo = vi.hoisted(() => ({ collections: {} as Record<string, Array<Record<string, any>>>, fail: false }));
vi.mock('mongodb', () => ({
  MongoClient: class {
    async connect() { if (mongo.fail) throw new Error('synthetic mongo down'); }
    db() {
      return {
        collection: (name: string) => ({
          find: () => {
            const rows = async () => [...(mongo.collections[name] || [])];
            return { sort: () => ({ toArray: rows }), toArray: rows };
          },
          findOne: async (filter?: { code?: string }) => {
            if (mongo.fail) throw new Error('synthetic mongo down');
            const rows = mongo.collections[name] || [];
            if (filter?.code) return rows.find((r) => r.code === filter.code) ?? null;
            return rows[0] ?? null;
          },
        }),
      };
    }
    async close() {}
  },
}));

const ID: Record<string, string> = { ALPACA: '11111111-1111-4111-8111-000000000002', WEBULL: '11111111-1111-4111-8111-000000000001', TRADINGVIEW: '11111111-1111-4111-8111-000000000006', TRADIER: '11111111-1111-4111-8111-000000000005' };
/** Catálogo de los dobles: quién declara qué capacidad. TRADINGVIEW y TRADIER existen en el catálogo pero no tienen adaptador. */
const DECLARES: Record<string, string[]> = {
  ALPACA: ['QUOTE', 'OPTION_CHAIN', 'BARS'],
  WEBULL: ['QUOTE', 'OPTION_CHAIN', 'BARS'],
  TRADINGVIEW: ['QUOTE'],
  TRADIER: ['OPTION_CHAIN'],
};
const KEYS = { ALPACA_API_KEY_ID: 'SYNTH_KEY', ALPACA_API_SECRET_KEY: 'SYNTH_SECRET', WEBULL_APP_KEY: 'SYNTH_WEBULL_KEY', WEBULL_APP_SECRET: 'SYNTH_WEBULL_SECRET' };
const RANGE = 'expirationFrom=2026-12-12&expirationTo=2026-12-29';
const recent = () => new Date(Date.now() - 60_000).toISOString();

const alpacaChain = { snapshots: {
  AAPL261218C00100000: { latestQuote: { bp: 2, ap: 2.2, t: recent() }, impliedVolatility: 0.3, greeks: { delta: 0.3 } },
  AAPL261218P00100000: { latestQuote: { bp: 2, ap: 2.2, t: recent() }, impliedVolatility: 0.3, greeks: { delta: -0.3 } },
} };
const webullContract = (direction: 'CALL' | 'PUT') => ({ symbol: `AAPL261218${direction[0]}00100000`, strikePrice: '100', direction, expireDate: '2026-12-18', bid: '1.4', ask: '1.5', impliedVolatility: '0.3', delta: direction === 'CALL' ? '0.3' : '-0.3' });
const BAR = { t: '2026-11-06T20:00:00Z', o: 224.5, h: 227.1, l: 223.8, c: 226.9, v: 45120300, vw: 225.8, n: 352100 };

/** Estado del almacén simulado. `unreadable` simula un catálogo inaccesible. */
function arrange(store: Store, prefs: Prefs | 'UNREADABLE') {
  const hosts: string[] = [];
  const catalogue = Object.keys(DECLARES);
  if (store === 'MONGODB') {
    if (prefs === 'UNREADABLE') mongo.fail = true;
    else {
      mongo.collections = {
        marketDataProviders: catalogue.map((code) => ({
          code, displayName: code, enabled: true, capabilities: DECLARES[code],
          connectionConfig: code === 'ALPACA'
            ? { apiKey: KEYS.ALPACA_API_KEY_ID, secretKey: KEYS.ALPACA_API_SECRET_KEY }
            : code === 'WEBULL'
            ? { apiKey: KEYS.WEBULL_APP_KEY, secretKey: KEYS.WEBULL_APP_SECRET }
            : {},
        })),
        marketDataDefaults: Object.entries(prefs).filter(([, p]) => p).map(([capability, activeProviderCode]) => ({ capability, activeProviderCode })),
      };
    }
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname.startsWith('/rest/v1/')) {
      hosts.push('catalogo-supabase');
      if (store !== 'POSTGRES_SUPABASE' || prefs === 'UNREADABLE') return { ok: false, status: 500, json: async () => [] };
      if (u.pathname.endsWith('f2a_market_data_providers')) {
        let list = catalogue.map((code) => ({
          id: ID[code],
          code,
          display_name: code,
          enabled: true,
          adapter_key: `${code}-adapter`,
          capabilities: DECLARES[code],
          connection_config: code === 'ALPACA'
            ? { apiKey: KEYS.ALPACA_API_KEY_ID, secretKey: KEYS.ALPACA_API_SECRET_KEY }
            : code === 'WEBULL'
            ? { apiKey: KEYS.WEBULL_APP_KEY, secretKey: KEYS.WEBULL_APP_SECRET }
            : {},
        }));
        const codeFilter = u.searchParams.get('code');
        if (codeFilter && codeFilter.startsWith('eq.')) {
          const target = codeFilter.replace('eq.', '');
          list = list.filter((p) => p.code === target);
        }
        return { ok: true, status: 200, json: async () => list };
      }
      const body = Object.entries(prefs).filter(([, p]) => p).map(([capability, p]) => ({ capability, provider_id: ID[p] }));
      return { ok: true, status: 200, json: async () => body };
    }
    hosts.push(u.host);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
    if (u.host === 'data.alpaca.markets') {
      if (u.pathname.startsWith('/v1beta1/options/snapshots/')) return ok(alpacaChain);
      if (u.pathname.endsWith('/snapshot')) return ok({ latestTrade: { p: 224.23, t: recent() } });
      if (u.pathname.endsWith('/bars')) return ok({ bars: [BAR] });
    }
    if (u.host === 'api.sandbox.webull.com') return ok([webullContract('CALL'), webullContract('PUT')]);
    throw new Error(`solicitud inesperada a ${u.host}${u.pathname}`);
  }));
  const app = express();
  app.use('/api/v2', createDefaultV2Router(parseConfiguration({
    ...KEYS,
    ...(store === 'POSTGRES_SUPABASE' ? { SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_ROLE_KEY' } : { MONGODB_URI: 'mongodb://synthetic.invalid/x', MONGODB_DATABASE: 'sixseven' }),
  })));
  const call = (path: string) => {
    const r = request(app).get(`/api/v2${path}`);
    return store === 'MONGODB' ? r.set('X-Datastore-Mode', 'MONGODB') : r;
  };
  return {
    hosts,
    quote: () => call('/market/quotes/AAPL?live=true'),
    chain: () => call(`/market/chain/AAPL?live=true&${RANGE}`),
    candles: () => call('/market-data/candles?symbol=AAPL'),
  };
}
const reason = (res: request.Response): string | undefined => res.body?.reasonCode ?? res.body?.error?.reasonCode;
const providerOf = (res: request.Response): string | undefined => res.body?.provider ?? res.body?.data?.provider;

const reset = () => { (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined; };
beforeEach(() => { reset(); mongo.fail = false; mongo.collections = {}; PROCESS_QUOTA.limpiar(); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); reset(); });

const ALL_ALPACA: Prefs = { QUOTE: 'ALPACA', OPTION_CHAIN: 'ALPACA', BARS: 'ALPACA' };

describe.each<Store>(['POSTGRES_SUPABASE', 'MONGODB'])('matriz de capacidades — almacén %s', (store) => {
  it('QUOTE, OPTION_CHAIN y BARS = ALPACA: los tres responden con ALPACA y solo se consulta Alpaca Market Data', async () => {
    const t = arrange(store, ALL_ALPACA);
    const [q, c, b] = [await t.quote(), await t.chain(), await t.candles()];
    expect([q.status, c.status, b.status]).toEqual([200, 200, 200]);
    expect(providerOf(q)).toBe('ALPACA');
    expect(providerOf(c)).toBe('ALPACA');
    expect(c.body.coverage.status).toBe('COMPLETE');
    expect(b.body.bars).toHaveLength(1);
    // MDS-04: la respuesta de velas identifica el proveedor que la produjo (el contrato de la respuesta es estricto: va en cabecera).
    expect(b.headers['x-market-provider']).toBe('ALPACA');
    expect(t.hosts.filter((h) => h !== 'catalogo-supabase').every((h) => h === 'data.alpaca.markets')).toBe(true);
  });

  it('OPTION_CHAIN = WEBULL con QUOTE y BARS = ALPACA: cada capacidad usa su proveedor y la cadena identifica WEBULL', async () => {
    const t = arrange(store, { ...ALL_ALPACA, OPTION_CHAIN: 'WEBULL' });
    const [q, c, b] = [await t.quote(), await t.chain(), await t.candles()];
    expect([q.status, c.status, b.status]).toEqual([200, 200, 200]);
    expect(providerOf(q)).toBe('ALPACA');
    expect(providerOf(c)).toBe('WEBULL');
    expect(b.headers['x-market-provider']).toBe('ALPACA');
    expect(c.body.coverage.status).toBe('UNKNOWN');
    expect(t.hosts).toContain('api.sandbox.webull.com');
    expect(t.hosts.some((h) => /yahoo/i.test(h))).toBe(false);
  });

  it.each<[string, keyof Prefs]>([['QUOTE', 'QUOTE'], ['OPTION_CHAIN', 'OPTION_CHAIN'], ['BARS', 'BARS']])(
    'capacidad %s sin preferencia: PROVIDER_NOT_CONFIGURED sin solicitud al proveedor; las otras capacidades no se ven afectadas ni la sustituyen',
    async (_label, missing) => {
      const t = arrange(store, { ...ALL_ALPACA, [missing]: '' });
      const results = { QUOTE: await t.quote(), OPTION_CHAIN: await t.chain(), BARS: await t.candles() };
      expect(results[missing].status).toBe(503);
      expect(reason(results[missing])).toBe('PROVIDER_NOT_CONFIGURED');
      for (const other of (Object.keys(results) as Array<keyof Prefs>).filter((k) => k !== missing)) expect(results[other].status, other).toBe(200);
      // Ninguna solicitud de la capacidad ausente: Alpaca solo recibió las otras dos.
      const providerCalls = t.hosts.filter((h) => h !== 'catalogo-supabase');
      expect(providerCalls).toHaveLength(2);
    },
  );

  it('almacén ilegible: las tres capacidades responden STORE_UNAVAILABLE y no se consulta ningún proveedor', async () => {
    const t = arrange(store, 'UNREADABLE');
    for (const res of [await t.quote(), await t.chain(), await t.candles()]) {
      expect(res.status).toBe(503);
      expect(reason(res)).toBe('STORE_UNAVAILABLE');
    }
    expect(t.hosts.filter((h) => h !== 'catalogo-supabase')).toHaveLength(0);
  });

  it('proveedor activo sin adaptador (QUOTE = TRADINGVIEW, OPTION_CHAIN = TRADIER, BARS = WEBULL): PROVIDER_NOT_SUPPORTED, sin sustituir por ALPACA ni por Yahoo', async () => {
    const t = arrange(store, { QUOTE: 'TRADINGVIEW', OPTION_CHAIN: 'TRADIER', BARS: 'WEBULL' });
    const [q, c, b] = [await t.quote(), await t.chain(), await t.candles()];
    for (const res of [q, c, b]) expect(reason(res)).toBe('PROVIDER_NOT_SUPPORTED');
    expect(t.hosts.filter((h) => h !== 'catalogo-supabase')).toHaveLength(0);
  });

  it('proveedor activo que el catálogo no declara para la capacidad: no disponible, sin consultarlo', async () => {
    // WEBULL declara BARS en los dobles, pero TRADINGVIEW no declara OPTION_CHAIN.
    const t = arrange(store, { ...ALL_ALPACA, OPTION_CHAIN: 'TRADINGVIEW' });
    const c = await t.chain();
    expect(c.status).toBe(503);
    expect(reason(c)).toBe('PROVIDER_NOT_SUPPORTED');
    expect(t.hosts.filter((h) => h !== 'catalogo-supabase')).toHaveLength(0);
  });

  it('el almacén seleccionado decide: la preferencia de otro almacén no se usa', async () => {
    const other: Store = store === 'MONGODB' ? 'POSTGRES_SUPABASE' : 'MONGODB';
    // El almacén simulado solo tiene datos en `store`; el cliente pide `other`, que no está configurado en este arranque.
    const t = arrange(store, ALL_ALPACA);
    const a = express();
    a.use('/api/v2', createDefaultV2Router(parseConfiguration({ ...KEYS, ...(store === 'POSTGRES_SUPABASE' ? { SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_ROLE_KEY' } : { MONGODB_URI: 'mongodb://synthetic.invalid/x', MONGODB_DATABASE: 'sixseven' }) })));
    const res = await request(a).get('/api/v2/market-data/candles?symbol=AAPL').set('X-Datastore-Mode', other === 'MONGODB' ? 'MONGODB' : 'POSTGRES_SUPABASE');
    expect(res.status).toBe(503);
    expect(reason(res)).toBe('STORE_UNAVAILABLE');
    expect(t.hosts.filter((h) => h !== 'catalogo-supabase' && h !== 'api.sandbox.webull.com')).toEqual([]);
  });
});
