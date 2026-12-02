// Libro de MongoDB contra un almacén LOCAL y DESECHABLE (scripts/verify-order-journal-local.sh). SKIP, no PASS, sin el script.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import { MongoOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { MongoLedger, createJournalIntentLookup } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { makeIntent } from '../journal/helpers.js';
import { MONGO_URI, assertJournalSandbox, localEnabled, manifestMongo } from '../journal/localStores.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';
import { runLedgerContract } from './contractBattery.js';
import { LEDGER_MONGO_COLLECTION, LEDGER_MONGO_INDEXES } from './fixtures/ledgerSchema.js';
import { OWNER_A, codeOf, deposit, scopeFor, seed } from './helpers.js';

vi.setConfig({ testTimeout: 90000, hookTimeout: 60000 });

describe.skipIf(!localEnabled)('libro en MongoDB (local desechable)', () => {
  let client: MongoClient; let db: Db;
  const dbName = assertDisposableName(`api_journal_${randomUUID().slice(0, 8).replace(/-/g, '')}`);
  const journal = () => new MongoOrderJournal({ db, timeoutMs: 8000 });
  const ledger = (over: Partial<ConstructorParameters<typeof MongoLedger>[0]> = {}) => new MongoLedger({ db, timeoutMs: 8000, intentLookup: createJournalIntentLookup(journal()), ...over });
  /** Fixture: lo que declara el manifiesto del journal y los índices del libro. Solo en una base DESECHABLE. */
  const install = async () => {
    await db.dropDatabase();
    const m = manifestMongo(); await db.createCollection(m.name);
    for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true });
    await db.createCollection(LEDGER_MONGO_COLLECTION);
    for (const i of LEDGER_MONGO_INDEXES) await db.collection(LEDGER_MONGO_COLLECTION).createIndex(i.key, { name: i.name, unique: true });
  };
  beforeAll(async () => { assertJournalSandbox(); client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 }); await client.connect(); db = client.db(dbName); await install(); });
  afterAll(async () => { if (db) await db.dropDatabase(); await client?.close(); });

  runLedgerContract('MongoDB', async () => {
    await db.collection(LEDGER_MONGO_COLLECTION).deleteMany({}); await db.collection('orderIntents').deleteMany({});
    return {
      port: ledger(), reopen: () => ledger(), newAccountId: async () => randomUUID(),
      seedIntent: async (accountId, ownerRef = OWNER_A) => (await journal().append(scopeFor({ datastore: 'MONGODB' }, ownerRef), makeIntent(accountId, { ownerRef }))).record.intent.id,
    };
  });

  describe('estructura: nada se crea y todo falla cerrado', () => {
    const listed = async () => JSON.stringify((await db.listCollections().toArray()).map((c) => c.name).sort());
    it('sin la colección: ready() no listo; append, lecturas y list fallan como no listos y NO la crean (ni implícitamente)', async () => {
      await db.dropDatabase();
      const before = await listed(); const port = ledger(); const acc = randomUUID();
      expect(await port.ready()).toMatchObject({ ok: false, reason: 'SCHEMA' });
      expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(port.readLast(scopeFor(port), acc))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(port.list(scopeFor(port), acc))).toBe('JOURNAL_NOT_READY');
      expect(await listed()).toBe(before);
      await install();
    });
    it('con solo uno de los dos índices únicos: no listo y no escribe; el nombre del índice no importa, su clave sí', async () => {
      await db.dropDatabase(); await db.createCollection(LEDGER_MONGO_COLLECTION);
      await db.collection(LEDGER_MONGO_COLLECTION).createIndex({ accountId: 1, seq: 1 }, { name: 'otro_nombre', unique: true });
      const port = ledger(); const acc = randomUUID();
      const r = await port.ready();
      expect(r.ok).toBe(false); expect(r.missing.join(' ')).toMatch(/clave natural/); expect(r.missing.join(' ')).not.toMatch(/cuenta\+seq/);
      expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
      expect(await db.collection(LEDGER_MONGO_COLLECTION).countDocuments({})).toBe(0);
      await install();
    });
    it('W-1 (como el journal): si la colección desaparece entre la comprobación y el insert, NO se confirma, no repara ni borra, y se bloquea hasta restituir', async () => {
      await install();
      const racing = new Proxy(db, { get: (t, prop, rcv) => {
        if (prop !== 'collection') return Reflect.get(t, prop, rcv);
        return (name: string) => new Proxy(t.collection(name), { get: (c, p2, r2) => (p2 === 'insertOne'
          ? async (...a: unknown[]) => { await t.dropCollection(name); return (c.insertOne as (...x: unknown[]) => Promise<unknown>)(...a); }
          : Reflect.get(c, p2, r2)) });
      } }) as Db;
      const racy = new MongoLedger({ db: racing, timeoutMs: 8000 }); const acc = randomUUID();
      expect(await codeOf(racy.appendLedger(scopeFor(racy), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
      expect((await db.collection(LEDGER_MONGO_COLLECTION).indexes()).map((i) => i.name)).toEqual(['_id_']); // no crea índices
      expect(await db.collection(LEDGER_MONGO_COLLECTION).countDocuments({})).toBe(1); // no borra datos
      expect(await codeOf(racy.readLast(scopeFor(racy), acc))).toBe('JOURNAL_NOT_READY'); // bloqueado
      expect(await codeOf(ledger().appendLedger(scopeFor(racy), deposit(acc, 1, { referenceId: 'otra' })))).toBe('JOURNAL_NOT_READY');
      await install(); // un operador restituye la estructura
      expect((await ledger().appendLedger(scopeFor(racy), deposit(acc, 1))).outcome).toBe('NEW');
    });
    it('un almacén que no responde es «no disponible», saneado, y ready() lo indica', async () => {
      const dead = new MongoClient('mongodb://usuario:CLAVE@127.0.0.1:1/?directConnection=true', { serverSelectionTimeoutMS: 300 });
      const port = new MongoLedger({ db: dead.db('api_journal_muerto'), timeoutMs: 600 });
      const e = await port.readLast(scopeFor(port), randomUUID()).catch((x) => x);
      expect(e.code).toBe('JOURNAL_UNAVAILABLE'); expect(`${e.message}${e.stack}${JSON.stringify(e)}`).not.toMatch(/127[.]0[.]0[.]1|CLAVE|mongodb:/);
      expect((await port.ready()).reason).toBe('UNAVAILABLE');
      await dead.close();
    });
  });

  it('el reintento tras un choque de clave única del almacén se clasifica leyendo (misma secuencia, otro movimiento)', async () => {
    await install();
    const a = ledger(); const b = ledger(); const acc = randomUUID();
    await seed(a, scopeFor(a), acc, 1);
    const out = await Promise.all([a.appendLedger(scopeFor(a), deposit(acc, 2)), b.appendLedger(scopeFor(b), deposit(acc, 2))]);
    expect(out.map((o) => o.outcome).sort()).toEqual(['NEW', 'SEQ_CONFLICT']);
    expect(await db.collection(LEDGER_MONGO_COLLECTION).countDocuments({ accountId: acc })).toBe(2);
  });
});
