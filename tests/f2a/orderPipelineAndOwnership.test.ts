import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { createTransmissionGate } from '../../projects/rest-api/options_api/src/routes/v2/transmissionGate.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// DOBLES (L0–L1): adaptador, repositorio en memoria y custodia simulados. Ningún broker real, ninguna base remota.
// Esto NO es certificación de broker: la transmisión real sigue cerrada (P-1) y exige autorización L4/L5 aparte.
const KEY = 'synthetic-session-signing-key-001';
const ACC_A = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const ACC_B = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
const bearer = (email: string) => ({ Authorization: `Bearer ${issueAccessToken(email, KEY)}` });

const intentBody = (accountId: string, clientOrderId: string, extra: object = {}) => ({
  clientOrderId, accountId, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00220000',
  orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 22000, limitPriceCents: 350, orderType: 'LIMIT', ...extra,
});

async function build(gateOpen: boolean) {
  const repo = new InMemoryF2ARepository();
  for (const [id, user] of [[ACC_A, 'a@x.com'], [ACC_B, 'b@x.com']] as const) {
    await repo.save({ id, userId: user, broker: 'ALPACA', accountNumber: `PA-${user}`, environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' });
  }
  const status = vi.fn(async (c: string) => ({ clientOrderId: c, brokerOrderId: 'BRK-1', status: 'ACCEPTED' as const, provenance: 'BROKER_RESPONSE' as const, filledQuantity: 0 }));
  const port = {
    brokerId: 'ALPACA',
    preflightOrder: vi.fn(async () => ({ passed: true })),
    submitOrder: vi.fn(async (i: any) => ({ status: 'ACCEPTED' as const, clientOrderId: i.clientOrderId, brokerOrderId: 'BRK-1', provenance: 'BROKER_RESPONSE' as const })),
    getOrderStatus: status,
    getAccount: vi.fn(), cancelOrder: vi.fn(async () => true),
  } as unknown as BrokerAdapterPort;
  const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', port]]));
  const resolveCredentials = vi.fn(async (p: { email: string; accountId: string }) => {
    const owner = { [ACC_A]: 'a@x.com', [ACC_B]: 'b@x.com' }[p.accountId];
    return owner === p.email ? { ok: true as const, credentials: { apiKey: `KEY_${owner}`, secretKey: 'SEC' } } : { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const };
  });
  const controller = new OrderIntentController(new OrderIntentService(repo, repo, repo), exec, undefined, { signingKey: KEY, resolveCredentials }, pipelineTestOptionsPolicy());
  const app = express();
  app.use(express.json());
  app.use(createTransmissionGate(() => gateOpen)); // en la composición real está cerrada (`bootstrapV2`)
  app.use('/orders', createOrderIntentRouter(controller));
  return { app, repo, port, status };
}

describe('2.6/2.7 (parte independiente de C): creación y lectura autenticadas, con propiedad de cuenta', () => {
  it('crear sin sesión: 401 y no se guarda nada', async () => {
    const { app, repo } = await build(true);
    const r = await request(app).post('/orders/intents').send(intentBody(ACC_A, 'order-own-1'));
    expect(r.status).toBe(401);
    expect(await repo.findByClientOrderId('order-own-1')).toBeNull();
  });

  it('crear con una cuenta ajena: 404 y no se guarda ni se reserva colateral', async () => {
    const { app, repo } = await build(true);
    const r = await request(app).post('/orders/intents').set(bearer('b@x.com')).send(intentBody(ACC_A, 'order-own-2'));
    expect(r.status).toBe(404);
    expect(await repo.findByClientOrderId('order-own-2')).toBeNull();
    expect((await repo.getAccountCash(ACC_A))?.reservedCollateralCents).toBe(0);
  });

  it('el ownerRef sale del token, no de la petición', async () => {
    const { app } = await build(true);
    const r = await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-own-3', { ownerRef: 'b@x.com' }));
    expect(r.status).toBe(201);
    expect(r.body.data.ownerRef).toBe('a@x.com');
  });

  it('lectura: sin token 401; otro usuario 404 sin revelar la orden; el dueño la ve', async () => {
    const { app } = await build(true);
    const id = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-own-4'))).body.data.id;
    expect((await request(app).get('/orders/intents/order-own-4')).status).toBe(401);
    expect((await request(app).get(`/orders/intents/by-id/${id}`)).status).toBe(401);
    expect((await request(app).get('/orders/intents/order-own-4').set(bearer('b@x.com'))).status).toBe(404);
    expect((await request(app).get(`/orders/intents/by-id/${id}`).set(bearer('b@x.com'))).status).toBe(404);
    expect((await request(app).get(`/orders/intents/by-id/${id}`).set(bearer('a@x.com'))).status).toBe(200);
  });

  it('listado: exige cuenta propia y solo devuelve órdenes del dueño', async () => {
    const { app } = await build(true);
    await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-own-5'));
    expect((await request(app).get('/orders/intents').set(bearer('a@x.com'))).status).toBe(400); // accountId requerido
    expect((await request(app).get(`/orders/intents?accountId=${ACC_A}`)).status).toBe(401);
    expect((await request(app).get(`/orders/intents?accountId=${ACC_A}`).set(bearer('b@x.com'))).status).toBe(404);
    const own = await request(app).get(`/orders/intents?accountId=${ACC_A}`).set(bearer('a@x.com'));
    expect(own.body.data.map((i: any) => i.clientOrderId)).toEqual(['order-own-5']);
  });
});

describe('tubería: crear → revisar → confirmar → transmitir → consultar estado → conciliar (L0–L1)', () => {
  async function run(app: express.Express, port: BrokerAdapterPort, clientOrderId: string, filled: boolean) {
    const created = await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, clientOrderId));
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('CREATED'); // crear NO transmite
    expect(port.submitOrder).not.toHaveBeenCalled();
    const id = created.body.data.id as string;

    const review = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
    expect(review.status).toBe(200); // revisar/confirmar: resumen y token, todavía sin transmitir
    expect(review.body.data.summary).toMatchObject({ optionSymbol: 'AAPL301220P00220000', contractsCount: 1, limitPriceCents: 350, requiredCollateralCents: 2_200_000 });
    expect(port.submitOrder).not.toHaveBeenCalled();

    const sent = await request(app).post(`/orders/intents/${id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: review.body.data.confirmationToken });
    expect(sent.status).toBe(200);
    const queried = await request(app).get(`/orders/intents/by-id/${id}`).set(bearer('a@x.com'));
    expect(queried.body.data).toMatchObject({ status: 'ACCEPTED', brokerOrderId: 'BRK-1' });

    if (filled) (port.getOrderStatus as any).mockResolvedValueOnce({ clientOrderId, brokerOrderId: 'BRK-1', status: 'FILLED', provenance: 'BROKER_RESPONSE', filledQuantity: 1, filledAvgPriceCents: 350 });
    return { id, reconcile: () => request(app).post(`/orders/intents/${id}/reconcile`).set(bearer('a@x.com')).send({}) };
  }

  it('con la compuerta abierta (solo en la prueba): el ciclo completo acredita la prima una sola vez', async () => {
    const { app, port, repo } = await build(true);
    const { id, reconcile } = await run(app, port, 'order-pipe-1', true);
    const first = await reconcile();
    expect(first.status).toBe(200);
    expect(first.body.data.intent).toMatchObject({ status: 'FILLED', filledQuantity: 1, filledAvgPriceCents: 350 });
    const again = await reconcile(); // conciliar de nuevo no duplica el movimiento
    expect(again.status).toBe(200);
    const credits = (await repo.listLedgerEntries(ACC_A)).filter((e) => e.movementType === 'CREDIT_PREMIUM');
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amountCents).toBe(35_000);
    expect((await request(app).get(`/orders/intents/by-id/${id}`).set(bearer('a@x.com'))).body.data.status).toBe('FILLED');
  });

  it('con la compuerta cerrada (como en la composición real): transmitir, conciliar y cancelar responden 403 y no tocan el broker', async () => {
    const { app, port } = await build(false);
    const created = await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-pipe-2'));
    const id = created.body.data.id as string;
    const review = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
    expect(review.status).toBe(200); // crear, revisar y confirmar no transmiten: siguen disponibles
    for (const step of ['submit', 'reconcile', 'cancel']) {
      const r = await request(app).post(`/orders/intents/${id}/${step}`).set(bearer('a@x.com')).send({ confirmationToken: review.body.data.confirmationToken });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('TRANSMISSION_DISABLED');
    }
    expect(port.preflightOrder).not.toHaveBeenCalled();
    expect(port.submitOrder).not.toHaveBeenCalled();
    expect(port.cancelOrder).not.toHaveBeenCalled();
  });
});
