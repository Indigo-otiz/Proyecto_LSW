import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import pg from 'pg';
import { MongoClient } from 'mongodb';
import { assertLocalSandbox } from './safeTarget.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { installMongoDefinitive, installPostgresDefinitive, resetPgDatabase } from '../database/installFixture.js';

// P-L (Change v2-lector-cuenta-propia): getOwnedAccount contra PostgreSQL + PostgREST y MongoDB LOCALES desechables, con datos sintéticos.
// Se omite sin los almacenes efímeros; los ejecuta scripts/verify-persistence-real.sh (fuera de la huella de acreditación del instalador). Sin remotos ni DDL remoto.
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const enabled = !!(process.env.REAL_PG_URL && process.env.REAL_MONGO_URI && process.env.REAL_POSTGREST_URL);
const MODB = 'api_m1_owned';
const jwt = (() => { const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url'); const h = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ role: 'service_role' })}`; return `${h}.${createHmac('sha256', 'x'.repeat(40)).update(h).digest('base64url')}`; })();

describe.skipIf(!enabled)('[lector-cuenta-propia] getOwnedAccount con almacenes locales reales', () => {
  let pgc: pg.Client, mongo: MongoClient, mdb: ReturnType<MongoClient['db']>, ddm: any;
  const ids = { a: randomUUID(), b: randomUUID(), ua: randomUUID(), ub: randomUUID(), demo: randomUUID(), off: randomUUID(), pgOnly: randomUUID() };

  beforeAll(async () => {
    assertLocalSandbox(process.env);
    // Instalación con el instalador DEFINITIVO (paquete database/): esquema y semillas, en destinos desechables.
    const pgUrl = process.env.REAL_PG_URL!.replace(/\/[^/]*$/, '/api_pg');
    await resetPgDatabase(pgUrl);
    expect(await installPostgresDefinitive(pgUrl)).toMatchObject({ executed: true, phases: ['schema', 'seeds'] });
    mongo = new MongoClient(process.env.REAL_MONGO_URI!); await mongo.connect(); mdb = mongo.db(MODB); await mdb.dropDatabase();
    expect(await installMongoDefinitive(process.env.REAL_MONGO_URI!, MODB)).toMatchObject({ executed: true });
    pgc = new pg.Client({ connectionString: pgUrl }); await pgc.connect();
    await pgc.query("NOTIFY pgrst, 'reload schema'");
    const c = pgc;
    for (const [id, email] of [[ids.ua, 'a@x.com'], [ids.ub, 'b@x.com']]) await c.query('INSERT INTO f2a_users (id, global_user_id, email, password_hash) VALUES ($1,$2,$3,$4)', [id, randomUUID(), email, 'SYNTHETIC_HASH']);
    const acc = (id: string, user: string, n: string, extra: { active?: boolean } = {}) => c.query(
      "INSERT INTO f2a_broker_accounts (id, user_id, broker, account_number, environment, is_active) VALUES ($1,$2,'ALPACA',$3,'PAPER',$4)", [id, user, n, extra.active ?? true]);
    await acc(ids.a, ids.ua, 'PA-AAA'); await acc(ids.b, ids.ub, 'PA-BBB');
    await acc(ids.demo, ids.ua, 'ACC-ALP-ABC123'); await acc(ids.off, ids.ua, 'PA-OFF', { active: false }); await acc(ids.pgOnly, ids.ua, 'PA-PGONLY');
    const col = mdb.collection('users');
    await col.insertOne({ email: 'a@x.com', brokerAccounts: [
      { id: 'mo-a', broker: 'ALPACA_PAPER', accountNumber: 'PA-AAA', environment: 'PAPER' },
      { id: 'mo-demo', broker: 'ALPACA_PAPER', accountNumber: 'ACC-ALP-ABC123', environment: 'PAPER' },
      { id: 'mo-off', broker: 'ALPACA_PAPER', accountNumber: 'PA-OFF', environment: 'PAPER', isActive: false },
      { accountNumber: 'PA-NOID', broker: 'ALPACA_PAPER', environment: 'PAPER' },
    ] });
    await col.insertOne({ email: 'b@x.com', brokerAccounts: [{ id: 'mo-b', broker: 'ALPACA_PAPER', accountNumber: 'PA-BBB', environment: 'PAPER' }] });
    await new Promise((r) => setTimeout(r, 1200));
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (url: any, init: any) => realFetch(String(url).replace('https://dummyref.supabase.co/rest/v1', process.env.REAL_POSTGREST_URL!), init));
    DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://dummyref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: jwt, MONGODB_URI: process.env.REAL_MONGO_URI!, MONGODB_DATABASE: MODB }));
    ddm = DualDatabaseManager.getInstance();
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pgc?.end(); await mongo?.close(); });

  const get = (datastore: string, accountId: string, ownerRef = 'a@x.com') => ddm.getOwnedAccount({ ownerRef, datastore, accountId });

  it('P-01 cuenta propia PAPER activa en ambos almacenes (DTO de seis campos)', async () => {
    expect(await get('POSTGRES_SUPABASE', ids.a)).toEqual({ ok: true, account: { id: ids.a, broker: 'ALPACA', accountNumber: 'PA-AAA', environment: 'PAPER', isActive: true, datastore: 'POSTGRES_SUPABASE' } });
    expect(await get('MONGODB', 'mo-a')).toEqual({ ok: true, account: { id: 'mo-a', broker: 'ALPACA', accountNumber: 'PA-AAA', environment: 'PAPER', isActive: true, datastore: 'MONGODB' } });
  });
  it('P-02 cuenta de otro titular: ACCOUNT_NOT_OWNED', async () => {
    expect(await get('POSTGRES_SUPABASE', ids.b)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(await get('MONGODB', 'mo-b')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(await get('POSTGRES_SUPABASE', ids.a, 'A@x.com')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
  });
  it('P-03 el id de un almacén no resuelve en el otro; número de cuenta y Mongo sin id tampoco', async () => {
    expect(await get('MONGODB', ids.a)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(await get('POSTGRES_SUPABASE', 'mo-a')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(await get('POSTGRES_SUPABASE', 'PA-AAA')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(await get('MONGODB', 'PA-NOID')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
  });
  it('P-09 demo e inactiva: ACCOUNT_NOT_ELIGIBLE (en el almacén real, no solo en el doble)', async () => {
    expect(await get('POSTGRES_SUPABASE', ids.demo)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
    expect(await get('POSTGRES_SUPABASE', ids.off)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
    expect(await get('MONGODB', 'mo-demo')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
    expect(await get('MONGODB', 'mo-off')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
  });
});
