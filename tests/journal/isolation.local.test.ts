// Grupo G (5.1 y 5.2) contra PostgreSQL/PostgREST y MongoDB LOCALES y DESECHABLES, ACTIVOS A LA VEZ (scripts/verify-order-journal-local.sh).
// SKIP, no PASS, sin el script. Comprueba aislamiento en los almacenes reales, no solo en los puertos: tráfico, filas y documentos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import type pg from 'pg';
import { MongoOrderJournal, PostgresOrderJournal, createOrderJournalRouter, resolveOrderIntentRepository } from '../../projects/rest-api/options_api/src/journal/index.js';
import { OWNER_A, OWNER_B, codeOf, makeIntent, scopeFor } from './helpers.js';
import { MONGO_URI, REST_URL, assertJournalSandbox, connectAdmin, localEnabled, manifestMongo, manifestStatements, newPgAccount, resetSchema } from './localStores.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';

vi.setConfig({ testTimeout: 90000, hookTimeout: 60000 });
const DATA_COMMANDS = new Set(['insert', 'update', 'delete', 'find', 'findAndModify', 'aggregate', 'count', 'distinct', 'create', 'createIndexes', 'drop', 'dropDatabase', 'dropIndexes']);
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'create', 'createIndexes', 'drop', 'dropDatabase', 'dropIndexes']);

