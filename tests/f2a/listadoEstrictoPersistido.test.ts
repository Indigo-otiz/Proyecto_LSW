// PR #207 · listado estricto por dueño y almacén, estados de Supabase, entorno del worker de IBKR y arranque local.
// Dobles de prueba: ninguna base real, ningún broker y ninguna transmisión.
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { UNCONFIGURED_SHARED_PERSISTENCE } from '../../projects/rest-api/options_api/src/services/f2a/sharedPersistencePort.js';
import { issueAccessTokenV2 } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { getOsLaunchEnvironment, getLocalOptionsBrokers } from '../../projects/rest-api/options_api/src/config/envLoader.js';
import { childEnvFor, LOCAL_OPTIONS_BROKERS_DEV } from '../../scripts/dev.mjs';

const KEY = 'synthetic-session-signing-key-207';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const tokenFor = (email: string, ds: 'MONGODB' | 'POSTGRES_SUPABASE') => ({ Authorization: `Bearer ${issueAccessTokenV2(email, ds, KEY)}` });
const row = (id: string, ownerRef: string | undefined) => ({ id, clientOrderId: `c-${id}`, accountId: ACC, ...(ownerRef ? { ownerRef } : {}) });

function appWith(persistence: { listOrderIntents: (a?: string, s?: any) => Promise<any[]> }) {
  const repo = new InMemoryF2ARepository();
  const port = { ...UNCONFIGURED_SHARED_PERSISTENCE, ...persistence };
  const service = new OrderIntentService(repo, repo, repo, undefined, undefined, port as any);
  // Solo a@x.com es dueño de la cuenta.
  const resolveCredentials = vi.fn(async (p: { email: string; accountId: string }) =>
    p.email === 'a@x.com' && p.accountId === ACC ? { ok: true as const, credentials: { apiKey: 'K', secretKey: 'S' } } : { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const });
  const controller = new OrderIntentController(service, undefined, undefined, { signingKey: KEY, resolveCredentials });
  const app = express(); app.use(express.json()); app.use('/orders', createOrderIntentRouter(controller));
  return app;
}

describe('listado estricto de órdenes: dueño y almacén de la sesión', () => {
  it('pasa al almacén el dueño (email del token) y el almacén de la sesión, y filtra de nuevo por dueño', async () => {
    const listOrderIntents = vi.fn(async () => [row('1', 'a@x.com'), row('2', 'b@x.com'), row('3', undefined)]);
    const res = await request(appWith({ listOrderIntents })).get(`/orders/intents?accountId=${ACC}`).set(tokenFor('a@x.com', 'MONGODB'));
    expect(res.status).toBe(200);
    expect(listOrderIntents).toHaveBeenCalledExactlyOnceWith(ACC, { ownerRef: 'a@x.com', datastore: 'MONGODB' });
    expect(res.body.data.map((o: any) => o.id)).toEqual(['1']); // la fila de otro dueño y la sin dueño no se muestran
    expect(res.body.persistence).toBeUndefined();
  });
  it('una sesión de Supabase consulta Supabase, no MongoDB', async () => {
    const listOrderIntents = vi.fn(async () => []);
    await request(appWith({ listOrderIntents })).get(`/orders/intents?accountId=${ACC}`).set(tokenFor('a@x.com', 'POSTGRES_SUPABASE'));
    expect(listOrderIntents).toHaveBeenCalledExactlyOnceWith(ACC, { ownerRef: 'a@x.com', datastore: 'POSTGRES_SUPABASE' });
  });
  it('otro usuario no ve una cuenta ajena: 404 y no se consulta el almacén', async () => {
    const listOrderIntents = vi.fn(async () => [row('1', 'a@x.com')]);
    const res = await request(appWith({ listOrderIntents })).get(`/orders/intents?accountId=${ACC}`).set(tokenFor('b@x.com', 'MONGODB'));
    expect(res.status).toBe(404);
    expect(listOrderIntents).not.toHaveBeenCalled();
  });
  it('si el almacén no responde se avisa con persistence=UNAVAILABLE en vez de un vacío silencioso', async () => {
    const listOrderIntents = vi.fn(async () => { throw new Error('ORDER_STORE_UNAVAILABLE'); });
    const res = await request(appWith({ listOrderIntents })).get(`/orders/intents?accountId=${ACC}`).set(tokenFor('a@x.com', 'MONGODB'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: [], persistence: 'UNAVAILABLE' });
  });
  it('un accountId repetido o no textual se rechaza con 400', async () => {
    const listOrderIntents = vi.fn(async () => []);
    const res = await request(appWith({ listOrderIntents })).get('/orders/intents?accountId=a&accountId=b').set(tokenFor('a@x.com', 'MONGODB'));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ACCOUNT_ID');
    expect(listOrderIntents).not.toHaveBeenCalled();
  });
});

