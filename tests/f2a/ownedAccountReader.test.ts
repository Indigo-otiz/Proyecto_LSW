import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCredentialVault } from '../../projects/rest-api/options_api/src/security/credentialVault.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';

// Change v2-lector-cuenta-propia (OAR-01…OAR-08). Todo con dobles locales de PostgREST y de `mongodb`: sin red externa.
const KEY = 'synthetic-credential-encryption-key-0001';
const mongo = vi.hoisted(() => ({
  users: [] as Array<Record<string, any>>,
  creds: [] as Array<Record<string, any>>,
  connects: 0,
  ops: [] as string[],
  fail: null as null | 'connect' | 'findOne',
  unconfigured: false,
}));
vi.mock('mongodb', () => ({
  MongoClient: class {
    async connect() { mongo.connects++; if (mongo.fail === 'connect') throw new Error('mongodb://u:SECRET_PW@host down'); }
    db() {
      return {
        collection: (name: string) => ({
          async findOne(q: Record<string, any>) {
            mongo.ops.push(`${name}.findOne`);
            if (mongo.fail === 'findOne') throw new Error('boom SECRET_PW a@x.com');
            const rows = name === 'users' ? mongo.users : name === 'brokerCredentials' ? mongo.creds : [];
            return rows.find((r) => Object.entries(q).every(([k, v]) => r[k] === v)) ?? null;
          },
          async updateOne() { mongo.ops.push(`${name}.updateOne`); return {}; },
          async insertOne() { mongo.ops.push(`${name}.insertOne`); return {}; },
        }),
      };
    }
    async close() {}
  },
}));

type Row = Record<string, any>;
const pg = {
  users: [] as Row[],
  calls: [] as Array<{ method: string; url: string; signal: boolean }>,
  mode: 'ok' as 'ok' | '500' | 'throw' | 'timeout' | 'ignoreFilter' | 'badjson' | 'twoUsers',
  creds: [] as Row[],
};
const fetchMock = vi.fn(async (input: any, init: any = {}) => {
  const url = String(input); const method = init.method ?? 'GET';
  pg.calls.push({ method, url, signal: !!init.signal });
  if (pg.mode === 'throw') throw new Error('fetch failed https://x.supabase.co SECRET_PW');
  if (pg.mode === 'timeout') { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e; }
  if (pg.mode === '500') return new Response('boom SECRET_PW', { status: 500 });
  const q = new URL(url);
  if (q.pathname.endsWith('/f2a_users') && method === 'GET') {
    if (pg.mode === 'badjson') return new Response('{not json', { status: 200 });
    const email = q.searchParams.get('email')!.replace('eq.', '');
    let found = pg.users.filter((u) => u.email === email);
    if (pg.mode === 'ignoreFilter') found = pg.users.slice(0, 1);
    if (pg.mode === 'twoUsers') found = pg.users.slice(0, 2);
    return new Response(JSON.stringify(found.map((u) => ({ ...u }))), { status: 200 });
  }
  if (q.pathname.endsWith('/f2a_broker_credentials') && method === 'GET') {
    const id = q.searchParams.get('broker_account_id')!.replace('eq.', '');
    return new Response(JSON.stringify(pg.creds.filter((c) => c.broker_account_id === id)), { status: 200 });
  }
  return new Response('[]', { status: 404 });
});

const pgAcc = (o: Row = {}): Row => ({ id: 'acc-a', broker: 'ALPACA', account_number: 'PA-AAA', environment: 'PAPER', is_active: true, ...o });
const moAcc = (o: Row = {}): Row => ({ id: 'acc-a', broker: 'ALPACA_PAPER', accountNumber: 'PA-AAA', environment: 'PAPER', ...o });
const settings = (extra: Record<string, string> = {}, both = true) =>
  new RuntimeSettings({
    ...(both ? { SUPABASE_URL: 'https://synthetic.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_SERVICE_KEY', MONGODB_URI: 'mongodb://synthetic.invalid/x', MONGODB_DATABASE: 'x' } : {}),
    CREDENTIAL_ENCRYPTION_KEY: KEY, ...extra,
  });
