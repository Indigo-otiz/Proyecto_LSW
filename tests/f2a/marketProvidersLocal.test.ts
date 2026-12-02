import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';

// Disposable stores only; no .env, remote credentials, mocked DBs or production schema claims.
const rest = process.env.DCC_MARKET_TEST_REST_URL;
const uri = process.env.DCC_MARKET_TEST_MONGO_URI;
if (rest && !/^http:\/\/127\.0\.0\.1:\d+$/.test(rest)) throw new Error('LOCAL_POSTGREST_REQUIRED');
if (uri && !/^mongodb:\/\/127\.0\.0\.1:\d+$/.test(uri)) throw new Error('LOCAL_MONGO_REQUIRED');
if (Boolean(rest) !== Boolean(uri)) throw new Error('BOTH_LOCAL_STORES_REQUIRED');
const pgId = '10000000-0000-4000-8000-000000000001';
const dbName = `ci_dcc_providers_${process.pid}_${Date.now()}`;
const nativeFetch = globalThis.fetch;
function token(role: string) {
  const body = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ role })).toString('base64url')}`;
  return `${body}.${createHmac('sha256', 'synthetic-frenteb-local-test-secret-only').update(body).digest('base64url')}`;
}
async function pg(path: string, method = 'GET', body?: unknown) {
  const response = await nativeFetch(`${rest}/${path}`, {
    method, headers: { Authorization: `Bearer ${token('market_test_writer')}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.ok, `${method} ${path}: ${response.status}`).toBe(true);
  return response;
}

