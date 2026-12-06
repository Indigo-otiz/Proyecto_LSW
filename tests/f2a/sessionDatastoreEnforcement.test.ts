import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { BilateralAuthController } from '../../projects/rest-api/options_api/src/controllers/f2a/bilateralAuthController.js';
import { createAuthRouter } from '../../projects/rest-api/options_api/src/routes/f2a/authRouter.js';
import { issueAccessToken, issueAccessTokenV2 } from '../../projects/rest-api/options_api/src/security/accessToken.js';

// STV-04 (v2-sesion-token-v2). Dobles: servicios y repositorio simulados; ningún almacén, broker ni red reales.
const KEY = 'synthetic-session-signing-key-001';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const v1 = (email: string) => ({ Authorization: `Bearer ${issueAccessToken(email, KEY)}` });
const v2 = (email: string, ds: 'MONGODB' | 'POSTGRES_SUPABASE') => ({ Authorization: `Bearer ${issueAccessTokenV2(email, ds, KEY)}` });

function accountsApp() {
  const service = {
    getUserBrokerAccounts: vi.fn(async () => []),
    addBrokerAccount: vi.fn(async () => ({ success: true, message: 'ok' })),
    clearDefaultBrokerAccounts: vi.fn(async () => ({ success: true, message: 'ok' })),
    seedDemoBrokerAccounts: vi.fn(async () => ({ success: true, message: 'ok' })),
    deleteBrokerAccount: vi.fn(async () => ({ success: true, message: 'ok' })),
  } as any;
  const app = express();
  app.use(express.json());
  app.use('/auth', createAuthRouter(new BilateralAuthController(service, KEY), KEY));
  return { app, service };
}

describe('STV-04 callerGuard (rutas de cuentas)', () => {
  it('v2 de MongoDB con encabezado de PostgreSQL: 409 y el servicio no se invoca', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').query({ email: 'a@x.com' }).set(v2('a@x.com', 'MONGODB')).set('x-datastore-mode', 'POSTGRES_SUPABASE');
    expect(r.status).toBe(409);
    expect(service.getUserBrokerAccounts).not.toHaveBeenCalled();
  });

  it('v2 con encabezado inválido: 409 (no se interpreta) y sin I/O', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').query({ email: 'a@x.com' }).set(v2('a@x.com', 'MONGODB')).set('x-datastore-mode', 'OTRO');
    expect(r.status).toBe(409);
    expect(service.getUserBrokerAccounts).not.toHaveBeenCalled();
  });

  it('v2 sin encabezado: el almacén efectivo es el ds firmado', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').query({ email: 'a@x.com' }).set(v2('a@x.com', 'MONGODB'));
    expect(r.status).toBe(200);
    expect(service.getUserBrokerAccounts).toHaveBeenCalledWith('a@x.com', 'MONGODB');
  });

  it('v2 con encabezado igual al ds: pasa al servicio con ese almacén', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').query({ email: 'a@x.com' }).set(v2('a@x.com', 'POSTGRES_SUPABASE')).set('x-datastore-mode', 'POSTGRES_SUPABASE');
    expect(r.status).toBe(200);
    expect(service.getUserBrokerAccounts).toHaveBeenCalledWith('a@x.com', 'POSTGRES_SUPABASE');
  });

  it('el alta de cuenta con v2 usa el ds aunque el cuerpo diga otro almacén', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).post('/auth/accounts').set(v2('a@x.com', 'MONGODB'))
      .send({ email: 'a@x.com', broker: 'ALPACA_PAPER', accountNumber: 'PA-1', datastore: 'POSTGRES_SUPABASE' });
    expect(r.status).toBe(201);
    expect(service.addBrokerAccount.mock.calls[0]![0].datastore).toBe('MONGODB');
  });

  it('correo ajeno con v2: 403 como hoy y sin I/O', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').query({ email: 'otro@x.com' }).set(v2('a@x.com', 'MONGODB'));
    expect(r.status).toBe(403);
    expect(service.getUserBrokerAccounts).not.toHaveBeenCalled();
  });

  it('v1 conserva el comportamiento legado: almacén por encabezado y por omisión PostgreSQL', async () => {
    const { app, service } = accountsApp();
    await request(app).get('/auth/accounts').query({ email: 'a@x.com' }).set(v1('a@x.com')).set('x-datastore-mode', 'MONGODB');
    expect(service.getUserBrokerAccounts).toHaveBeenLastCalledWith('a@x.com', 'MONGODB');
    await request(app).get('/auth/accounts').query({ email: 'a@x.com' }).set(v1('a@x.com'));
    expect(service.getUserBrokerAccounts).toHaveBeenLastCalledWith('a@x.com', 'POSTGRES_SUPABASE');
  });

  it('sin token: 401 como hoy', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').query({ email: 'a@x.com' });
    expect(r.status).toBe(401);
    expect(service.getUserBrokerAccounts).not.toHaveBeenCalled();
  });
});

