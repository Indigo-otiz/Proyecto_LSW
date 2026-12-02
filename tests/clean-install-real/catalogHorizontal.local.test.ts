// Catálogos horizontales y proveedores de mercado leídos por el DualDatabaseManager REAL contra bases instaladas con el instalador
// DEFINITIVO (paquete database/), en PostgreSQL (vía PostgREST local) y MongoDB desechables. Solo datos sintéticos; sin llamadas externas.
// D-9: el instalador definitivo NO resiembra; la comprobación de faltantes es `verify` (solo lectura) y la preservación del operador se mantiene.
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import pg from 'pg';
import { MongoClient } from 'mongodb';
import { createHmac } from 'node:crypto';
import { assertLocalSandbox } from '../persistence-real/safeTarget.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { installMongoDefinitive, installPostgresDefinitive, resetPgDatabase } from '../database/installFixture.js';
// @ts-expect-error módulos .mjs sin tipos
import { validateTarget } from '../../scripts/database/target.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { loadPackage, validateCatalogs } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { openPg, verifyPg } from '../../scripts/database/postgres.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { openMongo, verifyMongo } from '../../scripts/database/mongo.mjs';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
type Any = Record<string, any>;
const enabled = !!(process.env.REAL_PG_URL && process.env.REAL_MONGO_URI && process.env.REAL_POSTGREST_URL);
const PGS = 'POSTGRES_SUPABASE' as const, MGS = 'MONGODB' as const, MODB = 'api_m1_catalog';
const jwt = (() => { const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); const h = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ role: 'service_role' })}`; return `${h}.${createHmac('sha256', 'x'.repeat(40)).update(h).digest('base64url')}`; })();
const pkg: Any = enabled ? loadPackage() : {};

describe.skipIf(!enabled)('[catalogo-horizontal] instalación y lectura real local', () => {
  let pgc: pg.Client, mongo: MongoClient, mdb: ReturnType<MongoClient['db']>, ddm: DualDatabaseManager, pgUrl = '';
  const verify = async (kind: 'postgres' | 'mongo'): Promise<Any> => {
    if (kind === 'postgres') { const t = validateTarget({ store: 'postgres', url: pgUrl, urlVar: 'X' }); const c = await openPg(t); try { return await verifyPg(t, pkg, c); } finally { await c.end(); } }
    const t = validateTarget({ store: 'mongo', url: process.env.REAL_MONGO_URI!, database: MODB, urlVar: 'X' }); const { client, db } = await openMongo(t);
    try { return await verifyMongo(t, pkg, db); } finally { await client.close(); }
  };
  /** Estado completo y comparable de catálogos, proveedores y preferencias de cada motor (para comprobar que verify no escribe). */
  const snapshot = async (): Promise<Any> => ({
    pg: { values: (await pgc.query('SELECT id, code, active, deleted_at, parent_id FROM catalog_values ORDER BY id')).rows, prefs: (await pgc.query('SELECT capability, provider_id FROM f2a_market_data_defaults ORDER BY capability')).rows, provs: (await pgc.query('SELECT code, enabled FROM f2a_market_data_providers ORDER BY code')).rows },
    mongo: { catalogs: await mdb.collection('catalogs').find({}).sort({ key: 1 }).toArray(), prefs: await mdb.collection('marketDataDefaults').find({}).sort({ capability: 1 }).toArray(), provs: await mdb.collection('marketDataProviders').find({}).sort({ code: 1 }).toArray() },
  });

  beforeAll(async () => {
    assertLocalSandbox(process.env);
    pgUrl = process.env.REAL_PG_URL!.replace(/\/[^/]*$/, '/api_pg');
    await resetPgDatabase(pgUrl);
    expect(await installPostgresDefinitive(pgUrl)).toMatchObject({ executed: true, phases: ['schema', 'seeds'] });
    mongo = new MongoClient(process.env.REAL_MONGO_URI!); await mongo.connect(); mdb = mongo.db(MODB); await mdb.dropDatabase();
    expect(await installMongoDefinitive(process.env.REAL_MONGO_URI!, MODB)).toMatchObject({ executed: true });
    pgc = new pg.Client({ connectionString: pgUrl }); await pgc.connect();
    await pgc.query("NOTIFY pgrst, 'reload schema'");
    await new Promise((r) => setTimeout(r, 1200));
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) => realFetch(String(url).replace('https://dummyref.supabase.co/rest/v1', process.env.REAL_POSTGREST_URL!), init));
    DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://dummyref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: jwt, MONGODB_URI: process.env.REAL_MONGO_URI!, MONGODB_DATABASE: MODB }));
    ddm = DualDatabaseManager.getInstance();
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pgc?.end(); await mongo?.close(); });

  it('[catalogo-horizontal] base nueva: todos los catálogos se leen por DDM en ambos almacenes con DTO y jerarquía equivalentes', async () => {
    const a = await ddm.getAllCatalogs(PGS), b = await ddm.getAllCatalogs(MGS);
    expect(a).toHaveLength(7); expect(b).toEqual(a);
    expect(await ddm.getCatalogByKey('DATOS_DE_MERCADO', MGS)).toEqual(await ddm.getCatalogByKey('DATOS_DE_MERCADO', PGS));
    expect((await pgc.query("SELECT connection_config FROM f2a_market_data_providers WHERE code='SEC_EDGAR'")).rows[0].connection_config).toEqual({ authType: 'PUBLIC_NO_AUTH' });
    expect((await mdb.collection('marketDataProviders').findOne({ code: 'SEC_EDGAR' }))!.connectionConfig).toEqual({ authType: 'PUBLIC_NO_AUTH' });
    for (const store of [PGS, MGS]) expect((await ddm.getMarketCapabilities(store)).find((c: Any) => c.capability === 'MACRO_SERIES')!.activeProviderCode).toBe('FRED');
    for (const kind of ['postgres', 'mongo'] as const) { const report = await verify(kind); expect(report.seeds.status, kind).toBe('PASS'); expect(report.structure.status, kind).toBe('PASS'); }
  });

  it('[catalogo-horizontal] D-9: no hay resiembra; se conservan valores desactivados y preferencias del operador, los faltantes los detecta verify y verify no modifica nada', async () => {
    const key = 'CORES', code = 'TECNICO', removed = 'MONTE_CARLO';
    await pgc.query('UPDATE catalog_values SET active=false WHERE code=$1', [code]);
    await mdb.collection('catalogs').updateOne({ key }, { $set: { 'values.$[v].active': false } }, { arrayFilters: [{ 'v.code': code }] });
    const missingId = (await pgc.query('SELECT id FROM catalog_values WHERE code=$1', [removed])).rows[0].id;
    await pgc.query('DELETE FROM catalog_values WHERE id=$1', [missingId]);
    await mdb.collection('catalogs').updateOne({ key }, { $pull: { values: { code: removed } } } as Any);
    // preferencia del operador, por el mecanismo existente
    expect((await ddm.setActiveMarketProvider('QUOTE', 'YAHOO_FINANCE', PGS)).success).toBe(true);
    expect((await ddm.setActiveMarketProvider('QUOTE', 'YAHOO_FINANCE', MGS)).success).toBe(true);
    // repetir la instalación NO restaura nada: la instalación completa es un no-op
    expect(await installPostgresDefinitive(pgUrl)).toMatchObject({ executed: false, noop: true });
    expect(await installMongoDefinitive(process.env.REAL_MONGO_URI!, MODB)).toMatchObject({ executed: false });
    const cores = async (store: typeof PGS | typeof MGS) => (await ddm.getCatalogByKey(key, store)).values;
    for (const store of [PGS, MGS]) { const vs = await cores(store); expect(vs.some((v: Any) => v.code === removed), store).toBe(false); }
    expect((await pgc.query('SELECT active FROM catalog_values WHERE code=$1', [code])).rows[0].active).toBe(false);
    expect((await mdb.collection('catalogs').findOne({ key }))!.values.find((v: Any) => v.code === code).active).toBe(false);
    expect((await pgc.query("SELECT p.code FROM f2a_market_data_defaults d JOIN f2a_market_data_providers p ON p.id=d.provider_id WHERE capability='QUOTE'")).rows[0].code).toBe('YAHOO_FINANCE');
    expect((await pgc.query("SELECT p.code FROM f2a_market_data_defaults d JOIN f2a_market_data_providers p ON p.id=d.provider_id WHERE capability='FUNDAMENTALS'")).rows[0].code).toBe('FINNHUB');
    // verify (solo lectura) detecta el faltante y el cambio del operador, y no escribe
    const before = await snapshot();
    for (const kind of ['postgres', 'mongo'] as const) {
      const v = await verify(kind);
      expect(v.seeds.status, kind).toBe('FAIL');
      expect(v.seeds.findings.join('\n'), kind).toContain(`${key}/${removed}: nodo ausente (no se resiembra)`);
      expect(v.seeds.operatorChanges.join('\n'), kind).toMatch(/preferencia QUOTE/);
    }
    expect(await snapshot()).toEqual(before);
    expect((await pgc.query('SELECT count(*)::int n FROM catalog_values WHERE code=$1', [removed])).rows[0].n).toBe(0);
  });

  it('[catalogo-horizontal] árbol inválido se rechaza antes de cualquier escritura; verify detecta corrupción persistida sin repararla', async () => {
    // rechazo previo a escribir: la validación del árbol del catálogo (la misma que aplica el instalador antes de sembrar) rechaza un nodo que es su propio padre
    const invalid = JSON.parse(JSON.stringify(pkg.catalogs)); invalid[0].values[0].parentId = invalid[0].values[0].id;
    const before = await snapshot();
    expect(() => validateCatalogs(invalid)).toThrow();
    expect(await snapshot()).toEqual(before); // la validación no escribe en ningún almacén
    // corrupción persistida: verify la detecta y no la repara
    const c = pkg.catalogs[0], v = c.values[0];
    await mdb.collection('catalogs').updateOne({ key: c.key }, { $set: { 'values.$[v].parentId': v.id } }, { arrayFilters: [{ 'v.id': v.id }] });
    await pgc.query('UPDATE catalog_values SET parent_id=id WHERE id=$1', [v.id]);
    const corrupted = await snapshot();
    for (const kind of ['postgres', 'mongo'] as const) { const r = await verify(kind); expect(r.seeds.status, kind).toBe('FAIL'); expect(r.seeds.findings.join('\n'), kind).toMatch(/^catalogos:/m); }
    expect(await snapshot()).toEqual(corrupted); // sin reparar
    expect((await mdb.collection('catalogs').findOne({ key: c.key }))!.values[0].parentId).toBe(v.id);
    await mdb.collection('catalogs').updateOne({ key: c.key }, { $set: { 'values.$[v].parentId': null } }, { arrayFilters: [{ 'v.id': v.id }] });
    await pgc.query('UPDATE catalog_values SET parent_id=NULL WHERE id=$1', [v.id]);
  });

  it('[catalogo-horizontal] borrado lógico no reaparece en lecturas de ninguno de los almacenes', async () => {
    // Escenario independiente de la prueba de resiembra: usa un nodo que existe en ambos almacenes (NOTICIAS), no el que aquella elimina.
    const key = 'CORES', code = 'NOTICIAS';
    for (const store of [PGS, MGS]) expect((await ddm.getCatalogByKey(key, store)).values.some((v: Any) => v.code === code), `${store} antes del borrado`).toBe(true);
    await pgc.query('UPDATE catalog_values SET deleted_at=now() WHERE code=$1', [code]);
    await mdb.collection('catalogs').updateOne({ key }, { $set: { 'values.$[v].deletedAt': new Date().toISOString() } }, { arrayFilters: [{ 'v.code': code }] });
    for (const store of [PGS, MGS]) expect((await ddm.getCatalogByKey(key, store)).values.some((v: Any) => v.code === code), `${store} después del borrado`).toBe(false);
  });
});
