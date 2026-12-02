import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createDefaultV2Router } from '../../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { PROCESS_QUOTA } from '../../projects/rest-api/options_api/src/services/f2a/providerQuota.js';

// MDS-04 / OHLCV-06 en el arranque predeterminado real (createDefaultV2Router) con los dos almacenes simulados.
// MongoDB y fetch son sintéticos: ninguna prueba abre una conexión externa.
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
        }),
      };
    }
    async close() {}
  },
}));

const ID = { ALPACA: '11111111-1111-4111-8111-000000000002', WEBULL: '11111111-1111-4111-8111-000000000001' };
const BAR = { t: '2026-11-06T20:00:00Z', o: 224.5, h: 227.1, l: 223.8, c: 226.9, v: 45120300, vw: 225.8, n: 352100 };
type Bars = 'ALPACA' | 'WEBULL' | null;

/** Catálogo de Supabase simulado: `bars` es el proveedor activo de BARS; `catalogStatus` simula un catálogo ilegible. */
function stubSupabase(bars: Bars, catalogStatus = 200) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/rest/v1/')) {
      const body = u.includes('f2a_market_data_providers')
        ? [
            { id: ID.ALPACA, code: 'ALPACA', display_name: 'Alpaca', enabled: true, adapter_key: 'alpaca-adapter', capabilities: ['QUOTE', 'BARS'] },
            { id: ID.WEBULL, code: 'WEBULL', display_name: 'Webull', enabled: true, adapter_key: 'webull-adapter', capabilities: ['QUOTE', 'OPTION_CHAIN', 'BARS'] },
          ]
        : [{ capability: 'QUOTE', provider_id: ID.ALPACA }, ...(bars ? [{ capability: 'BARS', provider_id: ID[bars] }] : [])];
      return { ok: catalogStatus === 200, status: catalogStatus, json: async () => body };
    }
    return { ok: true, status: 200, json: async () => ({ bars: [BAR] }) };
  }));
  return calls;
}

