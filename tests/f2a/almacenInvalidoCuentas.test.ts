// Rutas de cuentas: un `datastore` desconocido se rechaza ANTES de cualquier lectura o escritura y nunca cae en MongoDB
// (ni en PostgreSQL). Dos capas: (1) router + controlador reales con servicio espía; (2) router + servicio + DualDatabaseManager
// REALES sobre dobles que cuentan cada acceso a PostgREST (fetch) y a MongoDB. Sesiones v1 y v2. Sin red, bases ni brokers reales.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { BilateralAuthController } from '../../projects/rest-api/options_api/src/controllers/f2a/bilateralAuthController.js';
import { AccountVerificationController } from '../../projects/rest-api/options_api/src/controllers/f2a/accountVerificationController.js';
import { createAuthRouter } from '../../projects/rest-api/options_api/src/routes/f2a/authRouter.js';
import { BilateralAuthService } from '../../projects/rest-api/options_api/src/services/f2a/bilateralAuthService.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { resolveRequestedDatastore, issueAccessToken, issueAccessTokenV2 } from '../../projects/rest-api/options_api/src/security/accessToken.js';

const KEY = 'synthetic-session-signing-key-001';
const EMAIL = 'a@x.com';
const v1 = { Authorization: `Bearer ${issueAccessToken(EMAIL, KEY)}` };
const v2 = (ds: 'MONGODB' | 'POSTGRES_SUPABASE') => ({ Authorization: `Bearer ${issueAccessTokenV2(EMAIL, ds, KEY)}` });
// Los clientes HTTP recortan los espacios finales de un encabezado: "POSTGRES_SUPABASE " se prueba solo en el helper.
const INVALID = ['REDIS', 'mongodb', 'postgres_supabase', 'MONGODB;DROP', 'null', '[object Object]'];

type Call = (app: express.Express, auth: Record<string, string>, ds: string) => request.Test;
const ROUTES: Array<[string, Call]> = [
  ['GET /accounts', (a, h, ds) => request(a).get('/auth/accounts').query({ email: EMAIL }).set(h).set('x-datastore-mode', ds)],
  ['POST /accounts', (a, h, ds) => request(a).post('/auth/accounts').set(h).set('x-datastore-mode', ds).send({ email: EMAIL, broker: 'ALPACA', accountNumber: 'PA-1' })],
  ['POST /accounts (datastore en el cuerpo)', (a, h, ds) => request(a).post('/auth/accounts').set(h).send({ email: EMAIL, broker: 'ALPACA', accountNumber: 'PA-1', datastore: ds })],
  ['DELETE /accounts/:id', (a, h, ds) => request(a).delete('/auth/accounts/acc-1').query({ email: EMAIL }).set(h).set('x-datastore-mode', ds)],
  ['POST /accounts/clear-defaults', (a, h, ds) => request(a).post('/auth/accounts/clear-defaults').set(h).set('x-datastore-mode', ds).send({ email: EMAIL })],
  ['POST /seed-demo-accounts', (a, h, ds) => request(a).post('/auth/seed-demo-accounts').set(h).set('x-datastore-mode', ds).send({ email: EMAIL })],
  ['POST /accounts/:id/verify', (a, h, ds) => request(a).post('/auth/accounts/acc-1/verify').set(h).set('x-datastore-mode', ds).send({})],
  ['GET /accounts/:id/verification', (a, h, ds) => request(a).get('/auth/accounts/acc-1/verification').set(h).set('x-datastore-mode', ds)],
];

describe('resolveRequestedDatastore', () => {
  it('encabezado > cuerpo > predeterminado; presente e inválido en cualquiera ⇒ null', () => {
    expect(resolveRequestedDatastore(undefined)).toBe('POSTGRES_SUPABASE');
    expect(resolveRequestedDatastore('')).toBe('POSTGRES_SUPABASE');
    expect(resolveRequestedDatastore('MONGODB')).toBe('MONGODB');
    expect(resolveRequestedDatastore(undefined, 'MONGODB')).toBe('MONGODB');
    expect(resolveRequestedDatastore('POSTGRES_SUPABASE', 'MONGODB')).toBe('POSTGRES_SUPABASE');
    for (const bad of [...INVALID, 'POSTGRES_SUPABASE ', ['MONGODB'], 0, {}]) { expect(resolveRequestedDatastore(bad)).toBeNull(); expect(resolveRequestedDatastore(undefined, bad)).toBeNull(); }
    expect(resolveRequestedDatastore('MONGODB', 'REDIS')).toBeNull();
  });
});