describe.skipIf(!rest)('DCC-01/02/04 — proveedores y defaults con ambos almacenes locales reales', () => {
  let client: MongoClient;
  let manager: DualDatabaseManager;
  let app: express.Express;
  let denied = false;
  beforeAll(async () => { client = await new MongoClient(uri!).connect(); });
  beforeEach(async () => {
    denied = false;
    await pg('f2a_market_data_defaults?capability=not.is.null', 'DELETE');
    await pg('f2a_market_data_providers?id=not.is.null', 'DELETE');
    await pg('f2a_market_data_providers', 'POST', [
      { id: pgId, code: 'ALPACA', display_name: 'PG general', adapter_key: 'alpaca', capabilities: ['QUOTE'], enabled: true },
      { id: '10000000-0000-4000-8000-000000000002', code: 'DISABLED', display_name: 'Disabled', adapter_key: 'disabled', capabilities: ['QUOTE'], enabled: false },
    ]);
    // No defaults initially: test the real ON CONFLICT(capability) insert and update path.
    const db = client.db(dbName);
    for (const collection of ['marketDataProviders', 'marketDataDefaults', 'users']) await db.collection(collection).deleteMany({});
    await db.collection('marketDataProviders').insertMany([
      { code: 'WEBULL', displayName: 'Mongo general', enabled: true, capabilities: ['QUOTE'], connectionConfig: { apiKey: 'PRIVATE_GENERAL' } },
      { code: 'ALPACA', displayName: 'Mongo Alpaca', enabled: true, capabilities: ['QUOTE'] },
      { code: 'DISABLED', displayName: 'Disabled', enabled: false, capabilities: ['QUOTE'] },
    ]);
    await db.collection('users').insertOne({ email: 'other@synthetic.invalid', brokerAccounts: ['ALPACA_PAPER', 'WEBULL_PAPER'].map(broker => ({ broker, credentials: { apiKey: 'PRIVATE_ACCOUNT', secretKey: 'PRIVATE_ACCOUNT_SECRET' } })) });
    const settings = new RuntimeSettings({
      MONGODB_URI: uri!, MONGODB_DATABASE: dbName,
      SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: token('market_test_writer'),
    });
    DualDatabaseManager.configure(settings);
    manager = DualDatabaseManager.getInstance();
    // Only the Supabase gateway transport is redirected. PostgreSQL constraints/PostgREST remain real.
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://abcdefghij.supabase.co');
      expect(url.pathname.startsWith('/rest/v1/')).toBe(true);
      const headers = new Headers(init?.headers);
      if (denied) headers.set('Authorization', `Bearer ${token('market_test_denied')}`);
      return nativeFetch(`${rest}${url.pathname.slice('/rest/v1'.length)}${url.search}`, { ...init, headers });
    });
    app = express(); app.use(express.json());
    app.use('/market', createMarketRouter(new CspMarketController(new CspMarketService({} as never, settings, manager), 'test')));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await (manager as unknown as { mongoClient: MongoClient | null })?.mongoClient?.close();
    (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
  });
  afterAll(async () => {
    // Unique ci_* DB created by this suite; never a supplied database name.
    if (client) { await client.db(dbName).dropDatabase(); await client.close(); }
  });

  describe.each(['MONGODB', 'POSTGRES_SUPABASE'] as const)('%s', (store) => {
    const selected = store === 'MONGODB' ? 'WEBULL' : 'ALPACA';
    it('lista DTO público, valida y persiste el default sin escribir en el otro almacén', async () => {
      const listed = await request(app).get('/market/providers').set('X-Datastore-Mode', store);
      expect(listed.status).toBe(200);
      expect(listed.body.data.find((p: any) => p.code === selected).displayName).toBe(store === 'MONGODB' ? 'Mongo general' : 'PG general');
      expect(JSON.stringify(listed.body)).not.toMatch(/PRIVATE_|connectionConfig|apiKey|secretKey/);
      const before = await request(app).get('/market/capabilities').set('X-Datastore-Mode', store);
      expect(before.body.data.find((c: any) => c.capability === 'QUOTE').activeProviderCode).toBe('');
      expect(before.body.data.find((c: any) => c.capability === 'QUOTE').supportedProviders.map((p: any) => p.code)).not.toContain('DISABLED');
      for (let repeat = 0; repeat < 2; repeat++) {
        const updated = await request(app).post('/market/capabilities/active').set('X-Datastore-Mode', store).send({ capability: 'QUOTE', providerCode: selected });
        expect(updated.status).toBe(200);
      }
      const mongo = await client.db(dbName).collection('marketDataDefaults').find({}).toArray();
      const postgres = await (await pg('f2a_market_data_defaults?select=*')).json();
      expect(mongo.map(d => [d.capability, d.activeProviderCode])).toEqual(store === 'MONGODB' ? [['QUOTE', selected]] : []);
      expect(postgres.map((d: any) => [d.capability, d.provider_id])).toEqual(store === 'POSTGRES_SUPABASE' ? [['QUOTE', pgId]] : []);
      const after = await request(app).get('/market/capabilities').set('X-Datastore-Mode', store);
      expect(after.body.data.find((c: any) => c.capability === 'QUOTE').activeProviderCode).toBe(selected);
    });
    it('rechaza proveedor deshabilitado, capacidad incompatible/desconocida sin persistir', async () => {
      for (const payload of [{ capability: 'QUOTE', providerCode: 'DISABLED' }, { capability: 'GREEKS', providerCode: selected }, { capability: 'UNKNOWN', providerCode: selected }]) {
        expect((await request(app).post('/market/capabilities/active').set('X-Datastore-Mode', store).send(payload)).status).toBe(400);
      }
      expect(await client.db(dbName).collection('marketDataDefaults').countDocuments()).toBe(0);
      expect(await (await pg('f2a_market_data_defaults?select=*')).json()).toEqual([]);
    });
    it('no usa cuentas privadas como credencial general y no retorna secretos por HTTP', async () => {
      const credentials = await manager.getGeneralMarketCredentials('ALPACA', store);
      expect(JSON.stringify(credentials)).not.toMatch(/PRIVATE_ACCOUNT|PRIVATE_GENERAL/);
      if (store === 'MONGODB') expect((await manager.getGeneralMarketCredentials('WEBULL', store)).apiKey).toBe('PRIVATE_GENERAL');
      await client.db(dbName).collection('marketDataProviders').updateOne({ code: 'WEBULL' }, { $unset: { connectionConfig: '' } });
      expect(JSON.stringify(await manager.getGeneralMarketCredentials('WEBULL', store))).not.toContain('PRIVATE_ACCOUNT');
    });
    it('distingue vacío de fallo real del almacén sin fallback ni mensajes privados', async () => {
      if (store === 'MONGODB') await client.db(dbName).collection('marketDataProviders').deleteMany({});
      else await pg('f2a_market_data_providers?id=not.is.null', 'DELETE');
      const empty = await request(app).get('/market/providers').set('X-Datastore-Mode', store);
      expect(empty.status).toBe(200); expect(empty.body.data).toEqual([]);
      if (store === 'MONGODB') {
        await client.db('admin').command({ configureFailPoint: 'failCommand', mode: { times: 2 }, data: { failCommands: ['find'], errorCode: 13, errorLabels: [], errmsg: 'PRIVATE_DB_ERROR' } });
      } else denied = true;
      const failed = await request(app).get('/market/providers').set('X-Datastore-Mode', store);
      expect(failed.status).toBe(500);
      expect(failed.body).toEqual({ status: 'error', error: { message: 'Operación de persistencia no disponible.' } });
      const failedCapabilities = await request(app).get('/market/capabilities').set('X-Datastore-Mode', store);
      expect(failedCapabilities.status).toBe(500);
      expect(failedCapabilities.body).toEqual(failed.body);
    });
  });
});