describe('DualDatabaseManager: alcance y estados de Supabase', () => {
  afterEach(() => vi.unstubAllGlobals());
  const configure = (values: Record<string, string>) => DualDatabaseManager.configure({ get: (k: string) => values[k] } as any);
  const SUPA = { SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key-synthetic' };

  it('con alcance en Supabase filtra por owner_ref y account_id (codificados) y no toca MongoDB', async () => {
    configure(SUPA);
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => [{ id: 'x', owner_ref: 'a@x.com', client_order_id: 'c', status: 'CREATED', strike_cents: '100' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await DualDatabaseManager.getInstance().listOrderIntents(ACC, { ownerRef: 'a+b@x.com', datastore: 'POSTGRES_SUPABASE' });
    const url = String((fetchMock.mock.calls[0] as any)[0]);
    expect(url).toContain(`account_id=eq.${ACC}`);
    expect(url).toContain('owner_ref=eq.a%2Bb%40x.com');
    expect(out[0]).toMatchObject({ ownerRef: 'a@x.com', status: 'CREATED' });
  });
  it('con alcance, un almacén que responde con error o no está configurado se señala (no devuelve vacío)', async () => {
    configure(SUPA);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    await expect(DualDatabaseManager.getInstance().listOrderIntents(ACC, { ownerRef: 'a@x.com', datastore: 'POSTGRES_SUPABASE' })).rejects.toThrow();
    configure({});
    await expect(DualDatabaseManager.getInstance().listOrderIntents(ACC, { ownerRef: 'a@x.com', datastore: 'MONGODB' })).rejects.toThrow();
  });
  it('sin alcance conserva el comportamiento anterior: un fallo devuelve lista vacía', async () => {
    configure(SUPA);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('red'); }));
    await expect(DualDatabaseManager.getInstance().listOrderIntents(ACC)).resolves.toEqual([]);
  });
  it('guarda en Supabase solo estados que admite el CHECK de f2a_order_intents', async () => {
    configure(SUPA);
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => { sent.push(JSON.parse(init.body).status); return { ok: true }; }));
    const base = { id: 'i', clientOrderId: 'c', accountId: ACC, ownerRef: 'a@x.com', broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL' };
    for (const status of ['CREATED', 'SUBMITTED', 'ACCEPTED', 'FILLED', 'UNKNOWN', 'REJECTED', 'CANCELLED', 'DRAFT', 'RARO']) {
      await DualDatabaseManager.getInstance().saveOrderIntent({ ...base, status });
    }
    expect(sent).toEqual(['CREATED', 'SUBMITTED', 'ACCEPTED', 'FILLED', 'UNKNOWN', 'REJECTED', 'CANCELLED', 'UNKNOWN', 'UNKNOWN']);
  });
});

describe('entorno que se reenvía al worker de IBKR', () => {
  it('solo salen variables de arranque del sistema; ningún secreto ni variable de la aplicación', () => {
    const out = getOsLaunchEnvironment({
      PATH: 'p', SYSTEMROOT: 'r', LOCALAPPDATA: 'l', USERPROFILE: 'u', TEMP: 't', HOME: 'h',
      ALPACA_API_SECRET_KEY: 'x', MONGODB_URI: 'x', SUPABASE_SERVICE_ROLE_KEY: 'x', SESSION_SIGNING_KEY: 'x', IBKR_API_KEY: 'x', CREDENTIAL_ENCRYPTION_KEY: 'x',
    });
    expect(Object.keys(out).sort()).toEqual(['HOME', 'LOCALAPPDATA', 'PATH', 'SYSTEMROOT', 'TEMP', 'USERPROFILE']);
  });
  it('ignora valores no textuales', () => {
    expect(getOsLaunchEnvironment({ PATH: undefined, TEMP: 't' })).toEqual({ TEMP: 't' });
  });
});

describe('npm run dev: brokers habilitados por omisión solo en desarrollo local', () => {
  it('el API recibe los tres brokers si el usuario no define la variable', () => {
    expect(childEnvFor('api', { PORT: '3000' }).LOCAL_OPTIONS_BROKERS).toBe(LOCAL_OPTIONS_BROKERS_DEV);
    expect(LOCAL_OPTIONS_BROKERS_DEV).toBe('ALPACA,WEBULL,IBKR');
  });
  it('respeta lo que defina el usuario, incluida la cadena vacía (ninguno)', () => {
    expect(childEnvFor('api', { LOCAL_OPTIONS_BROKERS: 'ALPACA' }).LOCAL_OPTIONS_BROKERS).toBe('ALPACA');
    expect(childEnvFor('api', { LOCAL_OPTIONS_BROKERS: '' }).LOCAL_OPTIONS_BROKERS).toBe('');
  });
  it('la interfaz no recibe la variable', () => {
    const env = { PORT: '3000' };
    expect(childEnvFor('ui', env)).toBe(env);
  });
  it('el valor por omisión del código del API sigue vacío', () => {
    const previous = process.env['LOCAL_OPTIONS_BROKERS'];
    delete process.env['LOCAL_OPTIONS_BROKERS'];
    try { expect(getLocalOptionsBrokers().size).toBe(0); } finally { if (previous !== undefined) process.env['LOCAL_OPTIONS_BROKERS'] = previous; }
  });
});