describe('capa 1 — router y controladores reales, servicio espía', () => {
  const spies = () => ({
    getUserBrokerAccounts: vi.fn(async () => []), addBrokerAccount: vi.fn(async () => ({ success: true, message: 'ok' })),
    clearDefaultBrokerAccounts: vi.fn(async () => ({ success: true, message: 'ok' })), seedDemoBrokerAccounts: vi.fn(async () => ({ success: true, accounts: [], message: 'ok' })),
    deleteBrokerAccount: vi.fn(async () => ({ success: true, message: 'ok' })),
  });
  const verification = () => ({ verify: vi.fn(async () => ({ status: 'FAILED', reasonCode: 'X' })), last: vi.fn(async () => null) });
  function app() {
    const service = spies(); const ver = verification();
    const a = express(); a.use(express.json());
    a.use('/auth', createAuthRouter(new BilateralAuthController(service as never, KEY), KEY, new AccountVerificationController(ver as never)));
    return { a, service, ver };
  }
  const touched = (s: ReturnType<typeof app>) => [...Object.values(s.service), ...Object.values(s.ver)].reduce((n, f) => n + (f as ReturnType<typeof vi.fn>).mock.calls.length, 0);

  describe.each(ROUTES)('%s', (_n, call) => {
    it.each(INVALID)('sesión v1 + datastore %j ⇒ 400 y 0 invocaciones', async (bad) => {
      const s = app(); const r = await call(s.a, v1, bad);
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(touched(s)).toBe(0);
    });
    it.each(['REDIS', 'mongodb'])('sesión v2 + datastore %j ⇒ rechazo (400/409) y 0 invocaciones', async (bad) => {
      const s = app(); const r = await call(s.a, v2('MONGODB'), bad);
      expect([400, 409]).toContain(r.status);
      expect(touched(s)).toBe(0);
    });
  });

  it('valores válidos siguen llegando al servicio y se respeta el almacén pedido', async () => {
    for (const ds of ['POSTGRES_SUPABASE', 'MONGODB'] as const) {
      const s = app(); const r = await ROUTES[0]![1](s.a, v1, ds);
      expect(r.status).toBe(200); expect(s.service.getUserBrokerAccounts).toHaveBeenCalledWith(EMAIL, ds);
      const d = app(); expect((await ROUTES[3]![1](d.a, v1, ds)).status).toBe(200);
      expect(d.service.deleteBrokerAccount).toHaveBeenCalledWith({ email: EMAIL, accountId: 'acc-1', datastore: ds });
    }
    const t = app(); expect((await request(t.a).get('/auth/accounts').query({ email: EMAIL }).set(v1)).status).toBe(200); // sin encabezado ⇒ predeterminado
    expect(t.service.getUserBrokerAccounts).toHaveBeenCalledWith(EMAIL, 'POSTGRES_SUPABASE');
    const m = app(); await request(m.a).get('/auth/accounts').query({ email: EMAIL }).set(v2('MONGODB'));   // v2: manda el ds firmado
    expect(m.service.getUserBrokerAccounts).toHaveBeenCalledWith(EMAIL, 'MONGODB');
  });
});

describe('capa 2 — router + servicio + DualDatabaseManager reales sobre dobles que cuentan todo acceso', () => {
  let ddm: DualDatabaseManager; let fetchCalls: string[]; let mongoCalls: number;
  const mongoDouble = { collection: () => { mongoCalls++; return { findOne: async () => null, updateOne: async () => ({}), insertOne: async () => ({}), find: () => ({ toArray: async () => [] }), deleteMany: async () => ({}) }; } };
  beforeAll(() => {
    (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
    DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://doblesref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', MONGODB_URI: 'mongodb://doble', MONGODB_DATABASE: 'doble' }));
    ddm = DualDatabaseManager.getInstance();
    (ddm as unknown as { mongoDb: unknown }).mongoDb = mongoDouble;
  });
  beforeEach(() => { fetchCalls = []; mongoCalls = 0; vi.stubGlobal('fetch', vi.fn(async (u: string | URL, init?: RequestInit) => { fetchCalls.push(`${(init?.method ?? 'GET')} ${String(u)}`); return new Response('[]', { status: 200 }); })); });
  afterAll(() => { vi.unstubAllGlobals(); });

  const fullApp = () => {
    const a = express(); a.use(express.json());
    a.use('/auth', createAuthRouter(new BilateralAuthController(new BilateralAuthService({} as never, ddm as never), KEY), KEY));
    return a;
  };
  const accessCount = () => fetchCalls.length + mongoCalls;

  describe.each(ROUTES.slice(0, 6))('%s', (_n, call) => {
    it.each(['REDIS', 'mongodb', 'MONGODB;DROP'])('v1 + %j ⇒ 400 y 0 accesos a PostgreSQL y a MongoDB', async (bad) => {
      const r = await call(fullApp(), v1, bad);
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(accessCount(), `${fetchCalls.join('|')} mongo=${mongoCalls}`).toBe(0);
    });
    it('v2 (ds=MONGODB) + valor inválido ⇒ 409 (encabezado) o 400 (cuerpo) y 0 accesos', async () => {
      const r = await call(fullApp(), v2('MONGODB'), 'REDIS');
      expect([400, 409]).toContain(r.status);
      expect(accessCount()).toBe(0);
    });
  });

  it('defensa en profundidad: el manager con un almacén inválido no accede a ningún almacén', async () => {
    const bad = 'REDIS' as never;
    expect(await ddm.getUserBrokerAccounts(EMAIL, bad)).toEqual([]);
    expect((await ddm.addBrokerAccount({ email: EMAIL, datastore: bad, broker: 'ALPACA', accountNumber: 'PA-1', alias: 'x' })).success).toBe(false);
    expect((await ddm.deleteBrokerAccount({ email: EMAIL, accountId: 'acc-1', datastore: bad })).success).toBe(false);
    expect((await ddm.clearDefaultBrokerAccounts({ email: EMAIL, datastore: bad })).success).toBe(false);
    expect((await ddm.seedDemoBrokerAccounts({ email: EMAIL, datastore: bad })).success).toBe(false);
    expect(accessCount()).toBe(0);
  });
});