describe('identidad única en rutas guardadas (VERIFY de #96): todas las fuentes de correo deben ser el sub firmado', () => {
  const tokens = { v2: v2('a@x.com', 'MONGODB'), v1: v1('a@x.com') };
  const calls = (service: any) => [service.getUserBrokerAccounts, service.addBrokerAccount, service.clearDefaultBrokerAccounts, service.seedDemoBrokerAccounts, service.deleteBrokerAccount];
  const noIO = (service: any) => calls(service).forEach((f) => expect(f).not.toHaveBeenCalled());

  for (const [ver, auth] of Object.entries(tokens)) {
    it(`${ver}: POST /accounts con ?email=propio y body.email=ajeno → 403 sin llamar al servicio`, async () => {
      const { app, service } = accountsApp();
      const r = await request(app).post('/auth/accounts').query({ email: 'a@x.com' }).set(auth).send({ email: 'b@x.com', broker: 'ALPACA_PAPER', accountNumber: 'PA-1' });
      expect(r.status).toBe(403);
      noIO(service);
    });

    it(`${ver}: caso inverso (?email=ajeno y body.email=propio) → 403`, async () => {
      const { app, service } = accountsApp();
      const r = await request(app).post('/auth/accounts').query({ email: 'b@x.com' }).set(auth).send({ email: 'a@x.com', broker: 'ALPACA_PAPER', accountNumber: 'PA-1' });
      expect(r.status).toBe(403);
      noIO(service);
    });

    it(`${ver}: clear-defaults y seed-demo con query propio y body ajeno → 403`, async () => {
      const { app, service } = accountsApp();
      for (const path of ['/auth/accounts/clear-defaults', '/auth/seed-demo-accounts']) {
        const r = await request(app).post(path).query({ email: 'a@x.com' }).set(auth).send({ email: 'b@x.com' });
        expect(r.status, path).toBe(403);
      }
      noIO(service);
    });

    it(`${ver}: encabezado x-user-email ajeno con body propio → 403; DELETE con query propio y encabezado ajeno → 403`, async () => {
      const { app, service } = accountsApp();
      expect((await request(app).post('/auth/accounts/clear-defaults').set(auth).set('x-user-email', 'b@x.com').send({ email: 'a@x.com' })).status).toBe(403);
      expect((await request(app).delete('/auth/accounts/acc-1').query({ email: 'a@x.com' }).set(auth).set('x-user-email', 'b@x.com')).status).toBe(403);
      noIO(service);
    });
  }

  it('correo repetido en forma de lista o de objeto → 403 (no se interpreta)', async () => {
    const { app, service } = accountsApp();
    expect((await request(app).get('/auth/accounts?email=a@x.com&email=b@x.com').set(tokens.v2)).status).toBe(403);
    expect((await request(app).post('/auth/accounts/clear-defaults').set(tokens.v2).send({ email: ['a@x.com'] })).status).toBe(403);
    noIO(service);
  });

  it('el mismo correo en las tres fuentes (aunque cambie la capitalización) pasa y el servicio recibe el del token', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).post('/auth/accounts/clear-defaults').query({ email: 'A@X.com' }).set(tokens.v2).set('x-user-email', 'a@x.COM').send({ email: 'a@x.com' });
    expect(r.status).toBe(200);
    expect(service.clearDefaultBrokerAccounts).toHaveBeenCalledTimes(1);
    expect(String(service.clearDefaultBrokerAccounts.mock.calls[0]![0].email).toLowerCase()).toBe('a@x.com');
  });

  it('solo el token (sin correo en la petición): el comportamiento no cambia', async () => {
    const { app, service } = accountsApp();
    const r = await request(app).get('/auth/accounts').set(tokens.v2);
    expect(r.status).toBe(200);
    expect(service.getUserBrokerAccounts).toHaveBeenCalledWith('a@x.com', 'MONGODB');
  });

  it('con correos coherentes, el almacén contradictorio sigue siendo 409 antes de I/O; con correo ajeno, 403 (sin I/O en ambos)', async () => {
    const { app, service } = accountsApp();
    expect((await request(app).post('/auth/accounts/clear-defaults').set(tokens.v2).set('x-datastore-mode', 'POSTGRES_SUPABASE').send({ email: 'a@x.com' })).status).toBe(409);
    expect((await request(app).post('/auth/accounts/clear-defaults').set(tokens.v2).set('x-datastore-mode', 'POSTGRES_SUPABASE').send({ email: 'b@x.com' })).status).toBe(403);
    noIO(service);
  });
});

