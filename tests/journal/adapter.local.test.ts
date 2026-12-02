// Grupo F contra almacenes LOCALES y DESECHABLES (scripts/verify-order-journal-local.sh); SKIP, no PASS, sin el script.
import { afterAll, beforeAll, describe, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import type pg from 'pg';
import { MongoOrderJournal, PostgresOrderJournal, createJournalOrderIntentRepository } from '../../projects/rest-api/options_api/src/journal/index.js';
import { runAdapterContract } from './adapterBattery.js';
import { OWNER_A } from './helpers.js';
import { MONGO_URI, REST_URL, assertJournalSandbox, connectAdmin, localEnabled, manifestMongo, manifestStatements, newPgAccount, resetSchema } from './localStores.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';

vi.setConfig({ testTimeout: 90000, hookTimeout: 60000 });

describe.skipIf(!localEnabled)('adaptador sobre PostgreSQL por PostgREST (local desechable)', () => {
  let admin: pg.Client;
  beforeAll(async () => { admin = await connectAdmin(); await resetSchema(admin, manifestStatements()); });
  afterAll(async () => { await admin?.end(); });
  runAdapterContract('PostgreSQL por PostgREST', async () => {
    await admin.query('TRUNCATE f2a_order_intents');
    return {
      repoFor: (ownerRef = OWNER_A) => createJournalOrderIntentRepository({ port: new PostgresOrderJournal({ restBaseUrl: REST_URL, timeoutMs: 8000 }), scope: { datastore: 'POSTGRES_SUPABASE', ownerRef, sid: 'sid-prueba' } }),
      newAccountId: () => newPgAccount(admin),
    };
  });
});

describe.skipIf(!localEnabled)('adaptador sobre MongoDB (local desechable)', () => {
  let client: MongoClient; let db: Db;
  const dbName = assertDisposableName(`api_journal_${randomUUID().slice(0, 8).replace(/-/g, '')}`);
  beforeAll(async () => {
    assertJournalSandbox();
    client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 }); await client.connect(); db = client.db(dbName);
    const m = manifestMongo(); await db.createCollection(m.name);
    for (const i of m.indexes) await db.collection(m.name).createIndex(i.key, { name: i.name, unique: i.unique === true });
  });
  afterAll(async () => { if (db) await db.dropDatabase(); await client?.close(); });
  runAdapterContract('MongoDB', async () => {
    await db.collection('orderIntents').deleteMany({});
    return {
      repoFor: (ownerRef = OWNER_A) => createJournalOrderIntentRepository({ port: new MongoOrderJournal({ db, timeoutMs: 8000 }), scope: { datastore: 'MONGODB', ownerRef, sid: 'sid-prueba' } }),
      newAccountId: async () => randomUUID(),
    };
  });
});
