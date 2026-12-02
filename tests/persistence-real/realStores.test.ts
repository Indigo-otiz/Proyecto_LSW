// Pruebas contra PostgreSQL, PostgREST y MongoDB REALES y aislados (contenedores locales, datos ficticios), instalados con el instalador DEFINITIVO.
// Se omiten salvo que scripts/verify-persistence-real.sh exporte REAL_PG_URL, REAL_POSTGREST_URL y REAL_MONGO_URI.
// Lo único simulado es el enrutado de URL: https://dummyref.supabase.co/rest/v1 (prefijo del gateway de Supabase) → PostgREST local (la validación SEC-1 exige ese host).
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { MongoClient } from 'mongodb';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { MarketCredentialsRepository } from '../../projects/rest-api/options_api/src/persistence/marketCredentialsRepository.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { createCatalogFeedResolver } from '../../projects/rest-api/options_api/src/services/f2a/feedProviderResolver.js';
import { assertDisposableName, assertLocalSandbox } from './safeTarget.js';
import { installMongoDefinitive, installPostgresDefinitive, resetPgDatabase } from '../database/installFixture.js';

const PG = process.env.REAL_PG_URL, REST = process.env.REAL_POSTGREST_URL, MONGO = process.env.REAL_MONGO_URI;
const enabled = !!(PG && REST && MONGO);
const dbUrl = (name: string) => PG!.replace(/\/[^/]*$/, `/${assertDisposableName(name)}`);

