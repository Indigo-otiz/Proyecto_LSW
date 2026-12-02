// Aislamiento del libro entre PostgreSQL/PostgREST y MongoDB, ambos activos a la vez (scripts/verify-order-journal-local.sh). SKIP, no PASS, sin el script.
// Comprueba tráfico y contenido reales de los almacenes, no solo el comportamiento de los puertos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import type pg from 'pg';
import { MongoOrderJournal, PostgresOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { MongoLedger, PostgresLedger, createJournalIntentLookup, createLedgerRouter } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { makeIntent } from '../journal/helpers.js';
import { MONGO_URI, REST_URL, assertJournalSandbox, connectAdmin, localEnabled, manifestMongo, newPgAccount, resetSchema } from '../journal/localStores.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';
import { LEDGER_MONGO_COLLECTION, LEDGER_MONGO_INDEXES, LEDGER_TABLE, ledgerStatements } from './fixtures/ledgerSchema.js';
import { OWNER_A, codeOf, deposit, reserve, scopeFor } from './helpers.js';

vi.setConfig({ testTimeout: 90000, hookTimeout: 60000 });
const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify', 'create', 'createIndexes', 'drop', 'dropDatabase', 'dropIndexes']);
const HANDSHAKE = new Set(['hello', 'isMaster', 'ping']);

describe.skipIf(!localEnabled)('aislamiento del libro entre PostgreSQL y MongoDB, ambos activos', () => {
  let admin: pg.Client; let client: MongoClient; let db: Db;
  const dbName = assertDisposableName(`api_journal_${randomUUID().slice(0, 8).replace(/-/g, '')}`);
  const httpLog: string[] = []; const mongoLog: string[] = [];
  const recordingFetch = ((u: string | URL, init?: RequestInit) => { httpLog.push(`${init?.method ?? 'GET'} ${String(u).replace(REST_URL, '')}`); return fetch(u, init); }) as unknown as typeof fetch;
  let pgJournal: PostgresOrderJournal; let mgJournal: MongoOrderJournal; let pgLedger: PostgresLedger; let mgLedger: MongoLedger;
  const clear = () => { httpLog.length = 0; mongoLog.length = 0; };
  const router = () => createLedgerRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: pgLedger, MONGODB: mgLedger } });
  const principal = (datastore: 'POSTGRES_SUPABASE' | 'MONGODB', sid: string, email = OWNER_A) => ({ email, datastore, sid });
  const pgRows = async () => (await admin.query(`SELECT account_id, seq, movement_type, reference_id, amount_cents FROM ${LEDGER_TABLE} ORDER BY account_id, seq`)).rows;
  const mgDocs = () => db.collection(LEDGER_MONGO_COLLECTION).find({}).sort({ accountId: 1, seq: 1 }).toArray();
  const installMongo = async () => {
    await db.dropDatabase();
    const m = manifestMongo(); await db.createCollection(m.name);
    for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true });
    await db.createCollection(LEDGER_MONGO_COLLECTION);
    for (const i of LEDGER_MONGO_INDEXES) await db.collection(LEDGER_MONGO_COLLECTION).createIndex(i.key, { name: i.name, unique: true });
  };

  beforeAll(async () => {
    assertJournalSandbox();
    admin = await connectAdmin(); await resetSchema(admin, ledgerStatements(), LEDGER_TABLE);
    client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000, monitorCommands: true });
    client.on('commandStarted', (e) => { if (e.databaseName === dbName) mongoLog.push(e.commandName); });
    await client.connect(); db = client.db(dbName); await installMongo();
    pgJournal = new PostgresOrderJournal({ restBaseUrl: REST_URL, http: recordingFetch, timeoutMs: 8000 });
    mgJournal = new MongoOrderJournal({ db, timeoutMs: 8000 });
    pgLedger = new PostgresLedger({ restBaseUrl: REST_URL, http: recordingFetch, timeoutMs: 8000, intentLookup: createJournalIntentLookup(pgJournal) });
    mgLedger = new MongoLedger({ db, timeoutMs: 8000, intentLookup: createJournalIntentLookup(mgJournal) });
  });
  afterAll(async () => { if (db) await db.dropDatabase(); await client?.close(); await admin?.end(); });
  beforeEach(async () => { await admin.query(`TRUNCATE ${LEDGER_TABLE}, f2a_order_intents`); await db.collection(LEDGER_MONGO_COLLECTION).deleteMany({}); await db.collection('orderIntents').deleteMany({}); clear(); });

  it('la misma cuenta externa y las mismas claves en ambos almacenes: libros independientes, verificados fila a fila y documento a documento', async () => {
    const acc = await newPgAccount(admin); // el mismo identificador de cuenta existe en ambos almacenes
    const r = router();
    const pg = await r.portFor(principal('POSTGRES_SUPABASE', 'sid-pg')); const mg = await r.portFor(principal('MONGODB', 'sid-mg'));
    const same = deposit(acc, 1, { referenceId: 'dep-compartida' });
    expect((await pg.port.appendLedger(pg.scope, same)).outcome).toBe('NEW');
    expect((await mg.port.appendLedger(mg.scope, same)).outcome).toBe('NEW'); // misma clave, otro almacén: no hay conflicto
    await pg.port.appendLedger(pg.scope, deposit(acc, 2)); // solo PostgreSQL avanza
    expect((await pg.port.readLast(pg.scope, acc))?.seq).toBe(2);
    expect((await mg.port.readLast(mg.scope, acc))?.seq).toBe(1);
    expect((await pg.port.list(pg.scope, acc)).items).toHaveLength(2); expect((await mg.port.list(mg.scope, acc)).items).toHaveLength(1);
    expect((await pgRows()).map((x) => Number(x.seq))).toEqual([1, 2]);
    expect((await mgDocs()).map((d) => d.seq)).toEqual([1]);
  });

  it('sin réplica: las operaciones de un almacén no generan tráfico ni escrituras en el otro', async () => {
    const acc = await newPgAccount(admin); const r = router();
    const mg = await r.portFor(principal('MONGODB', 'sid-mg')); const pgBefore = JSON.stringify(await pgRows()); clear();
    await mg.port.appendLedger(mg.scope, deposit(acc, 1)); await mg.port.appendLedger(mg.scope, deposit(acc, 2)); await mg.port.readLast(mg.scope, acc); await mg.port.list(mg.scope, acc);
    expect(httpLog).toEqual([]); expect(JSON.stringify(await pgRows())).toBe(pgBefore);
    const pg = await r.portFor(principal('POSTGRES_SUPABASE', 'sid-pg')); const mgBefore = JSON.stringify(await mgDocs()); clear();
    await pg.port.appendLedger(pg.scope, deposit(acc, 1)); await pg.port.readLast(pg.scope, acc); await pg.port.list(pg.scope, acc);
    expect(mongoLog.filter((c) => !HANDSHAKE.has(c))).toEqual([]);
    expect(JSON.stringify(await mgDocs())).toBe(mgBefore);
  });

  it('ORDER_INTENT: una intención que existe SOLO en el otro almacén no sirve de procedencia', async () => {
    const acc = await newPgAccount(admin);
    const intentOnlyInMongo = (await mgJournal.append(scopeFor({ datastore: 'MONGODB' }), makeIntent(acc))).record.intent.id;
    const intentOnlyInPg = (await pgJournal.append(scopeFor({ datastore: 'POSTGRES_SUPABASE' }), makeIntent(acc))).record.intent.id;
    await pgLedger.appendLedger(scopeFor(pgLedger), deposit(acc, 1)); await mgLedger.appendLedger(scopeFor(mgLedger), deposit(acc, 1));
    clear();
    expect(await codeOf(pgLedger.appendLedger(scopeFor(pgLedger), reserve(acc, 2, intentOnlyInMongo)))).toBe('JOURNAL_CONTRACT');
    expect(await codeOf(mgLedger.appendLedger(scopeFor(mgLedger), reserve(acc, 2, intentOnlyInPg)))).toBe('JOURNAL_CONTRACT');
    expect((await pgLedger.appendLedger(scopeFor(pgLedger), reserve(acc, 2, intentOnlyInPg))).outcome).toBe('NEW');
    expect((await mgLedger.appendLedger(scopeFor(mgLedger), reserve(acc, 2, intentOnlyInMongo))).outcome).toBe('NEW');
  });

  it('la caída del almacén elegido no devuelve ni toca el otro (que sí tiene movimientos de la misma cuenta)', async () => {
    const acc = await newPgAccount(admin);
    await pgLedger.appendLedger(scopeFor(pgLedger), deposit(acc, 1));
    const dead = new MongoClient('mongodb://127.0.0.1:1/?directConnection=true', { serverSelectionTimeoutMS: 300 });
    const deadMongo = new MongoLedger({ db: dead.db(dbName), timeoutMs: 600 });
    const r = createLedgerRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: pgLedger, MONGODB: deadMongo } }); clear();
    expect(await codeOf(r.portFor(principal('MONGODB', 'sid-mg')))).toBe('JOURNAL_UNAVAILABLE');
    expect(await codeOf(deadMongo.readLast(scopeFor(deadMongo), acc))).toBe('JOURNAL_UNAVAILABLE');
    expect(httpLog).toEqual([]);
    await dead.close();

    await mgLedger.appendLedger(scopeFor(mgLedger), deposit(acc, 1));
    const deadPg = new PostgresLedger({ restBaseUrl: 'http://127.0.0.1:1', timeoutMs: 600 });
    const r2 = createLedgerRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: deadPg, MONGODB: mgLedger } }); clear();
    expect(await codeOf(r2.portFor(principal('POSTGRES_SUPABASE', 'sid-pg')))).toBe('JOURNAL_UNAVAILABLE');
    expect(await codeOf(deadPg.list(scopeFor(deadPg), acc))).toBe('JOURNAL_UNAVAILABLE');
    expect(mongoLog.filter((c) => !HANDSHAKE.has(c))).toEqual([]);
  });

  it('dos sesiones del mismo usuario, una por almacén y a la vez, no se mezclan; y el router con el almacén sin libro no crea ni usa el otro', async () => {
    const acc = await newPgAccount(admin); const r = router();
    const pg = await r.portFor(principal('POSTGRES_SUPABASE', 'a')); const mg = await r.portFor(principal('MONGODB', 'b'));
    // Concurrentes ENTRE almacenes; dentro de cada uno, en orden (un hueco de secuencia se rechaza por diseño).
    const run = async (p: typeof pg, tag: number) => { for (const n of [1, 2]) await p.port.appendLedger(p.scope, deposit(acc, n, { referenceId: `dep-${tag}-${n}` })); };
    await Promise.all([run(pg, 0), run(mg, 1)]);
    expect((await pg.port.list(pg.scope, acc)).items.map((e) => e.referenceId)).toEqual(['dep-0-1', 'dep-0-2']);
    expect((await mg.port.list(mg.scope, acc)).items.map((e) => e.referenceId)).toEqual(['dep-1-1', 'dep-1-2']);
    await db.dropDatabase(); clear();
    const fresh = new MongoLedger({ db, timeoutMs: 8000 });
    const r2 = createLedgerRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: pgLedger, MONGODB: fresh } });
    expect(await codeOf(r2.portFor(principal('MONGODB', 'c')))).toBe('JOURNAL_NOT_READY');
    expect(httpLog).toEqual([]);
    expect(mongoLog.filter((c) => WRITES.has(c))).toEqual([]);
    expect(await db.listCollections({ name: LEDGER_MONGO_COLLECTION }).toArray()).toHaveLength(0);
    await installMongo();
  });
});