async function ordersApp() {
  const repo = new InMemoryF2ARepository();
  await repo.save({ id: ACC, userId: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-1', environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' } as any);
  const port = { brokerId: 'ALPACA', preflightOrder: vi.fn(async () => ({ passed: true })), submitOrder: vi.fn(), getOrderStatus: vi.fn(), getAccount: vi.fn(), cancelOrder: vi.fn() } as unknown as BrokerAdapterPort;
  const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', port]]));
  const resolveCredentials = vi.fn(async (p: { email: string; accountId: string; datastore: string }) => (
    p.email === 'a@x.com' && p.accountId === ACC ? { ok: true as const, credentials: { apiKey: 'K', secretKey: 'S' } } : { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const }));
  const controller = new OrderIntentController(new OrderIntentService(repo, repo, repo), exec, undefined, { signingKey: KEY, resolveCredentials });
  const app = express();
  app.use(express.json());
  app.use('/orders', createOrderIntentRouter(controller));
  return { app, repo, resolveCredentials };
}
const intentBody = (clientOrderId: string) => ({
  clientOrderId, accountId: ACC, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00220000',
  orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 22000, limitPriceCents: 350, orderType: 'LIMIT',
});

describe('STV-04 orderIntentController (modo estricto)', () => {
  it('crear con v2 de MongoDB y encabezado de PostgreSQL: 409 antes de resolver cuentas y sin guardar ni reservar', async () => {
    const { app, repo, resolveCredentials } = await ordersApp();
    const r = await request(app).post('/orders/intents').set(v2('a@x.com', 'MONGODB')).set('x-datastore-mode', 'POSTGRES_SUPABASE').send(intentBody('order-mm-1'));
    expect(r.status).toBe(409);
    expect(resolveCredentials).not.toHaveBeenCalled();
    expect(await repo.findByClientOrderId('order-mm-1')).toBeNull();
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(0);
  });

  it('crear con v2 sin encabezado: la cuenta se resuelve en el almacén del ds', async () => {
    const { app, resolveCredentials } = await ordersApp();
    const r = await request(app).post('/orders/intents').set(v2('a@x.com', 'MONGODB')).send(intentBody('order-mm-2'));
    expect(r.status).toBe(201);
    expect(resolveCredentials).toHaveBeenCalledWith(expect.objectContaining({ datastore: 'MONGODB' }));
  });

  it('crear con v2 y encabezado igual al ds: 201 y el almacén resuelto es el ds', async () => {
    const { app, resolveCredentials } = await ordersApp();
    const r = await request(app).post('/orders/intents').set(v2('a@x.com', 'POSTGRES_SUPABASE')).set('x-datastore-mode', 'POSTGRES_SUPABASE').send(intentBody('order-mm-3'));
    expect(r.status).toBe(201);
    expect(resolveCredentials).toHaveBeenCalledWith(expect.objectContaining({ datastore: 'POSTGRES_SUPABASE' }));
  });

  it('lecturas con encabezado contradictorio: 409 (id, clientOrderId y listado)', async () => {
    const { app } = await ordersApp();
    const created = await request(app).post('/orders/intents').set(v2('a@x.com', 'MONGODB')).send(intentBody('order-mm-4'));
    const id = created.body.data.id;
    const h = { ...v2('a@x.com', 'MONGODB'), 'x-datastore-mode': 'POSTGRES_SUPABASE' };
    expect((await request(app).get(`/orders/intents/by-id/${id}`).set(h)).status).toBe(409);
    expect((await request(app).get('/orders/intents/order-mm-4').set(h)).status).toBe(409);
    expect((await request(app).get('/orders/intents').query({ accountId: ACC }).set(h)).status).toBe(409);
    expect((await request(app).get(`/orders/intents/by-id/${id}`).set(v2('a@x.com', 'MONGODB'))).status).toBe(200);
    expect((await request(app).get('/orders/intents/order-mm-4').set(v2('a@x.com', 'MONGODB'))).status).toBe(200);
  });

  it('dueño ajeno con v2: 404 sin revelar la cuenta', async () => {
    const { app } = await ordersApp();
    const r = await request(app).post('/orders/intents').set(v2('b@x.com', 'MONGODB')).send(intentBody('order-mm-5'));
    expect(r.status).toBe(404);
  });

  it('LEGADO DOCUMENTADO: un v1 vigente sigue funcionando en órdenes con el almacén del encabezado (no existe el modo aislado)', async () => {
    const { app, resolveCredentials } = await ordersApp();
    const r = await request(app).post('/orders/intents').set(v1('a@x.com')).set('x-datastore-mode', 'MONGODB').send(intentBody('order-mm-6'));
    expect(r.status).toBe(201);
    expect(resolveCredentials).toHaveBeenCalledWith(expect.objectContaining({ datastore: 'MONGODB' }));
  });

  it('sin token: 401 como hoy', async () => {
    const { app } = await ordersApp();
    expect((await request(app).post('/orders/intents').send(intentBody('order-mm-7'))).status).toBe(401);
  });
});