describe.skipIf(!enabled)('persistencia real (PostgreSQL + PostgREST + MongoDB)', () => {
  let admin: pg.Client, mongo: MongoClient;
  beforeAll(async () => {
    assertLocalSandbox(process.env); // antes de conectar: destino local explícito o la suite FALLA (no se omite)
    admin = new pg.Client({ connectionString: PG }); await admin.connect();
    // Marcadores creados por scripts/verify-persistence-real.sh: un PostgreSQL/MongoDB local ajeno no los tiene.
    const marker = await admin.query(`SELECT 1 FROM pg_database WHERE datname='sixseven_local_sandbox'`);
    mongo = new MongoClient(MONGO!); await mongo.connect();
    const mm = await mongo.db('sixseven_local_sandbox').listCollections({ name: 'marker' }).toArray();
    if (marker.rowCount !== 1 || mm.length !== 1) throw new Error('Los almacenes no son el sandbox efímero (falta el marcador): se rechaza cualquier DROP.');
  });
  afterAll(async () => { await admin?.end(); await mongo?.close(); });

  describe('contrato de API equivalente entre almacenes (DualDatabaseManager real)', () => {
    let realFetch: typeof fetch;
    const jwt = (() => { const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); const h = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ role: 'service_role' })}`; return `${h}.${createHmac('sha256', 'x'.repeat(40)).update(h).digest('base64url')}`; })();
    beforeAll(async () => {
      // La base api_pg ya existe (la crea el script, PostgREST apunta a ella): se limpia y se instala el paquete definitivo (esquema + semillas).
      const pgUrl = dbUrl('api_pg');
      await resetPgDatabase(pgUrl);
      expect(await installPostgresDefinitive(pgUrl)).toMatchObject({ executed: true, phases: ['schema', 'seeds'] });
      const c = new pg.Client({ connectionString: pgUrl }); await c.connect();
      expect((await c.query('SELECT current_database() d')).rows[0].d).toBe('api_pg');
      await c.query("NOTIFY pgrst, 'reload schema'");
      await c.end();
      await new Promise((r) => setTimeout(r, 1500));
      const m = mongo.db(assertDisposableName('api_mongo')); await m.dropDatabase();
      expect(await installMongoDefinitive(MONGO!, 'api_mongo')).toMatchObject({ executed: true });
      realFetch = globalThis.fetch;
      vi.stubGlobal('fetch', (u: string | URL, init?: RequestInit) => realFetch(String(u).replace('https://dummyref.supabase.co/rest/v1', REST!), init));
      DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://dummyref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: jwt, MONGODB_URI: MONGO!, MONGODB_DATABASE: 'api_mongo' }));
    });
    afterAll(() => vi.unstubAllGlobals());

    type Caps = Awaited<ReturnType<DualDatabaseManager['getMarketCapabilities']>>;
    const norm = (rows: Caps) => rows.map((r) => ({ ...r, supportedProviders: r.supportedProviders.map((p) => p.code).sort() }));
    const by = (r: ReturnType<typeof norm>, c: string) => r.find((x) => x.capability === c)!;

    // Configuraciones aprobadas (database/seeds): Supabase 7 proveedores con WEBULL deshabilitado; Mongo 9 con WEBULL habilitado, ALPHA_VANTAGE y FMP.
    const SUPPORTED = {
      POSTGRES_SUPABASE: { OPTION_CHAIN: ['ALPACA', 'YAHOO_FINANCE'], QUOTE: ['ALPACA', 'FINNHUB', 'YAHOO_FINANCE'], GREEKS: [], BARS: ['ALPACA'], CORPORATE_ACTIONS: ['FINNHUB'], FUNDAMENTALS: ['FINNHUB', 'SEC_EDGAR'], NEWS: ['ALPACA', 'FINNHUB'], OPTION_VOLUME_HISTORY: ['ALPACA', 'TRADIER'], CONTRACT: ['ALPACA'], MACRO_SERIES: ['FRED'] },
      MONGODB: { OPTION_CHAIN: ['ALPACA', 'WEBULL', 'YAHOO_FINANCE'], QUOTE: ['ALPACA', 'ALPHA_VANTAGE', 'FINNHUB', 'FMP', 'WEBULL', 'YAHOO_FINANCE'], GREEKS: ['WEBULL'], BARS: ['ALPACA', 'ALPHA_VANTAGE'], CORPORATE_ACTIONS: ['FINNHUB', 'FMP'], FUNDAMENTALS: ['ALPHA_VANTAGE', 'FINNHUB', 'FMP', 'SEC_EDGAR'], NEWS: ['ALPACA', 'FINNHUB'], OPTION_VOLUME_HISTORY: ['ALPACA', 'TRADIER'], CONTRACT: ['ALPACA'], MACRO_SERIES: ['FRED'] },
    } as const;
    const DIFFER = ['OPTION_CHAIN', 'QUOTE', 'GREEKS', 'BARS', 'CORPORATE_ACTIONS', 'FUNDAMENTALS']; // capacidades cuya lista admitida difiere legítimamente entre motores

    it('mismas capacidades en ambos almacenes; los proveedores soportados y las preferencias son los de cada configuración aprobada', async () => {
      const m = DualDatabaseManager.getInstance();
      const pgCaps = norm(await m.getMarketCapabilities('POSTGRES_SUPABASE'));
      const moCaps = norm(await m.getMarketCapabilities('MONGODB'));
      expect(moCaps.map((c) => [c.capability, c.categoryName])).toEqual(pgCaps.map((c) => [c.capability, c.categoryName]));
      // las capacidades que no difieren entre motores son idénticas, con su preferencia
      const strip = (r: typeof pgCaps) => r.filter((c) => !DIFFER.includes(c.capability)).map(({ activeProviderName: _n, ...x }) => x);
      expect(strip(moCaps)).toEqual(strip(pgCaps));
      for (const [store, caps] of [['POSTGRES_SUPABASE', pgCaps], ['MONGODB', moCaps]] as const) {
        for (const [capability, providers] of Object.entries(SUPPORTED[store])) expect(by(caps, capability).supportedProviders, `${store} ${capability}`).toEqual(providers);
        for (const c of ['FUNDAMENTALS', 'CORPORATE_ACTIONS', 'NEWS', 'BARS', 'OPTION_VOLUME_HISTORY']) expect(by(caps, c).activeProviderCode, `${store} ${c}`).toBe(['FUNDAMENTALS', 'CORPORATE_ACTIONS'].includes(c) ? 'FINNHUB' : 'ALPACA');
      }
    });

    it('elección explícita sin fallback: capacidad no soportada se rechaza; la elegida se persiste', async () => {
      const m = DualDatabaseManager.getInstance();
      for (const store of ['POSTGRES_SUPABASE', 'MONGODB'] as const) {
        expect((await m.setActiveMarketProvider('FUNDAMENTALS', 'TRADIER', store)).success).toBe(false);
        expect((await m.setActiveMarketProvider('FUNDAMENTALS', 'SEC_EDGAR', store)).success).toBe(true);
        const caps = await m.getMarketCapabilities(store);
        expect(caps.find((c) => c.capability === 'FUNDAMENTALS')!.activeProviderCode).toBe('SEC_EDGAR');
        expect(caps.find((c) => c.capability === 'NEWS')!.activeProviderCode).toBe('ALPACA'); // la elección no altera otras capacidades
        expect((await m.setActiveMarketProvider('FUNDAMENTALS', 'FINNHUB', store)).success).toBe(true); // restituye la semilla para las demás pruebas
      }
    });

    it('aislamiento: elegir en un almacén no altera el otro', async () => {
      const m = DualDatabaseManager.getInstance();
      expect((await m.setActiveMarketProvider('QUOTE', 'YAHOO_FINANCE', 'MONGODB')).success).toBe(true);
      try {
        expect((await m.getMarketCapabilities('MONGODB')).find((c) => c.capability === 'QUOTE')!.activeProviderCode).toBe('YAHOO_FINANCE');
        expect((await m.getMarketCapabilities('POSTGRES_SUPABASE')).find((c) => c.capability === 'QUOTE')!.activeProviderCode).toBe('ALPACA');
      } finally { await m.setActiveMarketProvider('QUOTE', 'ALPACA', 'MONGODB'); }
    });

    it('resolvedor: NOT_CONFIGURED sin proveedor activo; sin credencial no se inventa ninguna', async () => {
      const r = createCatalogFeedResolver(DualDatabaseManager.getInstance(), new RuntimeSettings({}));
      // GREEKS no tiene proveedor activo en Supabase (semilla aprobada); en Mongo se retira su preferencia, como lo haría el operador, y se restituye.
      expect(await r.resolve('GREEKS', 'POSTGRES_SUPABASE')).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
      const defaults = mongo.db(assertDisposableName('api_mongo')).collection('marketDataDefaults');
      const greeks = await defaults.findOne({ capability: 'GREEKS' }); expect(greeks).not.toBeNull();
      try {
        await defaults.deleteOne({ capability: 'GREEKS' });
        expect(await r.resolve('GREEKS', 'MONGODB')).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
      } finally { await defaults.insertOne(greeks!); }
      for (const store of ['POSTGRES_SUPABASE', 'MONGODB'] as const) {
        const f = await r.resolve('FUNDAMENTALS', store);
        expect(f).toMatchObject({ ok: true, providerCode: 'FINNHUB' });
        expect((f as { credentials: { apiKey?: string } }).credentials.apiKey).toBeUndefined();
      }
    });

    it('verificación de cuenta: persiste y se lee en PostgreSQL (003) y MongoDB', async () => {
      const m = DualDatabaseManager.getInstance();
      const c = new pg.Client({ connectionString: dbUrl('api_pg') }); await c.connect();
      const u = (await c.query(`INSERT INTO f2a_users (global_user_id,email,password_hash) VALUES (gen_random_uuid(),'v@x.test','h') RETURNING id`)).rows[0].id;
      const a = (await c.query(`INSERT INTO f2a_broker_accounts (user_id,broker,account_number) VALUES ($1,'ALPACA','V-1') RETURNING id`, [u])).rows[0].id;
      await c.end();
      const rec = { status: 'VERIFIED_READ_ONLY', verifiedAt: '2026-11-12T00:00:00.000Z' };
      expect(await m.saveAccountVerification({ accountId: a, datastore: 'POSTGRES_SUPABASE', record: rec })).toBe(true);
      expect(await m.getAccountVerification({ email: 'v@x.test', accountId: a, datastore: 'POSTGRES_SUPABASE' })).toEqual(rec);
      expect(await m.getAccountVerification({ email: 'otro@x.test', accountId: a, datastore: 'POSTGRES_SUPABASE' })).toBeNull();
      await mongo.db(assertDisposableName('api_mongo')).collection('users').insertOne({ email: 'v@x.test', brokerAccounts: [{ id: 'm-1', accountNumber: 'V-1' }] });
      expect(await m.saveAccountVerification({ accountId: 'm-1', datastore: 'MONGODB', record: rec })).toBe(true);
      expect(await m.getAccountVerification({ email: 'v@x.test', accountId: 'm-1', datastore: 'MONGODB' })).toEqual(rec);
    });

    describe('MarketCredentialsRepository en MongoDB real (CRITICAL 1, WARNING 2)', () => {
      it('rutas punteadas y preservación de campos (sin pérdida de campos preexistentes)', async () => {
        const mongoDbInstance = mongo.db(assertDisposableName('api_mongo'));
        const settings = new RuntimeSettings({
          MONGODB_URI: MONGO!,
          MONGODB_DATABASE: assertDisposableName('api_mongo'),
        });
        const credsRepo = new MarketCredentialsRepository(settings, { mongoDb: mongoDbInstance });

        // 1. Inserción inicial con apiKey y secretKey
        await mongoDbInstance.collection('marketDataProviders').updateOne(
          { code: 'ALPACA' },
          { $set: { connectionConfig: { apiKey: 'REAL_MONGO_API_KEY', secretKey: 'REAL_MONGO_SECRET' }, revision: 1 } }
        );

        // 2. PATCH de solo metadatos con rutas punteadas sin colisión de path
        const updateRes = await credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://new-mongo-proxy.com' }, 'MONGODB');
        expect(updateRes.success).toBe(true);

        // 3. Verificar que apiKey previa se preservó intacta (sin pérdida de campos)
        const stored = await credsRepo.getGeneralMarketCredentials('ALPACA', 'MONGODB');
        expect(stored.apiKey).toBe('REAL_MONGO_API_KEY');
        expect(stored.secretKey).toBe('REAL_MONGO_SECRET');
        expect(stored.baseUrl).toBe('https://new-mongo-proxy.com');

        // 4. Verificar en el documento MongoDB crudo que connectionConfig sigue conteniendo todas las claves
        const doc = await mongoDbInstance.collection('marketDataProviders').findOne({ code: 'ALPACA' });
        expect(doc?.connectionConfig).toEqual({
          apiKey: 'REAL_MONGO_API_KEY',
          secretKey: 'REAL_MONGO_SECRET',
          baseUrl: 'https://new-mongo-proxy.com',
        });
      });

      it('actualización aislada por datastore: modificar credenciales en MongoDB no altera PostgreSQL', async () => {
        const mongoDbInstance = mongo.db(assertDisposableName('api_mongo'));
        const settings = new RuntimeSettings({
          MONGODB_URI: MONGO!,
          MONGODB_DATABASE: assertDisposableName('api_mongo'),
          SUPABASE_URL: 'https://dummyref.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: jwt,
        });
        const credsRepo = new MarketCredentialsRepository(settings, { mongoDb: mongoDbInstance });

        await credsRepo.updateProviderCredentials('FINNHUB', { apiKey: 'MONGO_ONLY_KEY' }, 'MONGODB');
        const mongoStored = await credsRepo.getGeneralMarketCredentials('FINNHUB', 'MONGODB');
        const pgStored = await credsRepo.getGeneralMarketCredentials('FINNHUB', 'POSTGRES_SUPABASE');
        expect(mongoStored.apiKey).toBe('MONGO_ONLY_KEY');
        expect(pgStored.apiKey).not.toBe('MONGO_ONLY_KEY');
      });

      it('revisión obsoleta en MongoDB falla cerrado con CONCURRENCY_CONFLICT', async () => {
        const mongoDbInstance = mongo.db(assertDisposableName('api_mongo'));
        const settings = new RuntimeSettings({
          MONGODB_URI: MONGO!,
          MONGODB_DATABASE: assertDisposableName('api_mongo'),
        });
        const credsRepo = new MarketCredentialsRepository(settings, { mongoDb: mongoDbInstance });

        // Simular que el documento en BD ya avanzó su revisión en MongoDB
        await mongoDbInstance.collection('marketDataProviders').updateOne(
          { code: 'ALPACA' },
          { $set: { revision: 15 } }
        );

        // Simular que el cliente envía actualización basada en una revisión vieja (revision: 1) cuando la BD real tiene 15
        const CollectionProto = Object.getPrototypeOf(mongoDbInstance.collection('marketDataProviders'));
        const originalFindOne = CollectionProto.findOne;
        let intercepted = false;
        vi.spyOn(CollectionProto, 'findOne').mockImplementation(async function (this: any, ...args: any[]) {
          // La lectura CAS es la que incluye projection con revision:
          if (args[1]?.projection?.revision && !intercepted) {
            intercepted = true;
            return { code: 'ALPACA', revision: 1 }; // revisión obsoleta respecto a la BD real (15)
          }
          return originalFindOne.apply(this, args);
        });

        const res = await credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://obsolete-rev.com' }, 'MONGODB');
        vi.restoreAllMocks();

        expect(res.success).toBe(false);
        expect(res.conflict).toBe(true);
        expect(res.reasonCode).toBe('CONCURRENCY_CONFLICT');
      });

      it('conflicto de concurrencia CAS reproducible con barrera controlada en MongoDB (WARNING 2)', async () => {
        const mongoDbInstance = mongo.db(assertDisposableName('api_mongo'));
        const settings = new RuntimeSettings({
          MONGODB_URI: MONGO!,
          MONGODB_DATABASE: assertDisposableName('api_mongo'),
        });
        const credsRepo = new MarketCredentialsRepository(settings, { mongoDb: mongoDbInstance });

        await mongoDbInstance.collection('marketDataProviders').updateOne(
          { code: 'ALPACA' },
          { $set: { revision: 25 } }
        );

        // Barrera controlada: garantiza que ambas operaciones lean exactamente la misma revisión 25
        const CollectionProto = Object.getPrototypeOf(mongoDbInstance.collection('marketDataProviders'));
        const originalFindOne = CollectionProto.findOne;
        let readCount = 0;
        let releaseFirstWrite: () => void;
        const bothReadBarrier = new Promise<void>((resolve) => { releaseFirstWrite = resolve; });

        vi.spyOn(CollectionProto, 'findOne').mockImplementation(async function (this: any, ...args: any[]) {
          const res = await originalFindOne.apply(this, args);
          if (args[1]?.projection?.revision) {
            readCount++;
            if (readCount === 2) {
              releaseFirstWrite();
            } else {
              await bothReadBarrier;
            }
          }
          return res;
        });

        const [r1, r2] = await Promise.all([
          credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://barrier-mongo-1.com' }, 'MONGODB'),
          credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://barrier-mongo-2.com' }, 'MONGODB'),
        ]);

        vi.restoreAllMocks();

        const results = [r1, r2];
        const successes = results.filter((r) => r.success);
        const conflicts = results.filter((r) => r.conflict);

        expect(successes.length).toBe(1);
        expect(conflicts.length).toBe(1);
        expect(conflicts[0].reasonCode).toBe('CONCURRENCY_CONFLICT');
      });
    });

    describe('MarketCredentialsRepository en PostgREST real (CRITICAL 2, WARNING 2)', () => {
      it('preservación de campos y actualización exitosa vía PostgREST (sin pérdida de campos)', async () => {
        const settings = new RuntimeSettings({
          SUPABASE_URL: 'https://dummyref.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: jwt,
        });
        const credsRepo = new MarketCredentialsRepository(settings);

        // 1. Inicialización en PostgreSQL vía pool directo
        const c = new pg.Client({ connectionString: dbUrl('api_pg') }); await c.connect();
        await c.query(`UPDATE f2a_market_data_providers SET connection_config = '{"apiKey": "INITIAL_PG_KEY", "secretKey": "INITIAL_PG_SECRET"}'::jsonb, revision = 1 WHERE code = 'ALPACA'`);
        await c.end();

        // 2. Actualización PATCH vía PostgREST con CAS
        const res = await credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://pg-proxy.com' }, 'POSTGRES_SUPABASE');
        expect(res.success).toBe(true);

        const stored = await credsRepo.getGeneralMarketCredentials('ALPACA', 'POSTGRES_SUPABASE');
        expect(stored.apiKey).toBe('INITIAL_PG_KEY');
        expect(stored.secretKey).toBe('INITIAL_PG_SECRET');
        expect(stored.baseUrl).toBe('https://pg-proxy.com');
      });

      it('revisión obsoleta en PostgREST falla cerrado con cero filas y CONCURRENCY_CONFLICT', async () => {
        const settings = new RuntimeSettings({
          SUPABASE_URL: 'https://dummyref.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: jwt,
        });
        const credsRepo = new MarketCredentialsRepository(settings);

        // Actualizar revisión en PostgreSQL a 75
        const c = new pg.Client({ connectionString: dbUrl('api_pg') }); await c.connect();
        await c.query(`UPDATE f2a_market_data_providers SET revision = 75 WHERE code = 'ALPACA'`);
        await c.end();

        // Simular que el cliente envía una actualización basada en una revisión obsoleta = 1
        const mappedFetch = (u: string | URL, init?: RequestInit) => realFetch(String(u).replace('https://dummyref.supabase.co/rest/v1', REST!), init);
        vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
          const urlStr = String(url);
          const isGet = !init || init.method === 'GET' || !init.method;
          // Interceptar la lectura CAS que consulta explícitamente el campo 'revision':
          if (urlStr.includes('/f2a_market_data_providers') && isGet && urlStr.includes('revision')) {
            return new Response(JSON.stringify([{
              id: 'test-id',
              code: 'ALPACA',
              connection_config: { apiKey: 'INITIAL_PG_KEY' },
              revision: 1, // obsoleta respecto a la BD real que tiene 75
            }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return mappedFetch(url, init);
        });

        const res = await credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://obsolete-pg.com' }, 'POSTGRES_SUPABASE');
        vi.stubGlobal('fetch', mappedFetch);

        expect(res.success).toBe(false);
        expect(res.conflict).toBe(true);
        expect(res.reasonCode).toBe('CONCURRENCY_CONFLICT');
      });

      it('conflicto de concurrencia CAS reproducible con barrera controlada en PostgREST (WARNING 2)', async () => {
        const settings = new RuntimeSettings({
          SUPABASE_URL: 'https://dummyref.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: jwt,
        });
        const credsRepo = new MarketCredentialsRepository(settings);

        // Inicializar a revisión 100
        const c = new pg.Client({ connectionString: dbUrl('api_pg') }); await c.connect();
        await c.query(`UPDATE f2a_market_data_providers SET revision = 100 WHERE code = 'ALPACA'`);
        await c.end();

        // Barrera controlada sobre las peticiones GET iniciales en PostgREST
        let getCount = 0;
        let releaseFirstPatch: () => void;
        const bothGetBarrier = new Promise<void>((resolve) => { releaseFirstPatch = resolve; });

        const mappedFetch = (u: string | URL, init?: RequestInit) => realFetch(String(u).replace('https://dummyref.supabase.co/rest/v1', REST!), init);

        vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
          const urlStr = String(url);
          const isGet = !init || init.method === 'GET' || !init.method;
          if (urlStr.includes('/f2a_market_data_providers') && isGet && urlStr.includes('select=')) {
            const res = await mappedFetch(url, init);
            getCount++;
            if (getCount === 2) {
              releaseFirstPatch();
            } else {
              await bothGetBarrier;
            }
            return res;
          }
          return mappedFetch(url, init);
        });

        const [p1, p2] = await Promise.all([
          credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://patch-barrier-1.com' }, 'POSTGRES_SUPABASE'),
          credsRepo.updateProviderCredentials('ALPACA', { baseUrl: 'https://patch-barrier-2.com' }, 'POSTGRES_SUPABASE'),
        ]);

        vi.stubGlobal('fetch', mappedFetch);

        const successes = [p1, p2].filter((r) => r.success);
        const conflicts = [p1, p2].filter((r) => r.conflict);

        expect(successes.length).toBe(1);
        expect(conflicts.length).toBe(1);
        expect(conflicts[0].reasonCode).toBe('CONCURRENCY_CONFLICT');
      });
    });
  });
});
