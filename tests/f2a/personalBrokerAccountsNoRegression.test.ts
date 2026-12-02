import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort, BrokerAccountSnapshot } from '@sixseven/contracts';
import { BilateralAuthController } from '../../projects/rest-api/options_api/src/controllers/f2a/bilateralAuthController.js';
import { BilateralAuthService } from '../../projects/rest-api/options_api/src/services/f2a/bilateralAuthService.js';
import { AccountVerificationController } from '../../projects/rest-api/options_api/src/controllers/f2a/accountVerificationController.js';
import { AccountVerificationService, type VerificationRecord } from '../../projects/rest-api/options_api/src/services/brokers/accountVerificationService.js';
import { createAuthRouter } from '../../projects/rest-api/options_api/src/routes/f2a/authRouter.js';
import { createTransmissionGate } from '../../projects/rest-api/options_api/src/routes/v2/transmissionGate.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import type { SharedPersistencePort, AccountItem } from '../../projects/rest-api/options_api/src/services/f2a/sharedPersistencePort.js';

// NO REGRESIÓN (no es una reconstrucción): el registro bilateral de identidad y el alta, listado, vinculación y
// consulta de saldo de cuentas PERSONALES de broker ya funcionaban según las pruebas del responsable. Estas pruebas
// fijan ese contrato HTTP/servicio con dobles locales para que los cambios del código de órdenes no lo rompan.
// Una cuenta guardada NO es una conexión verificada. DOBLES: sin brokers, sin bases de datos, sin credenciales reales.
const KEY = 'synthetic-session-signing-key-001';

function fixture() {
  const accounts = new Map<string, Array<AccountItem & { email: string; datastore: string }>>();
  const registered: string[] = [];
  const persistence = {
    registerBilateral: vi.fn(async (email: string, _pw: string, displayName: string) => {
      registered.push(email);
      return { globalUserId: `g-${email}`, pgSuccess: true, mongoSuccess: true, user: { id: `u-${email}`, globalUserId: `g-${email}`, email, displayName, role: 'USER', accounts: [] } };
    }),
    loginUser: vi.fn(async (email: string) => ({ success: true, message: 'ok', user: { id: `u-${email}`, globalUserId: `g-${email}`, email, displayName: 'T', role: 'USER', accounts: [] } })),
    getUserBrokerAccounts: vi.fn(async (email: string, datastore: string) =>
      (accounts.get(email) ?? []).filter((a) => a.datastore === datastore).map(({ email: _e, datastore: _d, ...item }) => item)),
    addBrokerAccount: vi.fn(async (i: { email: string; datastore: string; broker: string; accountNumber: string; alias: string; environment?: string; totalCashUSD?: number }) => {
      const item = { id: `acc-${i.email}-${i.accountNumber}`, broker: i.broker, accountNumber: i.accountNumber, alias: i.alias, environment: i.environment ?? 'PAPER', totalCashUSD: i.totalCashUSD ?? 0 };
      accounts.set(i.email, [...(accounts.get(i.email) ?? []), { ...item, email: i.email, datastore: i.datastore }]);
      return { success: true, message: 'ok', account: item };
    }),
  } as unknown as SharedPersistencePort;

  const snapshot: BrokerAccountSnapshot = { accountId: 'x', accountNumber: 'PA-AAA', status: 'ACTIVE', currency: 'USD', cashCents: 987_600, buyingPowerCents: 1_975_200, optionsTradingLevel: 3, tradingBlocked: false, transfersBlocked: false };
  const getAccount = vi.fn(async () => snapshot);
  const submitOrder = vi.fn(async () => { throw new Error('la consulta de cuentas no debe transmitir'); });
  const adapter = (id: 'ALPACA' | 'WEBULL' | 'IBKR') => ({ brokerId: id, getAccount, preflightOrder: submitOrder, submitOrder, getOrderStatus: submitOrder, cancelOrder: submitOrder }) as unknown as BrokerAdapterPort;
  const saved = new Map<string, VerificationRecord>();
  const verification = new AccountVerificationService({
    persistence: {
      resolveAccountCredentials: vi.fn(async (p: { email: string; accountId: string }) => {
        const found = [...accounts.values()].flat().find((a) => a.id === p.accountId);
        if (!found || found.email !== p.email) return { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const };
        return { ok: true as const, accountId: found.id, accountNumber: found.accountNumber, broker: found.broker, credentials: { apiKey: 'K', secretKey: 'S' } };
      }),
      saveAccountVerification: vi.fn(async (p: { accountId: string; record: VerificationRecord }) => { saved.set(p.accountId, p.record); return true; }),
      getAccountVerification: vi.fn(async (p: { accountId: string }) => saved.get(p.accountId) ?? null),
    },
    adapters: { ALPACA: adapter('ALPACA'), WEBULL: adapter('WEBULL'), IBKR: adapter('IBKR') },
    now: () => new Date('2026-11-17T12:00:00Z'), proofSource: 'TEST_DOUBLE',
  });

  const app = express();
  app.use(express.json());
  app.use(createTransmissionGate(() => false));
  app.use('/auth', createAuthRouter(new BilateralAuthController(new BilateralAuthService(new InMemoryF2ARepository(), persistence), KEY), KEY, new AccountVerificationController(verification)));
  return { app, persistence, registered, getAccount, submitOrder };
}

