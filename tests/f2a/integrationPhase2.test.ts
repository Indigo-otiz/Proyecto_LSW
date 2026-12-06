import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort, BrokerAccountSnapshot } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService, CollateralNotVerifiedError } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { AccountVerificationService } from '../../projects/rest-api/options_api/src/services/brokers/accountVerificationService.js';
import { AccountVerificationController } from '../../projects/rest-api/options_api/src/controllers/f2a/accountVerificationController.js';
import { createAuthRouter } from '../../projects/rest-api/options_api/src/routes/f2a/authRouter.js';
import { createTransmissionGate } from '../../projects/rest-api/options_api/src/routes/v2/transmissionGate.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { getRuntimeSettings, parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// INTEGRACIÓN CONJUNTA (#64/#65/#66/#67/#68) con DOBLES: ningún broker, base ni proveedor real.
const KEY = 'synthetic-session-signing-key-001';
const ACC_A = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const ACC_B = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
const snap = (n: string, cash: number): BrokerAccountSnapshot => ({ accountId: n, accountNumber: n, status: 'ACTIVE', currency: 'USD', cashCents: cash, buyingPowerCents: cash * 2, optionsTradingLevel: 3, tradingBlocked: false, transfersBlocked: false });
const bearer = (e: string) => ({ Authorization: `Bearer ${issueAccessToken(e, KEY)}` });

async function world() {
  const repo = new InMemoryF2ARepository();
  const accounts = { [ACC_A]: { user: 'a@x.com', number: 'PA-AAA', cash: 9_000_000 }, [ACC_B]: { user: 'b@x.com', number: 'PA-BBB', cash: 3_000_000 } };
  for (const [id, a] of Object.entries(accounts)) {
    // Semilla local: saldo DEFAULT (sin procedencia verificada).
    await repo.save({ id, userId: a.user, broker: 'ALPACA', accountNumber: a.number, environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'DEFAULT' });
  }
  const used: string[] = [];
  const alpaca = {
    brokerId: 'ALPACA',
    getAccount: vi.fn(async (c: { apiKey: string }) => (c.apiKey === 'KEY_A' ? snap('PA-AAA', accounts[ACC_A].cash) : snap('PA-BBB', accounts[ACC_B].cash))),
    preflightOrder: vi.fn(async (_i: unknown, c: { apiKey: string }) => { used.push(c.apiKey); return { passed: true }; }),
    submitOrder: vi.fn(async (i: any) => ({ status: 'ACCEPTED' as const, clientOrderId: i.clientOrderId, brokerOrderId: 'BRK', provenance: 'TEST_DOUBLE' as const })),
    getOrderStatus: vi.fn(), cancelOrder: vi.fn(),
  } as unknown as BrokerAdapterPort;
  const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', alpaca]]));
  const cash = new CashService(repo, repo);
  const store = {
    resolveAccountCredentials: vi.fn(async (p: { email: string; accountId: string }) => {
      const a = (accounts as any)[p.accountId];
      if (!a || a.user !== p.email) return { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const };
      return { ok: true as const, accountId: p.accountId, accountNumber: a.number, broker: 'ALPACA', credentials: { apiKey: p.email === 'a@x.com' ? 'KEY_A' : 'KEY_B', secretKey: 'S' } };
    }),
    saveAccountVerification: vi.fn(async () => true),
    getAccountVerification: vi.fn(async () => null),
  };
  const verification = new AccountVerificationService({
    persistence: store,
    adapters: { ALPACA: alpaca, WEBULL: alpaca, IBKR: alpaca },
    proofSource: 'TEST_DOUBLE',
    onVerified: async (r) => { await cash.getAccountCashSummary(r.accountId); await cash.applyVerifiedBalance(r.accountId, r.balances!.cashCents); },
  });
  const orders = new OrderIntentController(new OrderIntentService(repo, repo, repo), exec, undefined, { signingKey: KEY, resolveCredentials: store.resolveAccountCredentials }, pipelineTestOptionsPolicy());
  const app = express();
  app.use(express.json());
  app.use('/orders', createOrderIntentRouter(orders));
  app.use('/auth', createAuthRouter(new Proxy({}, { get: () => (_q: unknown, r: any) => r.status(204).end() }) as any, KEY, new AccountVerificationController(verification)));
  return { app, repo, alpaca, used, cash, exec };
}
const intent = (accountId: string, id: string) => ({ clientOrderId: id, accountId, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00100000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 10000, limitPriceCents: 250, orderType: 'LIMIT' });