function mgr(s: RuntimeSettings = settings()) {
  (DualDatabaseManager as any).instance = undefined;
  DualDatabaseManager.configure(s);
  return DualDatabaseManager.getInstance();
}
const PG = 'POSTGRES_SUPABASE' as const, MO = 'MONGODB' as const;
const get = (m: DualDatabaseManager, datastore: any, accountId: any = 'acc-a', ownerRef: any = 'a@x.com') => (m as any).getOwnedAccount({ ownerRef, datastore, accountId });
const ACCOUNT = (datastore: string) => ({ id: 'acc-a', broker: 'ALPACA', accountNumber: 'PA-AAA', environment: 'PAPER', isActive: true, datastore });
const seed = (accs: Row[] = [pgAcc()], moAccs: Row[] = [moAcc()]) => {
  pg.users = [{ id: 'u-a', email: 'a@x.com', f2a_broker_accounts: accs }, { id: 'u-b', email: 'b@x.com', f2a_broker_accounts: [pgAcc({ id: 'acc-b', account_number: 'PA-BBB' })] }];
  mongo.users = [{ email: 'a@x.com', brokerAccounts: moAccs }, { email: 'b@x.com', brokerAccounts: [moAcc({ id: 'acc-b', accountNumber: 'PA-BBB' })] }];
};
const mongoTouched = () => mongo.connects > 0 || mongo.ops.length > 0;
const writes = () => pg.calls.filter((c) => c.method !== 'GET').length + mongo.ops.filter((o) => /updateOne|insertOne/.test(o)).length;