function app(store: 'POSTGRES_SUPABASE' | 'MONGODB' | 'NONE') {
  const a = express();
  a.use('/api/v2', createDefaultV2Router(parseConfiguration({
    ALPACA_API_KEY_ID: 'k', ALPACA_API_SECRET_KEY: 's',
    ...(store === 'POSTGRES_SUPABASE' ? { SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_ROLE_KEY' } : {}),
    ...(store === 'MONGODB' ? { MONGODB_URI: 'mongodb://synthetic.invalid/sixseven', MONGODB_DATABASE: 'sixseven' } : {}),
  })));
  return a;
}
const candles = (a: express.Express, mode?: 'MONGODB') => {
  const r = request(a).get('/api/v2/market-data/candles').query({ symbol: 'AAPL' });
  return mode ? r.set('X-Datastore-Mode', mode) : r;
};
const providerCalls = (calls: string[]) => calls.filter((u) => !u.includes('/rest/v1/'));

function mongoCatalog(bars: Bars) {
  mongo.collections = {
    marketDataProviders: [
      { code: 'ALPACA', displayName: 'Alpaca', enabled: true, capabilities: ['QUOTE', 'BARS'], connectionConfig: { apiKey: 'PRIVATE_GLOBAL' } },
      { code: 'WEBULL', displayName: 'Webull', enabled: true, capabilities: ['QUOTE', 'BARS'] },
    ],
    marketDataDefaults: [{ capability: 'QUOTE', activeProviderCode: 'ALPACA' }, ...(bars ? [{ capability: 'BARS', activeProviderCode: bars }] : [])],
  };
}

const reset = () => { (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined; };
beforeEach(() => { reset(); mongo.fail = false; mongo.collections = {}; PROCESS_QUOTA.limpiar(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); reset(); });

describe('BARS en el arranque predeterminado — PostgreSQL/Supabase simulado', () => {
  it('BARS = ALPACA: 200 con velas', async () => {
    const calls = stubSupabase('ALPACA');
    const res = await candles(app('POSTGRES_SUPABASE'));
    expect(res.status).toBe(200);
    expect(res.body.bars).toHaveLength(1);
    expect(providerCalls(calls)).toHaveLength(1);
  });

  it('capacidad sin proveedor activo: PROVIDER_NOT_CONFIGURED y ninguna solicitud al proveedor de velas', async () => {
    const calls = stubSupabase(null);
    const res = await candles(app('POSTGRES_SUPABASE'));
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_CONFIGURED', provider: null });
    expect(providerCalls(calls)).toHaveLength(0);
  });

  it('proveedor activo sin adaptador de velas: PROVIDER_NOT_SUPPORTED, sin sustitución por ALPACA', async () => {
    const calls = stubSupabase('WEBULL');
    const res = await candles(app('POSTGRES_SUPABASE'));
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_SUPPORTED', provider: 'WEBULL' });
    expect(providerCalls(calls)).toHaveLength(0);
  });

  it('catálogo inaccesible (error del almacén o almacén sin configurar): STORE_UNAVAILABLE', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = stubSupabase('ALPACA', 500);
    const down = await candles(app('POSTGRES_SUPABASE'));
    expect(down.status).toBe(503);
    expect(down.body).toMatchObject({ reasonCode: 'STORE_UNAVAILABLE', provider: null });
    expect(providerCalls(calls)).toHaveLength(0);

    reset();
    const none = await candles(app('NONE'));
    expect(none.body.reasonCode).toBe('STORE_UNAVAILABLE');
    expect(providerCalls(calls)).toHaveLength(0);
  });

  it('una solicitud inválida sigue respondiendo 400 sin leer el catálogo', async () => {
    const calls = stubSupabase('ALPACA');
    const res = await request(app('POSTGRES_SUPABASE')).get('/api/v2/market-data/candles');
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('BARS en el arranque predeterminado — MongoDB simulado', () => {
  it('BARS = ALPACA: 200 con velas; el catálogo de PostgreSQL no se consulta', async () => {
    mongoCatalog('ALPACA');
    const calls = stubSupabase(null);
    const res = await candles(app('MONGODB'), 'MONGODB');
    expect(res.status).toBe(200);
    expect(res.body.bars).toHaveLength(1);
    expect(calls.some((u) => u.includes('/rest/v1/'))).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE_GLOBAL');
  });

  it('sin proveedor activo, sin adaptador y con el almacén inaccesible: no disponible con su motivo', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls = stubSupabase('ALPACA');

    mongoCatalog(null);
    expect((await candles(app('MONGODB'), 'MONGODB')).body).toMatchObject({ reasonCode: 'PROVIDER_NOT_CONFIGURED', provider: null });

    reset();
    mongoCatalog('WEBULL');
    expect((await candles(app('MONGODB'), 'MONGODB')).body).toMatchObject({ reasonCode: 'PROVIDER_NOT_SUPPORTED', provider: 'WEBULL' });

    reset();
    mongo.fail = true;
    const down = await candles(app('MONGODB'), 'MONGODB');
    expect(down.status).toBe(503);
    expect(down.body.reasonCode).toBe('STORE_UNAVAILABLE');

    expect(calls).toHaveLength(0);
  });

  it('cada almacén decide por separado: BARS configurado solo en MongoDB no habilita las velas de PostgreSQL', async () => {
    mongoCatalog('ALPACA');
    stubSupabase(null);
    const a = express();
    a.use('/api/v2', createDefaultV2Router(parseConfiguration({
      ALPACA_API_KEY_ID: 'k', ALPACA_API_SECRET_KEY: 's',
      SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_ROLE_KEY',
      MONGODB_URI: 'mongodb://synthetic.invalid/sixseven', MONGODB_DATABASE: 'sixseven',
    })));
    expect((await candles(a, 'MONGODB')).status).toBe(200);
    expect((await candles(a)).body.reasonCode).toBe('PROVIDER_NOT_CONFIGURED');
  });
});
