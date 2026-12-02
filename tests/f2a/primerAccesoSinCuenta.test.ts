// P0 primer acceso sin cuenta (capa con DOBLES; siempre se ejecuta). DOBLES locales de PostgREST y MongoDB: ninguna red,
// base ni broker reales. La capa con almacenes locales desechables está en primerAccesoSinCuenta.local.test.ts.
// Esto NO es un test de contrato real del backend contra las bases: eso lo hace la capa local (SKIP, no PASS, sin Docker).
import { afterEach, beforeAll, beforeEach, describe, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { escenarios, type Harness } from './primerAccesoEscenarios.js';

const BASE = 'https://doblesref.supabase.co/rest/v1';

function fakePostgrest() {
  const users: any[] = []; const accounts: any[] = []; const creds: any[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const handler = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url); const method = (init?.method ?? 'GET').toUpperCase();
    const table = u.pathname.split('/').pop()!; const prefer = String((init?.headers as Record<string, string> | undefined)?.Prefer ?? '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method === 'POST' && table === 'f2a_users') {
      let row = users.find((x) => x.email === body.email);
      if (!row) { row = { id: randomUUID(), ...body }; users.push(row); } else Object.assign(row, body);
      return json([row], 201);
    }
    if (method === 'POST' && table === 'f2a_broker_accounts') {
      const rows = Array.isArray(body) ? body : [body]; const made: any[] = [];
      for (const r of rows) {
        const dup = accounts.find((a) => a.broker === r.broker && a.account_number === r.account_number);
        if (dup) { if (prefer.includes('ignore-duplicates')) continue; return json({ code: '23505' }, 409); }
        const row = { id: r.id ?? randomUUID(), ...r }; accounts.push(row); made.push(row);
      }
      return prefer.includes('return=representation') ? json(made, 201) : new Response(null, { status: 201 });
    }
    if (method === 'POST' && table === 'f2a_broker_credentials') { creds.push(body); return new Response(null, { status: 201 }); }
    if (method === 'POST') return new Response(null, { status: 201 }); // f2a_sync_operations
    if (method === 'GET' && table === 'f2a_users') {
      const email = decodeURIComponent(u.searchParams.get('email')!.replace(/^eq\./, ''));
      const row = users.find((x) => x.email === email);
      return json(row ? [{ ...row, f2a_broker_accounts: accounts.filter((a) => a.user_id === row.id) }] : []);
    }
    if (method === 'GET' && table === 'f2a_broker_accounts' && u.searchParams.has('user_id')) {
      const uid = u.searchParams.get('user_id')!.replace(/^eq\./, ''); const like = u.searchParams.get('account_number')?.replace(/^like\./, '').replace('*', '');
      return json(accounts.filter((a) => a.user_id === uid && (!like || a.account_number.startsWith(like))).map((a) => ({ id: a.id, account_number: a.account_number })));
    }
    if (method === 'GET' && table === 'f2a_broker_credentials') {
      const ids = (u.searchParams.get('broker_account_id') ?? '').replace(/^in\.\(|\)$/g, '').split(',').map(decodeURIComponent);
      return json(creds.filter((c) => ids.includes(c.broker_account_id)).map((c) => ({ broker_account_id: c.broker_account_id })));
    }
    if (method === 'DELETE' && table === 'f2a_broker_accounts') {
      const ids = (u.searchParams.get('id') ?? '').replace(/^in\.\(|\)$/g, '').split(',').map(decodeURIComponent);
      for (let i = accounts.length - 1; i >= 0; i--) if (ids.includes(accounts[i].id)) accounts.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    if (method === 'GET' && table === 'f2a_broker_accounts') {
      const ref = /id\.eq\.([^,)]+)/.exec(u.searchParams.get('or') ?? '')?.[1];
      return json(accounts.filter((a) => a.id === ref || a.account_number === ref));
    }
    return json({ message: `no soportado: ${method} ${table}` }, 404);
  };
  return { users, accounts, creds, handler };
}