describe.skipIf(!localEnabled)('aislamiento entre PostgreSQL/PostgREST y MongoDB, ambos activos (G 5.1/5.2)', () => {
  let admin: pg.Client; let client: MongoClient; let db: Db;
  const dbName = assertDisposableName(`api_journal_${randomUUID().slice(0, 8).replace(/-/g, '')}`);
  const httpLog: string[] = []; const mongoLog: string[] = [];
  const recordingFetch = ((u: string | URL, init?: RequestInit) => { httpLog.push(`${init?.method ?? 'GET'} ${String(u).replace(REST_URL, '')}`); return fetch(u, init); }) as unknown as typeof fetch;
  let pgPort: PostgresOrderJournal; let mongoPort: MongoOrderJournal;
  const mongoData = () => mongoLog.filter((c) => DATA_COMMANDS.has(c));
  const principal = (datastore: 'POSTGRES_SUPABASE' | 'MONGODB', sid: string, email = OWNER_A) => ({ email, datastore, sid });
  const router = () => createOrderJournalRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: pgPort, MONGODB: mongoPort } });
  const mongoDocs = () => db.collection('orderIntents').find({}).sort({ _id: 1 }).toArray();
  const pgRows = async () => (await admin.query('SELECT id, client_order_id, status, revision, broker_order_id FROM f2a_order_intents ORDER BY id')).rows;
  const clearLogs = () => { httpLog.length = 0; mongoLog.length = 0; };

  beforeAll(async () => {
    assertJournalSandbox();
    admin = await connectAdmin(); await resetSchema(admin, manifestStatements());
    client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000, monitorCommands: true });
    client.on('commandStarted', (e) => { if (e.databaseName === dbName) mongoLog.push(e.commandName); });
    await client.connect(); db = client.db(dbName);
    const m = manifestMongo(); await db.createCollection(m.name);
    for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true });
    pgPort = new PostgresOrderJournal({ restBaseUrl: REST_URL, http: recordingFetch, timeoutMs: 8000 });
    mongoPort = new MongoOrderJournal({ db, timeoutMs: 8000 });
  });
  afterAll(async () => { if (db) await db.dropDatabase(); await client?.close(); await admin?.end(); });
  beforeEach(async () => { await admin.query('TRUNCATE f2a_order_intents'); await db.collection('orderIntents').deleteMany({}); clearLogs(); });

  describe('5.1: la misma cuenta externa asociada a ambos almacenes', () => {
    it('cada almacén conserva su propio journal: escritura, lectura, listado y recuperación estrictamente locales', async () => {
      const acc = await newPgAccount(admin); // la misma cuenta externa (mismo identificador) existe en ambos almacenes
      const r = router();
      const pgSess = await resolveOrderIntentRepository(r, principal('POSTGRES_SUPABASE', 'sid-pg'));
      const mgSess = await resolveOrderIntentRepository(r, principal('MONGODB', 'sid-mg')); // mismo usuario, otro almacén, otra sesión
      const shared = makeIntent(acc); // el mismo clientOrderId en ambos: el riesgo de doble envío de la decisión 2
      const pgView = await pgSess.repository.create({ ...shared });
      const mgView = await mgSess.repository.create({ ...shared, id: randomUUID() });
      expect(pgView.revision).toBe(1); expect(mgView.revision).toBe(1);

      // Se avanza SOLO el de PostgreSQL hasta ACCEPTED con su identificador de broker.
      const sub = await pgSess.repository.updateStatusIf(pgView.id, 'SUBMITTED', {}, { expectedRevision: 1, expectedStatus: 'CREATED' });
      const acp = await pgSess.repository.updateStatusIf(pgView.id, 'ACCEPTED', { brokerOrderId: 'BRK-SOLO-PG' }, { expectedRevision: sub.revision, expectedStatus: 'SUBMITTED' });
      expect(acp.revision).toBe(3);

      // Lecturas por cada almacén: ven solo lo suyo.
      expect(await pgSess.repository.findByClientOrderId(shared.clientOrderId)).toMatchObject({ id: pgView.id, status: 'ACCEPTED', brokerOrderId: 'BRK-SOLO-PG', revision: 3 });
      expect(await mgSess.repository.findByClientOrderId(shared.clientOrderId)).toMatchObject({ id: mgView.id, status: 'CREATED', brokerOrderId: null, revision: 1 });
      expect(await pgSess.repository.findIntentById(mgView.id)).toBeNull();
      expect(await mgSess.repository.findIntentById(pgView.id)).toBeNull();
      expect((await pgSess.repository.listByAccount(acc)).map((v) => v.id)).toEqual([pgView.id]);
      expect((await mgSess.repository.listByAccount(acc)).map((v) => v.id)).toEqual([mgView.id]);
      expect((await pgSess.repository.listUnresolved(acc)).map((v) => v.status)).toEqual(['ACCEPTED']);
      expect((await mgSess.repository.listUnresolved(acc)).map((v) => v.status)).toEqual(['CREATED']);

      // Verificación directa en los almacenes, sin pasar por el puerto: una fila y un documento, cada uno con lo suyo.
      expect(await pgRows()).toEqual([{ id: pgView.id, client_order_id: shared.clientOrderId, status: 'ACCEPTED', revision: '3', broker_order_id: 'BRK-SOLO-PG' }]);
      const docs = await mongoDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ id: mgView.id, status: 'CREATED', revision: 1, brokerOrderId: null });
    });

    it('sin réplica: las operaciones de un almacén no generan tráfico ni escrituras en el otro', async () => {
      const acc = await newPgAccount(admin);
      const r = router();
      const mg = await resolveOrderIntentRepository(r, principal('MONGODB', 'sid-mg'));
      const pgRowsBefore = JSON.stringify(await pgRows()); clearLogs();
      const v = await mg.repository.create(makeIntent(acc));
      await mg.repository.updateStatusIf(v.id, 'SUBMITTED', {}, { expectedRevision: 1, expectedStatus: 'CREATED' });
      await mg.repository.findIntentById(v.id); await mg.repository.listByAccount(acc); await mg.repository.listUnresolved(acc);
      expect(httpLog).toEqual([]); // ni la puerta de disponibilidad ni ninguna operación de MongoDB toca PostgREST
      expect(JSON.stringify(await pgRows())).toBe(pgRowsBefore);

      clearLogs();
      const pg = await resolveOrderIntentRepository(r, principal('POSTGRES_SUPABASE', 'sid-pg'));
      const mongoDocsBefore = JSON.stringify(await mongoDocs()); clearLogs();
      const pv = await pg.repository.create(makeIntent(acc));
      await pg.repository.updateStatusIf(pv.id, 'SUBMITTED', {}, { expectedRevision: 1, expectedStatus: 'CREATED' });
      await pg.repository.findIntentById(pv.id); await pg.repository.listByAccount(acc); await pg.repository.listUnresolved(acc);
      expect(mongoData().filter((c) => WRITE_COMMANDS.has(c))).toEqual([]); // el puerto de PostgreSQL no escribe en MongoDB
      expect(mongoLog.filter((c) => !['hello', 'isMaster', 'ping'].includes(c)).length).toBe(0);
      expect(JSON.stringify(await mongoDocs())).toBe(mongoDocsBefore);
    });

    it('OJP-03: lo que existe solo en el otro almacén no se encuentra, ni por identificador, ni por listado, ni como no resuelto', async () => {
      const acc = await newPgAccount(admin);
      const onlyPg = makeIntent(acc, { status: 'UNKNOWN' }); const onlyMg = makeIntent(acc, { status: 'SUBMITTED' });
      await pgPort.append(scopeFor(pgPort), onlyPg); await mongoPort.append(scopeFor(mongoPort), onlyMg);
      expect(await mongoPort.getByClientOrderId(scopeFor(mongoPort), onlyPg.clientOrderId)).toBeNull();
      expect(await pgPort.getByClientOrderId(scopeFor(pgPort), onlyMg.clientOrderId)).toBeNull();
      expect((await mongoPort.listUnresolved(scopeFor(mongoPort), acc)).map((x) => x.intent.id)).toEqual([onlyMg.id]);
      expect((await pgPort.listUnresolved(scopeFor(pgPort), acc)).map((x) => x.intent.id)).toEqual([onlyPg.id]);
    });

    it('dos sesiones del mismo usuario, una en cada almacén y a la vez, no se mezclan', async () => {
      const acc = await newPgAccount(admin);
      const r = router();
      const [pg, mg] = await Promise.all([resolveOrderIntentRepository(r, principal('POSTGRES_SUPABASE', 'sid-1')), resolveOrderIntentRepository(r, principal('MONGODB', 'sid-2'))]);
      const ids = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? pg : mg).repository.create(makeIntent(acc)).then((v) => v.id)));
      expect((await pgRows()).map((x) => x.id).sort()).toEqual([ids[0], ids[2], ids[4]].sort());
      expect((await mongoDocs()).map((x) => x.id).sort()).toEqual([ids[1], ids[3], ids[5]].sort());
    });

    it('la caída del almacén elegido no devuelve lo del otro ni lo toca (el otro SÍ tiene intenciones de la misma cuenta)', async () => {
      const acc = await newPgAccount(admin);
      await pgPort.append(scopeFor(pgPort), makeIntent(acc, { status: 'ACCEPTED', brokerOrderId: 'B-1' }));
      const dead = new MongoClient('mongodb://127.0.0.1:1/?directConnection=true', { serverSelectionTimeoutMS: 300 });
      const deadMongo = new MongoOrderJournal({ db: dead.db(dbName), timeoutMs: 600 });
      const r = createOrderJournalRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: pgPort, MONGODB: deadMongo } });
      clearLogs();
      expect(await codeOf(r.portFor(principal('MONGODB', 'sid-mg')))).toBe('JOURNAL_UNAVAILABLE');
      expect(await codeOf(deadMongo.listUnresolved(scopeFor(deadMongo), acc))).toBe('JOURNAL_UNAVAILABLE');
      expect(await codeOf(deadMongo.getByClientOrderId(scopeFor(deadMongo), 'ord-lo-que-sea'))).toBe('JOURNAL_UNAVAILABLE');
      expect(httpLog).toEqual([]); // ningún intento de leer PostgreSQL como sustituto
      await dead.close();

      const deadPg = new PostgresOrderJournal({ restBaseUrl: 'http://127.0.0.1:1', timeoutMs: 600 });
      await mongoPort.append(scopeFor(mongoPort), makeIntent(acc, { status: 'UNKNOWN' }));
      const r2 = createOrderJournalRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: deadPg, MONGODB: mongoPort } });
      clearLogs();
      expect(await codeOf(r2.portFor(principal('POSTGRES_SUPABASE', 'sid-pg')))).toBe('JOURNAL_UNAVAILABLE');
      expect(await codeOf(deadPg.listByAccount(scopeFor(deadPg), acc))).toBe('JOURNAL_UNAVAILABLE');
      expect(mongoLog.filter((c) => !['hello', 'isMaster', 'ping'].includes(c))).toEqual([]);
    });

    it('un dueño ajeno en el mismo almacén no ve ni conflicta con datos del otro dueño (opaco)', async () => {
      const acc = await newPgAccount(admin);
      const mine = makeIntent(acc);
      await pgPort.append(scopeFor(pgPort), mine);
      expect(await pgPort.getById(scopeFor(pgPort, OWNER_B), mine.id)).toBeNull();
      const e = await pgPort.append(scopeFor(pgPort, OWNER_B), { ...mine, id: randomUUID(), ownerRef: OWNER_B }).catch((x) => x);
      expect(e.code).toBe('JOURNAL_CONFLICT');
      expect(`${e.message}${JSON.stringify(e)}`).not.toContain(OWNER_A);
    });
  });

  describe('5.2: objetos ausentes no se crean, ni por ready() ni por las operaciones', () => {
    const mongoObjects = async () => JSON.stringify([(await db.listCollections().toArray()).map((c) => c.name).sort(), await db.collection('orderIntents').indexes().catch(() => null)]);

    it('ready() sobre MongoDB sin colección solo lee: ninguna orden de escritura ni creación', async () => {
      await db.dropDatabase(); clearLogs();
      const r = await mongoPort.ready();
      expect(r).toMatchObject({ ok: false, reason: 'SCHEMA' });
      expect(mongoLog.filter((c) => WRITE_COMMANDS.has(c))).toEqual([]);
      expect(await db.listCollections({ name: 'orderIntents' }).toArray()).toHaveLength(0);
    });

    it('append sobre MongoDB sin colección falla como no listo y NO crea la colección (ni implícitamente)', async () => {
      await db.dropDatabase(); clearLogs();
      const before = await mongoObjects();
      expect(await codeOf(mongoPort.append(scopeFor(mongoPort), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
      expect(mongoLog.filter((c) => WRITE_COMMANDS.has(c))).toEqual([]);
      expect(await mongoObjects()).toBe(before);
      expect(await db.listCollections({ name: 'orderIntents' }).toArray()).toHaveLength(0);
    });

    it('append sobre una colección sin el índice único de clientOrderId no escribe (no habría unicidad global)', async () => {
      await db.dropDatabase(); await db.createCollection('orderIntents'); clearLogs();
      expect(await codeOf(mongoPort.append(scopeFor(mongoPort), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
      expect(await db.collection('orderIntents').countDocuments({})).toBe(0);
      expect(mongoLog.filter((c) => WRITE_COMMANDS.has(c))).toEqual([]);
    });

    it('las lecturas sobre una colección ausente fallan como no listo: no se confunden con «sin resultados» (OJP-03)', async () => {
      await db.dropDatabase();
      const fresh = new MongoOrderJournal({ db, timeoutMs: 8000 }); // sin verificación previa memorizada
      for (const op of [() => fresh.getById(scopeFor(fresh), randomUUID()), () => fresh.listUnresolved(scopeFor(fresh)), () => fresh.listByAccount(scopeFor(fresh), randomUUID()), () => fresh.getByClientOrderId(scopeFor(fresh), 'ord-xxxxxxxx')]) {
        expect(await codeOf(op())).toBe('JOURNAL_NOT_READY');
      }
      expect(await db.listCollections({ name: 'orderIntents' }).toArray()).toHaveLength(0);
    });

    it('sobre PostgreSQL sin tabla: ready() y todas las operaciones fallan como no listo y no crean nada', async () => {
      await resetSchema(admin, ['CREATE TABLE f2a_ajena (id int)']);
      const tables = async () => (await admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1`)).rows.map((x) => x.table_name);
      const before = await tables(); clearLogs();
      expect(await pgPort.ready()).toMatchObject({ ok: false, reason: 'SCHEMA' });
      expect(await codeOf(pgPort.append(scopeFor(pgPort), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(pgPort.getById(scopeFor(pgPort), randomUUID()))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(pgPort.listUnresolved(scopeFor(pgPort)))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(pgPort.transition(scopeFor(pgPort), randomUUID(), { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_NOT_READY');
      expect(await tables()).toEqual(before);
      expect(httpLog.every((h) => /^(GET|POST|PATCH) /.test(h))).toBe(true);
      await resetSchema(admin, manifestStatements());
    });

    it('W-1: si la colección desaparece entre la comprobación y el insertOne, el append NO declara éxito, no repara ni borra y bloquea hasta que ready() la confirme', async () => {
      const m = manifestMongo();
      const install = async () => { await db.dropDatabase(); await db.createCollection(m.name); for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true }); };
      await install();
      // Carrera: un tercero elimina la colección justo antes de la escritura (el controlador la recrea de forma implícita, sin índice único).
      const racing = new Proxy(db, { get: (t, prop, rcv) => {
        if (prop !== 'collection') return Reflect.get(t, prop, rcv);
        return (name: string) => new Proxy(t.collection(name), { get: (c, p2, r2) => (p2 === 'insertOne'
          ? async (...a: unknown[]) => { await t.dropCollection(name); return (c.insertOne as (...x: unknown[]) => Promise<unknown>)(...a); }
          : Reflect.get(c, p2, r2)) });
      } }) as Db;
      const racy = new MongoOrderJournal({ db: racing, timeoutMs: 8000 });
      const intent = makeIntent(randomUUID()); clearLogs();
      expect(await codeOf(racy.append(scopeFor(racy), intent))).toBe('JOURNAL_NOT_READY'); // detecta que la estructura se perdió
      expect(mongoLog.filter((c) => ['createIndexes', 'delete', 'dropIndexes'].includes(c))).toEqual([]); // no repara ni borra
      expect((await db.collection('orderIntents').indexes()).map((i) => i.name)).toEqual(['_id_']); // no crea el índice
      expect(await db.collection('orderIntents').countDocuments({})).toBe(1); // no borra datos (el operador debe limpiar)
      // Bloqueado: toda operación vuelve a comprobar la estructura y falla mientras falte el índice único global.
      expect(await codeOf(racy.getById(scopeFor(racy), intent.id))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(mongoPort.append(scopeFor(mongoPort), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
      expect(await mongoPort.ready()).toMatchObject({ ok: false, reason: 'SCHEMA' });
      // Un operador restituye el esquema declarado: el puerto se desbloquea solo.
      await install();
      expect(await mongoPort.ready()).toEqual({ ok: true, missing: [] });
      expect((await mongoPort.append(scopeFor(mongoPort), makeIntent(randomUUID()))).existing).toBe(false);
    });

    it('el router con el almacén sin el diario: JOURNAL_NOT_READY sin crear objetos y sin usar el otro (OJP-14)', async () => {
      await db.dropDatabase(); clearLogs();
      const r = router();
      expect(await codeOf(r.portFor(principal('MONGODB', 'sid-mg')))).toBe('JOURNAL_NOT_READY');
      expect(httpLog).toEqual([]);
      expect(await db.listCollections({ name: 'orderIntents' }).toArray()).toHaveLength(0);
      const m = manifestMongo(); await db.createCollection(m.name);
      for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true });
    });
  });
});