beforeEach(() => {
  pg.users = []; pg.calls = []; pg.mode = 'ok'; pg.creds = [];
  mongo.users = []; mongo.creds = []; mongo.connects = 0; mongo.ops = []; mongo.fail = null;
  seed();
  vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('getOwnedAccount — titularidad, almacén y forma (OAR-01…OAR-05)', () => {
  it('P-01 cuenta propia PAPER activa: seis campos exactos y el mismo DTO en PostgreSQL y MongoDB', async () => {
    const a = await get(mgr(), PG); const b = await get(mgr(), MO);
    expect(a).toEqual({ ok: true, account: ACCOUNT(PG) });
    expect(b).toEqual({ ok: true, account: ACCOUNT(MO) });
    expect(Object.keys(a.account).sort()).toEqual(['accountNumber', 'broker', 'datastore', 'environment', 'id', 'isActive']);
    expect({ ...a.account, datastore: 'X' }).toEqual({ ...b.account, datastore: 'X' });
  });

  it('P-02 cuenta de otro titular: ACCOUNT_NOT_OWNED en ambos almacenes', async () => {
    for (const ds of [PG, MO]) expect(await get(mgr(), ds, 'acc-b')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
  });

  it('P-03 cuenta que solo existe en el otro almacén: NOT_OWNED y el otro almacén no se consulta', async () => {
    seed([], [moAcc()]);
    expect(await get(mgr(), PG)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(mongoTouched()).toBe(false);
    seed([pgAcc()], []); pg.calls = [];
    expect(await get(mgr(), MO)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    expect(pg.calls).toHaveLength(0);
  });

  it('P-04 almacén inválido: STORE_UNAVAILABLE sin tocar ningún almacén', async () => {
    for (const ds of [undefined, null, 'ALL', '', 'postgres', 42]) expect(await get(mgr(), ds)).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
    expect(pg.calls).toHaveLength(0); expect(mongoTouched()).toBe(false);
  });

  it('P-05 accountId = accountNumber: ACCOUNT_NOT_OWNED (solo por id exacto)', async () => {
    for (const ds of [PG, MO]) expect(await get(mgr(), ds, 'PA-AAA')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
  });

  it('P-05b Mongo: documento sin id propio (ausente, vacío o no cadena) no es direccionable por número ni por nada', async () => {
    for (const idv of [undefined, '', 7, null]) {
      seed([pgAcc()], [moAcc({ id: idv })]);
      expect(await get(mgr(), MO, 'PA-AAA')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
      expect(await get(mgr(), MO, 'acc-a')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    }
  });

  it('P-06 id duplicado en el usuario: ACCOUNT_NOT_ELIGIBLE', async () => {
    seed([pgAcc(), pgAcc({ account_number: 'PA-2' })], [moAcc(), moAcc({ accountNumber: 'PA-2' })]);
    for (const ds of [PG, MO]) expect(await get(mgr(), ds)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
  });

  it('P-07 el almacén devuelve un usuario de otro correo o más de uno: ACCOUNT_NOT_OWNED', async () => {
    pg.mode = 'ignoreFilter'; pg.users.reverse();
    expect(await get(mgr(), PG, 'acc-b')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    pg.mode = 'twoUsers'; pg.users = [{ id: 'u-a', email: 'a@x.com', f2a_broker_accounts: [pgAcc()] }, { id: 'u-a2', email: 'a@x.com', f2a_broker_accounts: [pgAcc()] }];
    expect(await get(mgr(), PG)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
  });

  it('P-08 correo con otra capitalización: ACCOUNT_NOT_OWNED (igualdad exacta)', async () => {
    for (const ds of [PG, MO]) expect(await get(mgr(), ds, 'acc-a', 'A@x.com')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
  });

  it('P-09 no elegible: demo, entorno ausente/LIVE, inactiva, broker desconocido', async () => {
    const pgBad: Row[] = [pgAcc({ account_number: 'ACC-ALP-ABC123' }), pgAcc({ environment: undefined }), pgAcc({ environment: 'LIVE' }), pgAcc({ is_active: false }), pgAcc({ is_active: undefined }), pgAcc({ is_active: 'true' }), pgAcc({ broker: 'BINANCE' })];
    for (const b of pgBad) { seed([b]); expect(await get(mgr(), PG), JSON.stringify(b)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' }); }
    const moBad: Row[] = [moAcc({ accountNumber: 'ACC-ALP-ABC123' }), moAcc({ environment: undefined }), moAcc({ environment: 'LIVE' }), moAcc({ isActive: false }), moAcc({ isActive: 'true' }), moAcc({ broker: 'BINANCE' })];
    for (const b of moBad) { seed([pgAcc()], [b]); expect(await get(mgr(), MO), JSON.stringify(b)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' }); }
  });

  it('P-09b Mongo: el modelo de la aplicación no guarda isActive (borrado físico), así que su ausencia es cuenta activa; brokers históricos se normalizan por tabla exacta', async () => {
    for (const [raw, norm] of [['ALPACA_PAPER', 'ALPACA'], ['ALPACA', 'ALPACA'], ['WEBULL_PAPER', 'WEBULL'], ['WEBULL', 'WEBULL'], ['IBKR_GATEWAY', 'IBKR'], ['IBKR', 'IBKR']]) {
      seed([pgAcc()], [moAcc({ broker: raw })]);
      expect(await get(mgr(), MO)).toMatchObject({ ok: true, account: { broker: norm, isActive: true } });
    }
    seed([pgAcc()], [moAcc({ broker: 'ALPACA_PAPER_X' })]);
    expect(await get(mgr(), MO)).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
  });

  it('P-10 caída del almacén: STORE_UNAVAILABLE (nunca NOT_OWNED), con tiempo acotado y sin respaldo en el otro almacén', async () => {
    for (const mode of ['500', 'throw', 'timeout', 'badjson'] as const) {
      pg.mode = mode; pg.calls = []; mongo.connects = 0; mongo.ops = [];
      expect(await get(mgr(), PG), mode).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
      expect(pg.calls.every((c) => c.signal), 'toda llamada PG lleva AbortSignal').toBe(true);
      expect(mongoTouched(), `sin respaldo (${mode})`).toBe(false);
    }
    pg.mode = 'ok'; pg.calls = [];
    for (const fail of ['connect', 'findOne'] as const) {
      mongo.fail = fail; expect(await get(mgr(), MO), fail).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
    }
    expect(pg.calls).toHaveLength(0);
    // sin configurar
    expect(await get(mgr(settings({}, false)), PG)).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
    expect(await get(mgr(settings({}, false)), MO)).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
  });

  it('P-11 el resultado no contiene credenciales, saldos, alias, userId ni _id en ningún nivel', async () => {
    seed([pgAcc({ alias: 'ALIAS_X', total_cash_cents: 999, user_id: 'u-a', encrypted_payload: 'SECRET_PW', secretKey: 'SEC' })], [moAcc({ alias: 'ALIAS_X', totalCashUSD: 999, _id: 'oid', userId: 'u-a', payload: 'SECRET_PW', apiKey: 'K', hasCredentials: true })]);
    for (const ds of [PG, MO]) {
      const text = JSON.stringify(await get(mgr(), ds));
      for (const bad of ['ALIAS_X', '999', 'SECRET_PW', 'SEC"', 'oid', 'u-a', 'apiKey', 'secret', 'payload', 'cash', 'alias', 'userId', '_id', 'hasCredentials']) expect(text.toLowerCase(), bad).not.toContain(bad.toLowerCase());
    }
  });

  it('P-13 entradas inválidas: ACCOUNT_NOT_OWNED sin acceso a ningún almacén', async () => {
    const bad: any[] = ['', '   ', undefined, null, 5, {}, 'x'.repeat(129), 'a\u0000b', 'a\nb'];
    for (const v of bad) for (const ds of [PG, MO]) {
      const m: any = mgr();
      expect(await m.getOwnedAccount({ ownerRef: 'a@x.com', datastore: ds, accountId: v }), `accountId ${String(v).slice(0, 8)}`).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
      expect(await m.getOwnedAccount({ ownerRef: v === 'x'.repeat(129) ? 'x'.repeat(321) : v, datastore: ds, accountId: 'acc-a' }), `ownerRef ${String(v).slice(0, 8)}`).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    }
    expect(pg.calls).toHaveLength(0); expect(mongoTouched()).toBe(false);
  });

  it('P-15 solo lectura: ninguna escritura en ningún almacén', async () => {
    for (const ds of [PG, MO]) { await get(mgr(), ds); await get(mgr(), ds, 'acc-b'); await get(mgr(), ds, 'PA-AAA'); }
    expect(writes()).toBe(0);
  });

  it('P-16 los registros de diagnóstico no contienen secretos, correo ni ids', async () => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => undefined));
    pg.mode = 'throw'; await get(mgr(), PG);
    pg.mode = '500'; await get(mgr(), PG);
    pg.mode = 'ok'; mongo.fail = 'findOne'; await get(mgr(), MO);
    mongo.fail = 'connect'; await get(mgr(), MO);
    const out = spies.flatMap((s) => s.mock.calls.flat().map(String)).join('\n');
    for (const bad of ['SECRET_PW', 'a@x.com', 'acc-a', 'supabase.co', 'mongodb://']) expect(out).not.toContain(bad);
  });

  it('P-17 Mongo: documentos sin id válido conviven con el de id exacto sin contar como duplicado', async () => {
    seed([pgAcc()], [moAcc({ id: undefined, accountNumber: 'PA-X' }), moAcc({ id: '' , accountNumber: 'PA-Y' }), moAcc()]);
    expect(await get(mgr(), MO)).toEqual({ ok: true, account: ACCOUNT(MO) });
  });
});

describe('getOwnedAccount — paridad con las credenciales (OAR-06) y no regresión (OAR-08)', () => {
  it('P-12 resolveAccountCredentials con el mismo titular, almacén e id resuelve la misma cuenta; ante rechazo ambos rechazan', async () => {
    const vault = createCredentialVault(KEY);
    pg.creds.push({ broker_account_id: 'acc-a', encrypted_payload: vault.seal({ apiKey: 'KEY_A', secretKey: 'SEC_A' }, 'acc-a'), status: 'ACTIVE' });
    mongo.creds.push({ accountId: 'acc-a', status: 'ACTIVE', payload: vault.seal({ apiKey: 'KEY_A', secretKey: 'SEC_A' }, 'acc-a') });
    for (const ds of [PG, MO]) {
      const m = mgr();
      const owned: any = await get(m, ds);
      const cred: any = await m.resolveAccountCredentials({ email: 'a@x.com', accountId: owned.account.id, datastore: ds });
      expect(cred).toMatchObject({ ok: true, accountId: owned.account.id, accountNumber: owned.account.accountNumber, credentials: { apiKey: 'KEY_A' } });
      const other: any = await get(m, ds, 'acc-b');
      expect(other.ok).toBe(false);
      expect(await m.resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-b', datastore: ds })).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    }
  });

  it('el resultado jamás incluye las credenciales aunque existan', async () => {
    const vault = createCredentialVault(KEY);
    pg.creds.push({ broker_account_id: 'acc-a', encrypted_payload: vault.seal({ apiKey: 'KEY_A', secretKey: 'SEC_A' }, 'acc-a'), status: 'ACTIVE' });
    expect(JSON.stringify(await get(mgr(), PG))).not.toMatch(/KEY_A|SEC_A/);
    expect(pg.calls.some((c) => c.url.includes('f2a_broker_credentials'))).toBe(false);
  });
});

describe('W-1: las credenciales de operación solo salen tras titularidad Y elegibilidad', () => {
  const vault = createCredentialVault(KEY);
  const sealed = () => vault.seal({ apiKey: 'KEY_A', secretKey: 'SEC_A' }, 'acc-a');
  const withCreds = () => { pg.creds = [{ broker_account_id: 'acc-a', encrypted_payload: sealed(), status: 'ACTIVE' }]; mongo.creds = [{ accountId: 'acc-a', status: 'ACTIVE', payload: sealed() }]; };
  const INELIGIBLE: Array<[string, Row, Row]> = [
    ['LIVE', pgAcc({ environment: 'LIVE' }), moAcc({ environment: 'LIVE' })],
    ['inactiva', pgAcc({ is_active: false }), moAcc({ isActive: false })],
    ['demo', pgAcc({ account_number: 'ACC-ALP-ABC123' }), moAcc({ accountNumber: 'ACC-ALP-ABC123' })],
    ['entorno ausente', pgAcc({ environment: undefined }), moAcc({ environment: undefined })],
  ];

  it('resolveAccountCredentials sigue sin comprobar elegibilidad (OAR-08: no cambia), pero la vía de operación rechaza LIVE, inactiva, demo y sin entorno sin tocar las credenciales', async () => {
    for (const [label, p, mo] of INELIGIBLE) {
      seed([p], [mo]); withCreds();
      for (const ds of [PG, MO]) {
        const m = mgr();
        expect(await m.resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: ds }), `directa ${label} ${ds}`).toMatchObject({ ok: true }); // por qué la vía directa NO sirve a operaciones
        pg.calls = []; mongo.ops = [];
        const r = await m.resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: ds });
        expect(r, `${label} ${ds}`).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
        expect(JSON.stringify(r)).not.toMatch(/KEY_A|SEC_A/);
        expect(pg.calls.some((c) => c.url.includes('f2a_broker_credentials')), `no se piden credenciales (${label} ${ds})`).toBe(false);
        expect(mongo.ops.includes('brokerCredentials.findOne'), `no se leen credenciales (${label} ${ds})`).toBe(false);
      }
    }
  });

  it('cuenta elegible: devuelve las credenciales de ESA cuenta; ajena → NOT_OWNED; almacén caído → STORE_UNAVAILABLE; id por número ya no resuelve', async () => {
    seed(); withCreds();
    for (const ds of [PG, MO]) {
      const m = mgr();
      expect(await m.resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: ds })).toMatchObject({ ok: true, accountId: 'acc-a', credentials: { apiKey: 'KEY_A' } });
      expect(await m.resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-b', datastore: ds })).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
      expect(await m.resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'PA-AAA', datastore: ds })).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    }
    pg.mode = '500';
    expect(await mgr().resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: PG })).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
    expect(await mgr().resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: 'ALL' as any })).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
  });

  it('W-3 colisión: otra cuenta propia NO elegible cuyo número coincide con el id validado y aparece antes no cede sus credenciales (PostgreSQL y MongoDB)', async () => {
    const vault = createCredentialVault(KEY);
    const seal = (k: string, id: string) => vault.seal({ apiKey: k, secretKey: 'S' }, id);
    // 'acc-live' es LIVE y su número es 'acc-a' (= id de la cuenta elegible); va primero para que una búsqueda id-o-número la devuelva.
    seed([pgAcc({ id: 'acc-live', environment: 'LIVE', account_number: 'acc-a' }), pgAcc()], [moAcc({ id: 'acc-live', environment: 'LIVE', accountNumber: 'acc-a' }), moAcc()]);
    pg.creds = [{ broker_account_id: 'acc-live', encrypted_payload: seal('KEY_LIVE', 'acc-live'), status: 'ACTIVE' }, { broker_account_id: 'acc-a', encrypted_payload: seal('KEY_A', 'acc-a'), status: 'ACTIVE' }];
    mongo.creds = [{ accountId: 'acc-live', status: 'ACTIVE', payload: seal('KEY_LIVE', 'acc-live') }, { accountId: 'acc-a', status: 'ACTIVE', payload: seal('KEY_A', 'acc-a') }];
    for (const ds of [PG, MO]) {
      const m = mgr();
      const direct = await m.resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: ds });
      expect(direct, `la vía directa conserva la ambigüedad histórica (${ds})`).toMatchObject({ ok: true, accountId: 'acc-live' });
      const r = await m.resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: ds });
      expect(r, ds).toMatchObject({ ok: true, accountId: 'acc-a', credentials: { apiKey: 'KEY_A' } });
      expect(JSON.stringify(r)).not.toMatch(/KEY_LIVE/);
      // y pedir la cuenta LIVE por su propio id sigue rechazada por elegibilidad
      expect(await m.resolveEligibleAccountCredentials({ email: 'a@x.com', accountId: 'acc-live', datastore: ds })).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    }
  });

  it('ningún consumidor de producción obtiene credenciales por la vía directa: solo el gestor (definición y la vía elegible) llama a resolveAccountCredentials', () => {
    const root = resolve(__dirname, '../../projects/rest-api/options_api/src');
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : f.endsWith('.ts') ? [f] : []; });
    const offenders = walk(root).filter((f) => /\.resolveAccountCredentials\(/.test(readFileSync(f, 'utf8')) && !f.endsWith('dualDatabaseManager.ts'))
      .filter((f) => !f.split(String.fromCharCode(92)).join('/').endsWith('services/brokers/accountVerificationService.ts')); // recibe la dependencia inyectada: el bootstrap le entrega la vía elegible
    expect(offenders).toEqual([]);
    const boot = readFileSync(join(root, 'bootstrapV2.ts'), 'utf8');
    expect(boot).not.toMatch(/getInstance\(\)\.resolveAccountCredentials\(/);
    expect((boot.match(/resolveEligibleAccountCredentials\(a\)/g) ?? []).length).toBe(3);
  });
});

describe('sugerencias de seguridad de bajo impacto', () => {
  it('S-1 los resultados de rechazo y de éxito no son compartidos ni mutables', async () => {
    const a: any = await get(mgr(), PG, 'acc-b');
    expect(Object.isFrozen(a)).toBe(true);
    try { a.reason = 'MUT'; } catch { /* modo estricto */ }
    expect(await get(mgr(), PG, 'acc-b')).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    const ok: any = await get(mgr(), PG);
    expect(Object.isFrozen(ok.account)).toBe(true);
  });
  it('S-2/S-3 número de cuenta sin forma válida o con prefijo reservado en minúsculas: ACCOUNT_NOT_ELIGIBLE', async () => {
    for (const n of ['   ', 'AB', 'x'.repeat(101), 'acc-alp-abc123', ' ACC-X']) {
      seed([pgAcc({ account_number: n })], [moAcc({ accountNumber: n })]);
      for (const ds of [PG, MO]) expect(await get(mgr(), ds), `${JSON.stringify(n)} ${ds}`).toEqual({ ok: false, reason: 'ACCOUNT_NOT_ELIGIBLE' });
    }
  });
});
