// P0 primer acceso sin cuenta (capa con PostgreSQL/PostgREST y MongoDB LOCALES y DESECHABLES, activos a la vez).
// SKIP, no PASS, sin el arnés: `bash scripts/verify-order-journal-local.sh tests/f2a/primerAccesoSinCuenta.local.test.ts`
// (el script ejecuta además tests/journal). Esquema = manifiestos del instalador (solo lectura); nada remoto, sin credenciales reales.
import { afterAll, beforeAll, beforeEach, describe, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import type pg from 'pg';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';
import { MONGO_URI, REST_URL, assertJournalSandbox, connectAdmin, localEnabled, manifestStatements, resetSchema } from '../journal/localStores.js';
import { escenarios, type Harness } from './primerAccesoEscenarios.js';

vi.setConfig({ testTimeout: 90000, hookTimeout: 60000 });
const BASE = 'https://localref.supabase.co';

describe.skipIf(!localEnabled)('P0 primer acceso sin cuenta — PostgreSQL/PostgREST y MongoDB locales desechables', () => {
  let admin: pg.Client; let client: MongoClient; let db: Db; let ddm: DualDatabaseManager; let n = 0;
  const dbName = assertDisposableName(`api_journal_p0_${randomUUID().slice(0, 8).replace(/-/g, '')}`);
  const log: string[] = [];
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    assertJournalSandbox();
    admin = await connectAdmin(); await resetSchema(admin, manifestStatements());
    client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 }); await client.connect(); db = client.db(dbName);
    await db.collection('users').createIndex({ email: 1 }, { unique: true, name: 'idx_users_email' });
    (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
    DualDatabaseManager.configure(new RuntimeSettings({
      SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: 'local-key', MONGODB_URI: MONGO_URI, MONGODB_DATABASE: dbName,
      ALPACA_API_KEY_ID: 'AK-SINTETICA', ALPACA_API_SECRET_KEY: 'SK-SINTETICA', // si el login las usara, se vería en el registro HTTP
    }));
    ddm = DualDatabaseManager.getInstance();
    (ddm as unknown as { mongoDb: unknown }).mongoDb = db;
  });
  afterAll(async () => { vi.unstubAllGlobals(); if (db) await db.dropDatabase(); await client?.close(); await admin?.end(); });
  beforeEach(() => {
    vi.stubGlobal('fetch', async (u: string | URL, init?: RequestInit) => {
      const url = String(u); log.push(`${(init?.method ?? 'GET').toUpperCase()} ${url}`);
      if (!url.startsWith(`${BASE}/`)) throw new Error(`salida de red no esperada en la prueba: ${url}`);
      // El PostgREST local usa rol anónimo sin JWT: se retiran las credenciales de la petición y se redirige al almacén local.
      const { apikey: _a, Authorization: _b, ...headers } = (init?.headers ?? {}) as Record<string, string>;
      return realFetch(url.replace(`${BASE}/rest/v1/`, `${REST_URL}/`), { ...init, headers });
    });
  });

  const harness: Harness = {
    ddm: () => ddm,
    newEmail: () => `p0-${++n}-${randomUUID().slice(0, 6)}@ficticio.test`,
    pgAccounts: async (email) => (await admin.query(
      'SELECT a.broker, a.account_number FROM f2a_broker_accounts a JOIN f2a_users u ON u.id = a.user_id WHERE u.email = $1 ORDER BY a.account_number', [email])).rows,
    mongoAccounts: async (email) => ((await db.collection('users').findOne({ email }))?.brokerAccounts ?? []) as never,
    pgHasUser: async (email) => (await admin.query('SELECT 1 FROM f2a_users WHERE email = $1', [email])).rowCount === 1,
    mongoHasUser: async (email) => (await db.collection('users').countDocuments({ email })) === 1,
    httpLog: () => [...log],
    resetLog: () => { log.length = 0; },
    addCredentialRecord: async (email, store, accountNumber) => {
      if (store === 'POSTGRES_SUPABASE') {
        await admin.query(`INSERT INTO f2a_broker_credentials (broker_account_id, encrypted_payload, key_id)
          SELECT a.id, 'x', 'k' FROM f2a_broker_accounts a JOIN f2a_users u ON u.id = a.user_id WHERE u.email = $1 AND a.account_number = $2`, [email, accountNumber]);
      } else {
        const acc = ((await db.collection('users').findOne({ email }))?.brokerAccounts ?? []).find((a: any) => a.accountNumber === accountNumber);
        await db.collection('brokerCredentials').insertOne({ accountId: acc.id, status: 'ACTIVE' });
      }
    },
    insertRaw: async (email, store, accountNumber, withCredentials) => {
      if (store === 'POSTGRES_SUPABASE') {
        const r = await admin.query(
          `INSERT INTO f2a_broker_accounts (user_id, broker, account_number, alias, environment, total_cash_cents)
           SELECT id, 'ALPACA', $2, 'Histórica', 'PAPER', 0 FROM f2a_users WHERE email = $1 RETURNING id`, [email, accountNumber]);
        if (withCredentials) await admin.query(`INSERT INTO f2a_broker_credentials (broker_account_id, encrypted_payload, key_id) VALUES ($1, 'x', 'k')`, [r.rows[0].id]);
      } else {
        await db.collection('users').updateOne({ email }, { $push: { brokerAccounts: { id: randomUUID(), broker: 'ALPACA_PAPER', accountNumber, alias: 'Histórica', environment: 'PAPER', totalCashUSD: 0, hasCredentials: withCredentials } } as never });
      }
    },
  };
  escenarios(harness);
});
