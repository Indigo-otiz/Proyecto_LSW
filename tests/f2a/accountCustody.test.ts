import { describe, expect, it, vi, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { createCredentialVault, VaultError } from '../../projects/rest-api/options_api/src/security/credentialVault.js';
import { issueAccessToken, verifyAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { createCallerGuard } from '../../projects/rest-api/options_api/src/security/callerGuard.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { getRuntimeSettings, parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';

// Todo con dobles locales: ninguna prueba contacta brokers, Supabase ni MongoDB reales.
const KEY = 'synthetic-credential-encryption-key-0001';

describe('credentialVault (H-24)', () => {
  const vault = createCredentialVault(KEY);
  const secret = { apiKey: 'SYNTH_API_KEY', secretKey: 'SYNTH_SECRET' };

  it('cifra y descifra, y el texto cifrado no contiene el secreto ni es base64 plano', () => {
    const sealed = vault.seal(secret, 'acc-1');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('SYNTH');
    expect(Buffer.from(sealed, 'base64').toString('utf8')).not.toContain('SYNTH');
    expect(vault.open(sealed, 'acc-1')).toEqual({ secret, legacy: false });
  });

  it('un cifrado copiado a otra cuenta no abre (la cuenta es dato autenticado)', () => {
    const sealed = vault.seal(secret, 'acc-1');
    expect(() => vault.open(sealed, 'acc-2')).toThrow(VaultError);
  });

  it('otra clave no abre; sin clave no se puede guardar (falla cerrado)', () => {
    const sealed = vault.seal(secret, 'acc-1');
    expect(() => createCredentialVault('another-synthetic-key-9999').open(sealed, 'acc-1')).toThrow(VaultError);
    const none = createCredentialVault(undefined);
    expect(none.keyId).toBe('none');
    expect(() => none.seal(secret, 'acc-1')).toThrow('VAULT_KEY_MISSING');
  });

  it('lee el base64 heredado marcándolo legacy para migrarlo', () => {
    const legacy = Buffer.from(JSON.stringify(secret)).toString('base64');
    expect(vault.open(legacy, 'acc-1')).toEqual({ secret, legacy: true });
  });
});

describe('accessToken y callerGuard', () => {
  const k = 'synthetic-session-signing-key-001';
  it('emite y verifica; rechaza alteración, caducidad y otra clave', () => {
    const t = issueAccessToken('A@x.com', k, 60, 1_000_000);
    expect(verifyAccessToken(t, k, 1_000_000)).toEqual({ email: 'a@x.com', version: 'v1' });
    expect(verifyAccessToken(t, k, 1_000_000 + 61_000)).toBeNull();
    expect(verifyAccessToken(t, 'other-key-other-key-0001', 1_000_000)).toBeNull();
    const [v, , sig] = t.split('.');
    const forged = `${v}.${Buffer.from(JSON.stringify({ sub: 'b@x.com', exp: 9_999_999_999 })).toString('base64url')}.${sig}`;
    expect(verifyAccessToken(forged, k)).toBeNull();
  });

  const app = (key?: string) => {
    const a = express();
    a.use(express.json());
    a.get('/accounts', createCallerGuard(key), (_req, res) => res.json({ who: res.locals.callerEmail, verified: res.locals.callerVerified }));
    return a;
  };

  it('con clave: exige token y que el correo pedido sea el del token (dos usuarios)', async () => {
    const tokenA = issueAccessToken('a@x.com', k);
    const server = app(k);
    expect((await request(server).get('/accounts?email=a@x.com')).status).toBe(401);
    expect((await request(server).get('/accounts?email=a@x.com').set('Authorization', 'Bearer basura')).status).toBe(401);
    expect((await request(server).get('/accounts?email=b@x.com').set('Authorization', `Bearer ${tokenA}`)).status).toBe(403);
    const ok = await request(server).get('/accounts').set('Authorization', `Bearer ${tokenA}`);
    expect(ok.body).toEqual({ who: 'a@x.com', verified: true });
  });

  it('sin clave (entorno local controlado): conserva el modo anterior pero NO lo marca verificado', async () => {
    const res = await request(app()).get('/accounts?email=a@x.com');
    expect(res.body).toEqual({ who: 'a@x.com', verified: false });
    expect((await request(app()).get('/accounts')).status).toBe(400);
  });
});

// Supabase simulado en memoria con dos usuarios y una cuenta cada uno.
function fakeSupabase() {
  const users = [
    { id: 'u-a', email: 'a@x.com', global_user_id: 'g-a' },
    { id: 'u-b', email: 'b@x.com', global_user_id: 'g-b' },
  ];
  const accounts: any[] = [
    { id: 'acc-a', user_id: 'u-a', broker: 'ALPACA', account_number: 'PA-AAA' },
    { id: 'acc-b', user_id: 'u-b', broker: 'ALPACA', account_number: 'PA-BBB' },
  ];
  const credentials: any[] = [];
  const calls: Array<{ method: string; url: string }> = [];
  const fetchMock = vi.fn(async (input: any, init: any = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({ method, url });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const q = new URL(url);
    if (q.pathname.endsWith('/f2a_users') && method === 'GET') {
      const email = q.searchParams.get('email')!.replace('eq.', '');
      const u = users.find((x) => x.email === email);
      return json(u ? [{ ...u, f2a_broker_accounts: accounts.filter((a) => a.user_id === u.id) }] : []);
    }
    if (q.pathname.endsWith('/f2a_broker_accounts') && method === 'POST') { accounts.push(JSON.parse(init.body)); return json([JSON.parse(init.body)], 201); }
    if (q.pathname.endsWith('/f2a_broker_accounts') && method === 'DELETE') {
      const id = q.searchParams.get('id')?.replace('eq.', '');
      const uid = q.searchParams.get('user_id')?.replace('eq.', '');
      for (let i = accounts.length - 1; i >= 0; i--) if (accounts[i].id === id && accounts[i].user_id === uid) accounts.splice(i, 1);
      return json([]);
    }
    if (q.pathname.endsWith('/f2a_broker_credentials') && method === 'POST') { credentials.push(JSON.parse(init.body)); return json([], 201); }
    if (q.pathname.endsWith('/f2a_broker_credentials') && method === 'GET') {
      const id = q.searchParams.get('broker_account_id')!.replace('eq.', '');
      return json(credentials.filter((c) => c.broker_account_id === id));
    }
    if (q.pathname.endsWith('/f2a_broker_credentials') && method === 'PATCH') {
      const id = q.searchParams.get('broker_account_id')!.replace('eq.', '');
      Object.assign(credentials.find((c) => c.broker_account_id === id), JSON.parse(init.body));
      return json([]);
    }
    return json([], 404);
  });
  return { fetchMock, accounts, credentials, calls };
}

function manager(extra: Record<string, string> = {}) {
  DualDatabaseManager.configure(getRuntimeSettings(parseConfiguration({
    SUPABASE_URL: 'https://synthetic.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_SERVICE_KEY', ...extra,
  })));
  return DualDatabaseManager.getInstance();
}

describe('credenciales por cuenta y aislamiento entre usuarios (gestor con Supabase simulado)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('resuelve solo las credenciales de la cuenta del usuario autenticado', async () => {
    const fake = fakeSupabase();
    vi.stubGlobal('fetch', fake.fetchMock);
    const m = manager({ CREDENTIAL_ENCRYPTION_KEY: KEY });
    const vault = createCredentialVault(KEY);
    fake.credentials.push(
      { broker_account_id: 'acc-a', encrypted_payload: vault.seal({ apiKey: 'KEY_A', secretKey: 'SEC_A' }, 'acc-a'), status: 'ACTIVE' },
      { broker_account_id: 'acc-b', encrypted_payload: vault.seal({ apiKey: 'KEY_B', secretKey: 'SEC_B' }, 'acc-b'), status: 'ACTIVE' },
    );
    const a = await m.resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    expect(a).toMatchObject({ ok: true, accountId: 'acc-a', accountNumber: 'PA-AAA', credentials: { apiKey: 'KEY_A' } });
    // B no puede resolver la cuenta de A ni por id ni por número; y nunca recibe las llaves de A.
    for (const id of ['acc-a', 'PA-AAA']) {
      expect(await m.resolveAccountCredentials({ email: 'b@x.com', accountId: id, datastore: 'POSTGRES_SUPABASE' })).toEqual({ ok: false, reason: 'ACCOUNT_NOT_OWNED' });
    }
    expect(JSON.stringify(await m.resolveAccountCredentials({ email: 'b@x.com', accountId: 'acc-b', datastore: 'POSTGRES_SUPABASE' }))).not.toContain('KEY_A');
  });

  it('migra el base64 heredado a cifrado al leerlo, y sin clave no lo reescribe', async () => {
    const fake = fakeSupabase();
    vi.stubGlobal('fetch', fake.fetchMock);
    fake.credentials.push({ broker_account_id: 'acc-a', encrypted_payload: Buffer.from(JSON.stringify({ apiKey: 'OLD', secretKey: 'S' })).toString('base64'), status: 'ACTIVE' });
    const sinClave = await manager().resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    expect(sinClave).toMatchObject({ ok: true, credentials: { apiKey: 'OLD' } });
    expect(fake.credentials[0].encrypted_payload.startsWith('v1.')).toBe(false);
    await manager({ CREDENTIAL_ENCRYPTION_KEY: KEY }).resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    expect(fake.credentials[0].encrypted_payload.startsWith('v1.')).toBe(true);
    expect(fake.credentials[0].key_id).toMatch(/^v1-/);
  });

  it('una cuenta sin credenciales guardadas y un cifrado ilegible se reportan sin inventar nada', async () => {
    const fake = fakeSupabase();
    vi.stubGlobal('fetch', fake.fetchMock);
    const m = manager({ CREDENTIAL_ENCRYPTION_KEY: KEY });
    expect(await m.resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' })).toEqual({ ok: false, reason: 'CREDENTIALS_NOT_STORED' });
    fake.credentials.push({ broker_account_id: 'acc-a', encrypted_payload: 'v1.AAAA.AAAA.AAAA', status: 'ACTIVE' });
    expect(await m.resolveAccountCredentials({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' })).toEqual({ ok: false, reason: 'VAULT_UNAVAILABLE' });
  });

  it('alta con credenciales: se guardan cifradas; sin clave de custodia no se crea la cuenta', async () => {
    const fake = fakeSupabase();
    vi.stubGlobal('fetch', fake.fetchMock);
    const noKey = await manager().addBrokerAccount({ email: 'a@x.com', broker: 'ALPACA_PAPER', accountNumber: 'PA-NEW', apiKey: 'K', secretKey: 'S', datastore: 'POSTGRES_SUPABASE' } as any);
    expect(noKey.success).toBe(false);
    expect(fake.accounts.some((a) => a.account_number === 'PA-NEW')).toBe(false);
    expect(fake.credentials).toHaveLength(0);

    const ok = await manager({ CREDENTIAL_ENCRYPTION_KEY: KEY }).addBrokerAccount({ email: 'a@x.com', broker: 'ALPACA_PAPER', accountNumber: 'PA-NEW', apiKey: 'K', secretKey: 'S', datastore: 'POSTGRES_SUPABASE' } as any);
    expect(ok.success).toBe(true);
    expect(fake.credentials[0].encrypted_payload.startsWith('v1.')).toBe(true);
    expect(JSON.stringify(fake.credentials)).not.toContain('"K"');
  });

  it('borrar una cuenta solo afecta a su dueño (antes se borraba por id/número a ciegas)', async () => {
    const fake = fakeSupabase();
    vi.stubGlobal('fetch', fake.fetchMock);
    const m = manager();
    expect((await m.deleteBrokerAccount({ email: 'b@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' })).success).toBe(false);
    expect((await m.deleteBrokerAccount({ email: 'b@x.com', accountId: 'PA-AAA', datastore: 'POSTGRES_SUPABASE' })).success).toBe(false);
    expect(fake.accounts.map((a) => a.id)).toEqual(['acc-a', 'acc-b']);
    expect((await m.deleteBrokerAccount({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' })).success).toBe(true);
    expect(fake.accounts.map((a) => a.id)).toEqual(['acc-b']);
  });
});
