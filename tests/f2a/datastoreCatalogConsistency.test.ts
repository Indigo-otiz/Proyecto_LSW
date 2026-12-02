import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { createCatalogFeedResolver } from '../../projects/rest-api/options_api/src/services/f2a/feedProviderResolver.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';

// MongoDB y fetch completamente sintéticos: ninguna prueba abre una conexión externa.
const fake = vi.hoisted(() => ({
  // Semántica Mongo: un filtro `null` también coincide con el campo ausente; un valor no nulo exige igualdad.
  matches: (r: Record<string, any>, query: Record<string, any>) => Object.entries(query).every(([k, v]) => (v === null ? r[k] == null : r[k] === v)),
  collections: {} as Record<string, Array<Record<string, any>>>,
  reads: [] as string[],
  updates: [] as Array<{ collection: string; filter: any; patch: any }>,
}));
vi.mock('mongodb', () => ({
  MongoClient: class {
    constructor(_uri: string, _options: unknown) {}
    async connect() {}
    db(_name: string) {
      return {
        collection(name: string) {
          fake.reads.push(name);
          const rows = fake.collections[name] || [];
          return {
            find(query: Record<string, any> = {}) {
              const hit = () => rows.filter(r => fake.matches(r, query));
              return {
                sort(_order: unknown) { return { toArray: async () => hit() }; },
                async toArray() { return hit(); },
              };
            },
            async findOne(query: any) {
              return rows.find(r => fake.matches(r, query)) || null;
            },
            async updateOne(filter: any, patch: any, opts?: { upsert?: boolean }) {
              fake.updates.push({ collection: name, filter, patch });
              const matched = rows.some(r => r.capability === filter.capability);
              return { matchedCount: matched ? 1 : 0, upsertedCount: !matched && opts?.upsert ? 1 : 0 };
            },
          };
        },
      };
    }
    async close() {}
  },
}));

function manager(mode: 'MONGODB' | 'POSTGRES_SUPABASE') {
  const settings = mode === 'MONGODB'
    ? new RuntimeSettings({
        MONGODB_URI: 'mongodb://synthetic.invalid/sixseven',
        MONGODB_DATABASE: 'sixseven',
        ALPACA_API_KEY_ID: 'SYNTHETIC_GLOBAL_ALPACA',
        ALPACA_API_SECRET_KEY: 'SYNTHETIC_GLOBAL_SECRET',
      })
    : new RuntimeSettings({
        SUPABASE_URL: 'https://abcdefghij.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_ROLE_KEY',
      });
  DualDatabaseManager.configure(settings);
  return DualDatabaseManager.getInstance();
}

