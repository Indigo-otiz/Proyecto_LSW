// Grupos C y E: journal de MongoDB contra un almacén LOCAL y DESECHABLE (scripts/verify-order-journal-local.sh).
// Se omiten (SKIP, no PASS) si el script no exporta los destinos.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import { MongoOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { runJournalContract } from './contractBattery.js';
import { OWNER_A, codeOf, makeIntent, scopeFor } from './helpers.js';
import { MONGO_URI, assertJournalSandbox, localEnabled, manifestMongo } from './localStores.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const COLL = 'orderIntents';

describe.skipIf(!localEnabled)('MongoDB (local desechable)', () => {
  let client: MongoClient;
  let db: Db;
  const dbName = assertDisposableName(`api_journal_${randomUUID().slice(0, 8).replace(/-/g, '')}`);
  const newPort = () => new MongoOrderJournal({ db, timeoutMs: 5000 });
  /** Instala en la base DESECHABLE exactamente lo que declara el manifiesto de `diario-ordenes` (solo en las pruebas). */
  const installManifest = async () => {
    await db.dropDatabase();
    const m = manifestMongo();
    await db.createCollection(m.name);
    for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true });
  };

  beforeAll(async () => {
    assertJournalSandbox();
    client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    db = client.db(dbName);
    await installManifest();
  });
  afterAll(async () => { if (db) await db.dropDatabase(); await client?.close(); });

  runJournalContract('MongoDB', async () => {
    await db.collection(COLL).deleteMany({});
    return { port: newPort(), reopen: () => newPort(), newAccountId: async () => randomUUID() };
  });

  describe('esquema y disponibilidad (OJP-12/14)', () => {
    it('P2: el índice único {clientOrderId:1} del manifiesto deja el almacén listo y ready() no escribe', async () => {
      await installManifest();
      const before = JSON.stringify([await db.listCollections().toArray(), await db.collection(COLL).indexes()]);
      expect(await newPort().ready()).toEqual({ ok: true, missing: [] });
      expect(JSON.stringify([await db.listCollections().toArray(), await db.collection(COLL).indexes()])).toBe(before);
    });

    it('N4: sin la colección no está listo y ready() no la crea', async () => {
      await db.dropDatabase();
      const r = await newPort().ready();
      expect(r).toMatchObject({ ok: false, reason: 'SCHEMA' });
      expect(r.missing).toContain(COLL);
      expect(await db.listCollections({ name: COLL }).toArray()).toHaveLength(0);
    });

    it('N3: solo el índice compuesto heredado de la migración histórica (fixture) no prueba unicidad global: no listo', async () => {
      await db.dropDatabase();
      // Fixture SOLO DE PRUEBAS del esquema heredado (D-8b): la colección con únicamente el índice compuesto único que creaba la migración histórica.
      await db.createCollection(COLL);
      await db.collection(COLL).createIndex({ brokerAccountId: 1, clientOrderId: 1 }, { name: 'idx_order_intents_client_order', unique: true });
      const idx = await db.collection(COLL).indexes();
      expect(idx.some((i) => JSON.stringify(i.key) === JSON.stringify({ brokerAccountId: 1, clientOrderId: 1 }) && i.unique)).toBe(true);
      const r = await newPort().ready();
      expect(r.ok).toBe(false); expect(r.reason).toBe('SCHEMA');
      expect(r.missing.join(' ')).toMatch(/índice único clientOrderId/);
    });

    it('el índice único se reconoce por su clave, no por su nombre', async () => {
      await db.dropDatabase();
      await db.createCollection(COLL);
      await db.collection(COLL).createIndex({ clientOrderId: 1 }, { name: 'otro_nombre_cualquiera', unique: true });
      expect((await newPort().ready()).ok).toBe(true);
    });

    it('un índice {clientOrderId:1} no único no es suficiente', async () => {
      await db.dropDatabase();
      await db.createCollection(COLL);
      await db.collection(COLL).createIndex({ clientOrderId: 1 }, { name: 'no_unico' });
      expect((await newPort().ready()).ok).toBe(false);
    });
  });

  describe('contrato del documento y fallos (OJP-05/06/11)', () => {
    beforeAll(async () => { await installManifest(); });

    it('un documento anterior sin revisión: la transición falla como contrato y no se modifica', async () => {
      await db.collection(COLL).deleteMany({});
      const intent = makeIntent(randomUUID());
      await db.collection(COLL).insertOne({ _id: intent.id as never, ...intent });
      const port = newPort();
      expect(await codeOf(port.transition(scopeFor(port), intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(port.getById(scopeFor(port), intent.id))).toBe('JOURNAL_CONTRACT');
      expect((await db.collection(COLL).findOne({ _id: intent.id as never }))?.status).toBe('CREATED');
    });

    it('un identificador de intención repetido con otro clientOrderId no se da por escrito', async () => {
      await db.collection(COLL).deleteMany({});
      const port = newPort();
      const a = makeIntent(randomUUID());
      await port.append(scopeFor(port), a);
      expect(await codeOf(port.append(scopeFor(port), { ...makeIntent(a.accountId), id: a.id }))).toBe('JOURNAL_UNAVAILABLE');
      expect(await db.collection(COLL).countDocuments({})).toBe(1);
    });

    it('un almacén que no responde es «no disponible» y no revela la dirección', async () => {
      const dead = new MongoClient('mongodb://127.0.0.1:1/?directConnection=true', { serverSelectionTimeoutMS: 400 });
      const port = new MongoOrderJournal({ db: dead.db('api_journal_muerto') });
      const e = await port.getById(scopeFor(port, OWNER_A), randomUUID()).catch((x) => x);
      expect(e.code).toBe('JOURNAL_UNAVAILABLE');
      expect(e.message).not.toMatch(/127\.0\.0\.1|mongodb:/);
      expect((await port.ready()).reason).toBe('UNAVAILABLE');
      await dead.close();
    });
  });
});