function fakeMongo() {
  const cols = new Map<string, any[]>();
  const docs = (n: string) => { if (!cols.has(n)) cols.set(n, []); return cols.get(n)!; };
  const matches = (d: any, f: any): boolean => Object.entries(f).every(([k, v]: [string, any]) => {
    if (k === '$or') return v.some((x: any) => matches(d, x));
    if (k === 'brokerAccounts.accountNumber') {
      const has = (d.brokerAccounts ?? []).some((a: any) => a.accountNumber === (v?.$ne ?? v));
      return v && typeof v === 'object' && '$ne' in v ? !has : has;
    }
    if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(d[k]);
    if (k === 'brokerAccounts.id') return (d.brokerAccounts ?? []).some((a: any) => a.id === v);
    return d[k] === v;
  });
  const db = {
    collection: (name: string) => ({
      findOne: async (f: any) => docs(name).find((d) => matches(d, f)) ?? null,
      find: (f: any) => ({ toArray: async () => docs(name).filter((d) => matches(d, f)) }),
      insertOne: async (d: any) => { docs(name).push({ _id: randomUUID(), ...d }); return {}; },
      updateOne: async (f: any, up: any, opts?: any) => {
        let d = docs(name).find((x) => matches(x, f));
        if (!d && opts?.upsert) { d = { _id: randomUUID(), email: f.email, ...(up.$setOnInsert ?? {}) }; docs(name).push(d); }
        if (!d) return { matchedCount: 0 };
        Object.assign(d, up.$set ?? {});
        for (const [k, v] of Object.entries(up.$pull ?? {}) as [string, any][]) {
          d[k] = (d[k] ?? []).filter((e: any) => !Object.entries(v).every(([ck, cv]: [string, any]) => cv.$in.includes(e[ck])));
        }
        for (const [k, v] of Object.entries(up.$push ?? {})) d[k] = [...(d[k] ?? []), structuredClone(v)];
        return { matchedCount: 1 };
      },
    }),
  };
  return { db, docs };
}

describe('P0 primer acceso sin cuenta — dobles de PostgREST y MongoDB', () => {
  const pg = fakePostgrest(); const mongo = fakeMongo();
  const log: string[] = [];
  let ddm: DualDatabaseManager; let n = 0;

  beforeAll(() => {
    (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
    DualDatabaseManager.configure(new RuntimeSettings({
      SUPABASE_URL: 'https://doblesref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', MONGODB_URI: 'mongodb://doble', MONGODB_DATABASE: 'doble',
      ALPACA_API_KEY_ID: 'AK-SINTETICA', ALPACA_API_SECRET_KEY: 'SK-SINTETICA', // si el login las usara, se vería en el registro HTTP
    }));
    ddm = DualDatabaseManager.getInstance();
    (ddm as unknown as { mongoDb: unknown }).mongoDb = mongo.db;
  });
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (u: string | URL, init?: RequestInit) => {
      const url = String(u); log.push(`${(init?.method ?? 'GET').toUpperCase()} ${url}`);
      if (url.startsWith(BASE)) return pg.handler(url, init);
      throw new Error(`salida de red no esperada en la prueba: ${url}`);
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const harness: Harness = {
    ddm: () => ddm,
    newEmail: () => `p0-${++n}-${randomUUID().slice(0, 6)}@ficticio.test`,
    pgAccounts: async (email) => { const u = pg.users.find((x) => x.email === email); return pg.accounts.filter((a) => a.user_id === u?.id); },
    mongoAccounts: async (email) => (mongo.docs('users').find((d) => d.email === email)?.brokerAccounts ?? []),
    pgHasUser: async (email) => pg.users.some((x) => x.email === email),
    mongoHasUser: async (email) => mongo.docs('users').some((d) => d.email === email),
    httpLog: () => [...log],
    resetLog: () => { log.length = 0; },
    addCredentialRecord: async (email, store, accountNumber) => {
      if (store === 'POSTGRES_SUPABASE') {
        const u = pg.users.find((x) => x.email === email); pg.creds.push({ broker_account_id: pg.accounts.find((a) => a.user_id === u.id && a.account_number === accountNumber).id });
      } else {
        const d = mongo.docs('users').find((x) => x.email === email); mongo.docs('brokerCredentials').push({ accountId: d.brokerAccounts.find((a: any) => a.accountNumber === accountNumber).id, status: 'ACTIVE' });
      }
    },
    insertRaw: async (email, store, accountNumber, withCredentials) => {
      if (store === 'POSTGRES_SUPABASE') {
        const u = pg.users.find((x) => x.email === email); const id = randomUUID();
        pg.accounts.push({ id, user_id: u.id, broker: 'ALPACA', account_number: accountNumber, alias: 'Histórica', environment: 'PAPER', total_cash_cents: 0 });
        if (withCredentials) pg.creds.push({ broker_account_id: id });
      } else {
        const d = mongo.docs('users').find((x) => x.email === email);
        d.brokerAccounts = [...(d.brokerAccounts ?? []), { id: randomUUID(), broker: 'ALPACA_PAPER', accountNumber, alias: 'Histórica', environment: 'PAPER', totalCashUSD: 0, hasCredentials: withCredentials }];
      }
    },
  };
  escenarios(harness);
});