describe('recorrido integrado: verificar → saldo BROKER → confirmar → transmitir (con dobles)', () => {
  it('sin verificar, el colateral no se aprueba (DEFAULT); tras verificar la cuenta propia sí, con SUS credenciales', async () => {
    const w = await world();
    const id = (await request(w.app).post('/orders/intents').set(bearer('a@x.com')).send(intent(ACC_A, 'integration-a-0001'))).body.data.id;
    const conf = await request(w.app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
    // 1) Cuenta DEFAULT: el envío con colateral se rechaza ANTES de tocar el broker.
    await expect(w.exec.submitOrder(id, { apiKey: 'KEY_A', secretKey: 'S', paper: true })).rejects.toBeInstanceOf(CollateralNotVerifiedError);
    expect(w.alpaca.submitOrder).not.toHaveBeenCalled();
    // 2) Verificación de solo lectura de la cuenta propia → saldo del broker y procedencia BROKER.
    const v = await request(w.app).post(`/auth/accounts/${ACC_A}/verify`).set(bearer('a@x.com')).send({});
    expect(v.body.data).toMatchObject({ status: 'VERIFIED', balances: { cashCents: 9_000_000 } });
    expect(await w.cash.getAccountCashSummary(ACC_A)).toMatchObject({ cashSource: 'BROKER', totalCashCents: 9_000_000 });
    // 3) Con confirmación y token, se transmite con las credenciales de la cuenta A (nunca las de B).
    const sent = await request(w.app).post(`/orders/intents/${id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: conf.body.data.confirmationToken });
    expect(sent.status).toBe(200);
    expect(w.used).toEqual(['KEY_A']);
  });

  it('dos usuarios: B no verifica ni opera la cuenta de A, y la cuenta de B no hereda el saldo de A', async () => {
    const w = await world();
    expect((await request(w.app).post(`/auth/accounts/${ACC_A}/verify`).set(bearer('b@x.com')).send({})).status).toBe(404);
    await request(w.app).post(`/auth/accounts/${ACC_A}/verify`).set(bearer('a@x.com')).send({});
    expect(await w.cash.getAccountCashSummary(ACC_A)).toMatchObject({ cashSource: 'BROKER' });
    expect(await w.cash.getAccountCashSummary(ACC_B)).toMatchObject({ cashSource: 'DEFAULT', totalCashCents: 5_000_000 });
    const idA = (await request(w.app).post('/orders/intents').set(bearer('a@x.com')).send(intent(ACC_A, 'integration-a-0002'))).body.data.id;
    for (const path of ['confirm', 'submit', 'reconcile']) expect((await request(w.app).post(`/orders/intents/${idA}/${path}`).set(bearer('b@x.com')).send({})).status).toBe(404);
    expect(w.alpaca.submitOrder).not.toHaveBeenCalled();
  });

  it('una verificación fallida o con otra identidad no promueve el saldo', async () => {
    const w = await world();
    (w.alpaca.getAccount as any).mockResolvedValueOnce(snap('PA-OTRA', 1));
    const v = await request(w.app).post(`/auth/accounts/${ACC_A}/verify`).set(bearer('a@x.com')).send({});
    expect(v.body.data).toMatchObject({ status: 'FAILED', reasonCode: 'IDENTITY_MISMATCH' });
    expect(await w.cash.getAccountCashSummary(ACC_A)).toMatchObject({ cashSource: 'DEFAULT' });
  });

  it('con la compuerta P-1 cerrada (composición real) verificar pasa y transmitir/conciliar se bloquea', async () => {
    const w = await world();
    const gated = express();
    gated.use(express.json());
    gated.use(createTransmissionGate(() => false));
    gated.use(w.app);
    expect((await request(gated).post(`/auth/accounts/${ACC_A}/verify`).set(bearer('a@x.com')).send({})).status).toBe(200);
    for (const path of ['/orders/intents/x/submit', '/orders/intents/x/reconcile', '/brokers/alpaca/orders', '/brokers/ibkr/orders/x/reconcile']) {
      expect((await request(gated).post(path).set(bearer('a@x.com')).send({})).status).toBe(403);
    }
  });
});

describe('proveedor de mercado ≠ broker de trading', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('los datos de mercado usan las credenciales GLOBALES y nunca las de una cuenta; el broker elegido no cambia el proveedor', async () => {
    const settings = getRuntimeSettings(parseConfiguration({ ALPACA_API_KEY_ID: 'GLOBAL_KEY', ALPACA_API_SECRET_KEY: 'GLOBAL_SECRET' }));
    DualDatabaseManager.configure(settings);
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers ?? {});
      return new Response(JSON.stringify({ snapshots: { AAPL301220C00225000: { latestQuote: { bp: 3, ap: 3.1 } }, AAPL301220P00225000: { latestQuote: { bp: 2, ap: 2.1 } } } }), { status: 200 });
    }));
    const credsRepo = {
      async getGeneralMarketCredentials(code: string) {
        if (code === 'ALPACA') {
          return { apiKey: 'GLOBAL_KEY', secretKey: 'GLOBAL_SECRET' };
        }
        return {};
      },
      async updateProviderCredentials() {
        return { success: true, message: 'ok' };
      },
    };
    const service = new CspMarketService(new InMemoryF2ARepository(), settings, {
      getMarketCapabilities: async () => [{ capability: 'OPTION_CHAIN', categoryName: 'c', activeProviderCode: 'ALPACA', activeProviderName: 'Alpaca', supportedProviders: [{ code: 'ALPACA', name: 'Alpaca' }] }],
    } as never, () => new Date(), credsRepo);
    const app = express();
    app.get('/market/chain/:underlying', new CspMarketController(service, 'production').getOptionChain);
    // El usuario está operando con un broker WEBULL (cabeceras privadas de trading presentes): no afectan al proveedor de mercado.
    const res = await request(app).get('/market/chain/AAPL?live=true').set('x-broker-target', 'WEBULL_PAPER').set('APCA-API-KEY-ID', 'USER_ACCOUNT_KEY').set('x-app-key', 'USER_WEBULL_KEY');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('ALPACA_LIVE_FEED');
    expect(res.body.expirationsSource).toBe('PROVIDER_PUBLISHED');
    const sentHeaders = JSON.stringify(seen);
    expect(sentHeaders).toContain('GLOBAL_KEY');
    expect(sentHeaders).not.toContain('USER_ACCOUNT_KEY');
    expect(sentHeaders).not.toContain('USER_WEBULL_KEY');
  });
});