const bearer = (email: string) => `Bearer ${issueAccessToken(email, KEY)}`;

describe('cuentas personales de broker: no regresión (registro, vinculación, listado, saldo)', () => {
  it('el registro bilateral de identidad sigue escribiendo la identidad en ambos almacenes', async () => {
    const { app, persistence, registered } = fixture();
    const res = await request(app).post('/auth/register').send({ email: 'a@x.com', password: 'p4ssw0rd!', displayName: 'A' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ globalUserId: 'g-a@x.com', pgSuccess: true, mongoSuccess: true });
    expect(persistence.registerBilateral).toHaveBeenCalledTimes(1);
    expect(registered).toEqual(['a@x.com']);
    expect((await request(app).post('/auth/register').send({ email: 'a@x.com' })).status).toBe(400); // contraseña obligatoria
  });

  it('el inicio de sesión devuelve el token firmado que se usa como Bearer', async () => {
    const { app } = fixture();
    const res = await request(app).post('/auth/login').send({ email: 'a@x.com', password: 'p4ssw0rd!' });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it('vincula una cuenta al usuario autenticado y la lista solo para su dueño y su almacén', async () => {
    const { app, persistence } = fixture();
    const add = await request(app).post('/auth/accounts').set('Authorization', bearer('a@x.com')).set('x-datastore-mode', 'MONGODB')
      .send({ email: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-AAA', alias: 'Mi Alpaca', apiKey: 'K', secretKey: 'S' });
    expect(add.status).toBe(201);
    expect(add.body.data).toMatchObject({ broker: 'ALPACA', accountNumber: 'PA-AAA', alias: 'Mi Alpaca', environment: 'PAPER' });
    expect(JSON.stringify(add.body)).not.toMatch(/"(apiKey|secretKey)"/); // las credenciales no regresan al cliente
    expect(persistence.addBrokerAccount).toHaveBeenCalledWith(expect.objectContaining({ email: 'a@x.com', datastore: 'MONGODB', apiKey: 'K', secretKey: 'S' }));

    const mine = await request(app).get('/auth/accounts').set('Authorization', bearer('a@x.com')).set('x-datastore-mode', 'MONGODB');
    expect(mine.body.data.map((a: AccountItem) => a.accountNumber)).toEqual(['PA-AAA']);
    const otherStore = await request(app).get('/auth/accounts').set('Authorization', bearer('a@x.com')).set('x-datastore-mode', 'POSTGRES_SUPABASE');
    expect(otherStore.body.data).toEqual([]); // las cuentas viven en el almacén elegido

    const stranger = await request(app).get('/auth/accounts?email=a@x.com').set('Authorization', bearer('b@x.com'));
    expect(stranger.status).toBe(403); // B no lista las cuentas de A
    expect((await request(app).get('/auth/accounts?email=a@x.com')).status).toBe(401);
  });

  it('consulta el saldo del broker solo para el dueño, sin transmitir y con la compuerta P-1 cerrada', async () => {
    const { app, getAccount, submitOrder } = fixture();
    await request(app).post('/auth/accounts').set('Authorization', bearer('a@x.com')).send({ email: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-AAA', apiKey: 'K', secretKey: 'S' });
    const id = 'acc-a@x.com-PA-AAA';

    // Guardada no es verificada: antes de consultar no hay conexión verificada.
    const before = await request(app).get(`/auth/accounts/${id}/verification`).set('Authorization', bearer('a@x.com'));
    expect(before.body.data).toEqual({ status: 'NOT_VERIFIED' });

    const ok = await request(app).post(`/auth/accounts/${id}/verify`).set('Authorization', bearer('a@x.com')).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'VERIFIED', balances: { cashCents: 987_600, buyingPowerCents: 1_975_200 } });

    const foreign = await request(app).post(`/auth/accounts/${id}/verify`).set('Authorization', bearer('b@x.com')).send({});
    expect(foreign.status).toBe(404);
    expect(getAccount).toHaveBeenCalledTimes(1); // solo la lectura del dueño
    expect(submitOrder).not.toHaveBeenCalled();
    expect((await request(app).post('/brokers/alpaca/orders')).status).toBe(403); // P-1 sigue cerrada
  });
});