beforeEach(() => {
  fake.collections = {
    marketDataProviders: [
      { _id: 'mongo-a', code: 'ALPACA', displayName: 'Alpaca global', enabled: true, adapterKey: 'alpaca-adapter',
        capabilities: ['QUOTE', 'OPTION_CHAIN'], connectionConfig: { apiKey: 'PRIVATE_GLOBAL' } },
      { _id: 'mongo-w', code: 'WEBULL', displayName: 'Webull general', enabled: true,
        capabilities: ['GREEKS', 'QUOTE'] },
    ],
    marketDataDefaults: [{ capability: 'QUOTE', activeProviderCode: 'ALPACA' }],
    catalogs: [{ _id: 'cat1', key: 'f2a_strategies', label: 'Estrategias',
      active: true, values: [{ code: 'COVERED_CALL', parentId: null }] }],
    users: [{ brokerAccounts: [{ broker: 'WEBULL_PAPER', credentials: { apiKey: 'PRIVATE_USER' } }] }],
  };
  fake.reads.length = 0;
  fake.updates.length = 0;
  (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
});

describe('DCC: proveedores generales y catálogos por almacén', () => {
  it.each(['MONGODB', 'POSTGRES_SUPABASE'] as const)('catálogos ausentes y almacén ilegible se distinguen en %s, sin fallback', async (store) => {
    fake.collections.catalogs = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    const db = manager(store);
    expect(await db.getCatalogByKey('missing', store)).toBeNull();
    expect(await db.getAllCatalogs(store)).toEqual([]);
    if (store === 'MONGODB') vi.spyOn(db as any, 'getMongoDb').mockRejectedValue(new Error('PRIVATE_TEST_ERROR'));
    else vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('PRIVATE_TEST_ERROR'); }));
    await expect(db.getCatalogByKey('missing', store)).rejects.toThrow('Operación de persistencia no disponible.');
    await expect(db.getAllCatalogs(store)).rejects.toThrow('Operación de persistencia no disponible.');
    if (store === 'POSTGRES_SUPABASE') expect(fake.reads).toEqual([]);
  });

  it('usa la columna sequence del esquema de referencia para listar valores Supabase', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/catalog_values')) {
        if (url.searchParams.get('order') !== 'sequence.asc') return new Response('{"code":"42703"}', { status: 400 });
        return new Response(JSON.stringify([{ id: 'v1', catalog_id: 'cat-pg', code: 'CSP', sequence: 1, parent_id: null }]), { status: 200 });
      }
      return new Response(JSON.stringify([{ id: 'cat-pg', key: 'f2a_strategies', active: true }]), { status: 200 });
    }));
    const db = manager('POSTGRES_SUPABASE');
    expect((await db.getCatalogByKey('f2a_strategies', 'POSTGRES_SUPABASE')).values[0]).toMatchObject({ code: 'CSP', sequence: 1, parentId: null });
    expect((await db.getAllCatalogs('POSTGRES_SUPABASE'))[0].values[0].code).toBe('CSP');
    expect(fake.reads).toEqual([]);
  });

  it('lee los proveedores generales MongoDB sin exponer connectionConfig ni cuentas individuales', async () => {
    const data = await manager('MONGODB').getMarketDataProviders('MONGODB');
    expect(data.map(p => p.code)).toEqual(['ALPACA', 'WEBULL']);
    expect(JSON.stringify(data)).not.toContain('PRIVATE_GLOBAL');
    expect(JSON.stringify(data)).not.toContain('PRIVATE_USER');
    expect(fake.reads).not.toContain('users');
  });

  it.each(['deshabilitado', 'incompatible', 'ausente'])('el resolver real rechaza un default Mongo %s sin buscar credenciales', async (state) => {
    fake.collections.marketDataDefaults = [{ capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB' }];
    fake.collections.marketDataProviders = state === 'ausente' ? [] : [{
      code: 'FINNHUB', enabled: state !== 'deshabilitado', capabilities: state === 'incompatible' ? ['NEWS'] : ['FUNDAMENTALS'],
    }];
    const db = manager('MONGODB');
    const credentials = vi.spyOn(db, 'getGeneralMarketCredentials');
    const resolver = createCatalogFeedResolver(db, new RuntimeSettings({ FINNHUB_API_KEY: 'SYNTHETIC_SERVER_TOKEN' }));
    expect(await resolver.resolve('FUNDAMENTALS', 'MONGODB')).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(credentials).not.toHaveBeenCalled();
    expect(fake.reads).not.toContain('users');
  });

  it('no inventa proveedores ante una colección MongoDB vacía', async () => {
    fake.collections.marketDataProviders = [];
    expect(await manager('MONGODB').getMarketDataProviders('MONGODB')).toEqual([]);
  });

  it('conserva todas las capacidades conocidas; sin preferencia muestra «No configurado» y los compatibles reales (F-1)', async () => {
    const capabilities = await manager('MONGODB').getMarketCapabilities('MONGODB');
    expect(capabilities.map(c => c.capability)).toEqual(expect.arrayContaining(
      ['OPTION_CHAIN', 'QUOTE', 'GREEKS', 'BARS', 'CORPORATE_ACTIONS', 'CONTRACT', 'FUNDAMENTALS', 'NEWS', 'OPTION_VOLUME_HISTORY']));
    const quote = capabilities.find(c => c.capability === 'QUOTE');
    expect(quote?.activeProviderCode).toBe('ALPACA');
    expect(quote?.supportedProviders.map(p => p.code)).toEqual(['ALPACA', 'WEBULL']);
    const greeks = capabilities.find(c => c.capability === 'GREEKS');
    expect(greeks).toMatchObject({ activeProviderCode: '', activeProviderName: 'No configurado' });
    expect(greeks?.supportedProviders.map(p => p.code)).toEqual(['WEBULL']);
    // Sin proveedor compatible real: lista vacía, nunca un proveedor inventado (F-2).
    expect(capabilities.find(c => c.capability === 'CORPORATE_ACTIONS')?.supportedProviders).toEqual([]);
    expect(capabilities.find(c => c.capability === 'BARS')?.activeProviderCode).toBe('');
  });

  it('solo cambia preferencias registradas con proveedores compatibles', async () => {
    const db = manager('MONGODB');
    expect((await db.setActiveMarketProvider('QUOTE', 'WEBULL', 'MONGODB')).success).toBe(true);
    expect(fake.updates).toHaveLength(1);
    expect(fake.updates[0]?.patch.$set.activeProviderCode).toBe('WEBULL');
    expect((await db.setActiveMarketProvider('GREEKS', 'ALPACA', 'MONGODB')).success).toBe(false);
    expect(fake.updates).toHaveLength(1);
  });

  it('registra la preferencia de una capacidad conocida que aún no tiene fila (upsert) y rechaza desconocidas', async () => {
    const db = manager('MONGODB');
    expect((await db.setActiveMarketProvider('GREEKS', 'WEBULL', 'MONGODB')).success).toBe(true);
    expect(fake.updates.at(-1)?.filter).toEqual({ capability: 'GREEKS' });
    expect((await db.setActiveMarketProvider('INVENTADA', 'WEBULL', 'MONGODB')).success).toBe(false);
    expect((await db.setActiveMarketProvider('QUOTE', 'NO_EXISTE', 'MONGODB')).success).toBe(false);
  });

  it('usa solo credenciales generales o del servidor, nunca las de otro usuario', async () => {
    const db = manager('MONGODB');
    const webull = await db.getGeneralMarketCredentials('WEBULL', 'MONGODB');
    expect(webull.apiKey).not.toBe('PRIVATE_USER');
    expect(fake.reads).not.toContain('users');
    const alpaca = await db.getGeneralMarketCredentials('ALPACA', 'MONGODB');
    expect(alpaca.apiKey).toBe('PRIVATE_GLOBAL');
  });

  it('MongoDB obtiene el catálogo horizontal y sus valores', async () => {
    const data = await manager('MONGODB').getCatalogByKey('f2a_strategies', 'MONGODB');
    expect(data.id).toBe('cat1');
    expect(data.values[0].code).toBe('COVERED_CALL');
    expect(fake.reads).toContain('catalogs');
  });

  it('MongoDB respeta el borrado lógico: catálogo y valores con deletedAt no nulo no se devuelven (ni en lista)', async () => {
    fake.collections.catalogs = [
      { _id: 'cat1', key: 'f2a_strategies', active: true, sequence: 1, deletedAt: null,
        values: [{ code: 'A', sequence: 2 }, { code: 'B', sequence: 1, deletedAt: null }, { code: 'GONE', sequence: 3, deletedAt: '2026-01-01T00:00:00Z' }] },
      { _id: 'cat2', key: 'borrado', active: true, sequence: 2, deletedAt: '2026-01-01T00:00:00Z', values: [] },
      { _id: 'cat3', key: 'sin_campo', active: true, sequence: 3, values: [] },
    ];
    const db = manager('MONGODB');
    const one = await db.getCatalogByKey('f2a_strategies', 'MONGODB');
    expect(one.values.map((v: any) => v.code)).toEqual(['B', 'A']);
    expect(one).not.toHaveProperty('deletedAt');
    expect(await db.getCatalogByKey('borrado', 'MONGODB')).toBeNull();
    expect((await db.getCatalogByKey('sin_campo', 'MONGODB')).id).toBe('cat3');
    expect((await db.getAllCatalogs('MONGODB')).map((c: any) => c.key)).toEqual(['f2a_strategies', 'sin_campo']);
  });

  it('Supabase lee exclusivamente tablas activas y ensambla values[] en camelCase', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      calls.push(String(input));
      const url = String(input);
      if (url.includes('/rest/v1/f2a_market_data_providers')) {
        return new Response(JSON.stringify([{
          id: 'pg-a', code: 'ALPACA', display_name: 'Alpaca PG', enabled: true,
          adapter_key: 'alpaca-adapter', capabilities: ['QUOTE'],
        }]), { status: 200 });
      }
      if (url.includes('/rest/v1/catalog_values')) {
        return new Response(JSON.stringify([{
          id: 'v1', catalog_id: 'cat-pg', parent_id: null, code: 'CASH_SECURED_PUT',
          value: 'Cash-Secured Put', sequence: 1, active: true,
        }]), { status: 200 });
      }
      if (url.includes('/rest/v1/catalogs')) {
        return new Response(JSON.stringify([{
          id: 'cat-pg', key: 'f2a_strategies', label: 'Estrategias F2A',
          collection: 'trading', active: true, sequence: 1,
        }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    }));
    const db = manager('POSTGRES_SUPABASE');
    const providers = await db.getMarketDataProviders('POSTGRES_SUPABASE');
    expect(providers[0]?.displayName).toBe('Alpaca PG');
    const cat = await db.getCatalogByKey('f2a_strategies', 'POSTGRES_SUPABASE');
    expect(cat.values[0].parentId).toBeNull();
    expect(cat.values[0].code).toBe('CASH_SECURED_PUT');
    expect(fake.reads).toEqual([]);
    expect(calls.every(url => url.startsWith('https://abcdefghij.supabase.co/'))).toBe(true);
  });
  it('Supabase construye las capacidades exclusivamente con su tabla de defaults', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (String(input).includes('f2a_market_data_providers')) {
        return new Response(JSON.stringify([
          { id: 'pg-1', code: 'ALPACA', display_name: 'Alpaca PG',
            enabled: true, adapter_key: 'alpaca-adapter', capabilities: ['QUOTE'] },
        ]), { status: 200 });
      }
      if (String(input).includes('f2a_market_data_defaults')) {
        return new Response(JSON.stringify([{ capability: 'QUOTE', provider_id: 'pg-1' }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    }));
    const list = await manager('POSTGRES_SUPABASE').getMarketCapabilities('POSTGRES_SUPABASE');
    const q = list.find(c => c.capability === 'QUOTE');
    expect(q?.activeProviderCode).toBe('ALPACA');
    expect(q?.supportedProviders).toEqual([{ code: 'ALPACA', displayName: 'Alpaca PG' }]);
    expect(list.find(c => c.capability === 'BARS')?.activeProviderName).toBe('No configurado');
    expect(fake.reads).toEqual([]);
  });

  it('no oculta un error de lectura Supabase usando proveedores inventados', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Service unavailable', { status: 503 })));
    await expect(manager('POSTGRES_SUPABASE').getMarketDataProviders('POSTGRES_SUPABASE'))
      .rejects.toThrow('Operación de persistencia no disponible.');
  });

  it('sin configuración Mongo no finge una lectura vacía exitosa', async () => {
    const db = manager('POSTGRES_SUPABASE');
    await expect(db.getMarketDataProviders('MONGODB'))
      .rejects.toThrow('Operación de persistencia no disponible.');
  });

  it('Supabase guarda solo su preferencia compatible y rechaza errores de escritura, sin usar Mongo', async () => {
    const writes: Array<{ url: string; body: unknown }> = [];
    let failWrite = false;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes.push({ url: String(input), body: JSON.parse(String(init.body)) });
        return new Response(null, { status: failWrite ? 503 : 204 });
      }
      return new Response(JSON.stringify([{ id: 'pg-a', code: 'ALPACA', enabled: true, capabilities: ['QUOTE'] }]), { status: 200 });
    }));
    const db = manager('POSTGRES_SUPABASE');
    expect((await db.setActiveMarketProvider('QUOTE', 'ALPACA', 'POSTGRES_SUPABASE')).success).toBe(true);
    expect(writes).toEqual([{ url: 'https://abcdefghij.supabase.co/rest/v1/f2a_market_data_defaults?on_conflict=capability', body: { capability: 'QUOTE', provider_id: 'pg-a' } }]);
    expect((await db.setActiveMarketProvider('NEWS', 'ALPACA', 'POSTGRES_SUPABASE')).success).toBe(false);
    expect(writes).toHaveLength(1);
    failWrite = true;
    expect((await db.setActiveMarketProvider('QUOTE', 'ALPACA', 'POSTGRES_SUPABASE')).success).toBe(false);
    expect(fake.reads).toEqual([]);
  });

  it.each(['MONGODB', 'POSTGRES_SUPABASE'] as const)('HTTP conserva el DTO público de providers y diferencia vacío/error en %s', async (store) => {
    let mode: 'data' | 'empty' | 'error' = 'data';
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (mode === 'error') throw new Error('SYNTHETIC_PRIVATE_ERROR');
      return new Response(JSON.stringify(mode === 'empty' ? [] : [{ id: 'pg-a', code: 'ALPACA', display_name: 'Alpaca PG', enabled: true, adapter_key: 'alpaca', capabilities: ['QUOTE'], connectionConfig: { apiKey: 'SYNTHETIC_PRIVATE_TOKEN' } }]), { status: 200 });
    }));
    const db = manager(store);
    const service = new CspMarketService({} as never, new RuntimeSettings({}), db);
    const app = express();
    app.use('/market', createMarketRouter(new CspMarketController(service, 'test')));
    const get = () => request(app).get('/market/providers').set('x-datastore-mode', store);
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('success');
    expect(ok.body.data[0]).toEqual({ id: store === 'MONGODB' ? 'mongo-a' : 'pg-a', code: 'ALPACA', displayName: store === 'MONGODB' ? 'Alpaca global' : 'Alpaca PG', enabled: true, adapterKey: store === 'MONGODB' ? 'alpaca-adapter' : 'alpaca', capabilities: store === 'MONGODB' ? ['QUOTE', 'OPTION_CHAIN'] : ['QUOTE'] });
    expect(JSON.stringify(ok.body)).not.toMatch(/PRIVATE|connectionConfig/);
    mode = 'empty';
    fake.collections.marketDataProviders = [];
    const empty = await get();
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ status: 'success', data: [] });
    mode = 'error';
    if (store === 'MONGODB') vi.spyOn(db as any, 'getMongoDb').mockRejectedValue(new Error('SYNTHETIC_PRIVATE_ERROR'));
    const error = await get();
    expect(error.status).toBe(500);
    expect(error.body).toEqual({ status: 'error', error: { message: 'Operación de persistencia no disponible.' } });
    expect(fake.updates).toEqual([]);
    if (store === 'POSTGRES_SUPABASE') expect(fake.reads).toEqual([]);
  });

});
