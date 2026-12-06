import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService, JournalUnavailableError } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { issueConfirmationToken, verifyConfirmationToken } from '../../projects/rest-api/options_api/src/security/confirmationToken.js';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// DOBLES: adaptador y almacenes simulados. Nada se transmite a un broker real.
const KEY = 'synthetic-session-signing-key-001';
const ACC_A = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const ACC_B = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';

const adapter = () => {
  const submit = vi.fn(async (intent: any) => ({ status: 'ACCEPTED' as const, clientOrderId: intent.clientOrderId, brokerOrderId: 'BRK-1', provenance: 'TEST_DOUBLE' as const }));
  return {
    submit,
    port: {
      brokerId: 'ALPACA',
      preflightOrder: vi.fn(async () => ({ passed: true })),
      submitOrder: submit,
      getOrderStatus: vi.fn(async (c: string) => ({ clientOrderId: c, status: 'ACCEPTED' as const, filledQuantity: 0 })),
      getAccount: vi.fn(), cancelOrder: vi.fn(),
    } as unknown as BrokerAdapterPort,
  };
};

async function build(opts: { journal?: (i: any) => Promise<boolean> } = {}) {
  const repo = new InMemoryF2ARepository();
  for (const [id, user, email] of [[ACC_A, 'u-a', 'a@x.com'], [ACC_B, 'u-b', 'b@x.com']] as const) {
    await repo.save({ id, userId: user, ownerEmail: email, datastore: 'POSTGRES_SUPABASE', broker: 'ALPACA', accountNumber: `PA-${user}`, environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' });
  }
  const a = adapter();
  const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', a.port]]), undefined, undefined, opts.journal);
  const resolveCredentials = vi.fn(async (p: { email: string; accountId: string }) => {
    const owner = { [ACC_A]: 'a@x.com', [ACC_B]: 'b@x.com' }[p.accountId];
    if (owner !== p.email) return { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const };
    return { ok: true as const, credentials: { apiKey: `KEY_OF_${owner}`, secretKey: 'SEC' } };
  });
  const service = new OrderIntentService(repo, repo, repo);
  const controller = new OrderIntentController(service, exec, undefined, { signingKey: KEY, resolveCredentials }, pipelineTestOptionsPolicy());
  const app = express();
  app.use(express.json());
  app.use('/orders', createOrderIntentRouter(controller));
  return { app, repo, a, exec, resolveCredentials, service };
}

const intentBody = (accountId: string, clientOrderId: string, extra: object = {}) => ({
  clientOrderId, accountId, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00220000',
  orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 22000, limitPriceCents: 350, orderType: 'LIMIT', ...extra,
});
const bearer = (email: string) => ({ Authorization: `Bearer ${issueAccessToken(email, KEY)}` });

describe('transmitir exige usuario autenticado, cuenta propia y confirmación explícita', () => {
  it('sin token: 401 y no se contacta al broker', async () => {
    const { app, a } = await build();
    const c = await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-1'));
    expect(c.status).toBe(201);
    const id = c.body.data.id;
    expect((await request(app).post(`/orders/intents/${id}/submit`).send({})).status).toBe(401);
    expect((await request(app).post(`/orders/intents/${id}/confirm`).send({})).status).toBe(401);
    expect(a.submit).not.toHaveBeenCalled();
  });

  it('sin confirmación: 409 CONFIRMATION_REQUIRED aunque el usuario sea el dueño', async () => {
    const { app, a } = await build();
    const id = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-2'))).body.data.id;
    const r = await request(app).post(`/orders/intents/${id}/submit`).set(bearer('a@x.com')).send({});
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(a.submit).not.toHaveBeenCalled();
  });

  it('flujo completo: preparar → confirmar → transmitir con las credenciales de LA cuenta (se ignoran las del cuerpo)', async () => {
    const { app, a, resolveCredentials } = await build();
    const id = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-3'))).body.data.id;
    const conf = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
    expect(conf.status).toBe(200);
    expect(conf.body.data.summary).toMatchObject({ optionSymbol: 'AAPL301220P00220000', contractsCount: 1, limitPriceCents: 350 });
    const sent = await request(app).post(`/orders/intents/${id}/submit`).set(bearer('a@x.com'))
      .send({ confirmationToken: conf.body.data.confirmationToken, credentials: { apiKey: 'KEY_DEL_CUERPO', secretKey: 'X' } });
    expect(sent.status).toBe(200);
    expect(resolveCredentials).toHaveBeenCalledWith(expect.objectContaining({ email: 'a@x.com', accountId: ACC_A }));
    const usedCreds = (a.port.preflightOrder as any).mock.calls[0][1];
    expect(usedCreds).toMatchObject({ apiKey: 'KEY_OF_a@x.com', paper: true });
    expect(JSON.stringify((a.port.submitOrder as any).mock.calls)).not.toContain('KEY_DEL_CUERPO');
  });

  it('dos usuarios: B no confirma, no transmite ni concilia la orden de A; no recibe las llaves de A', async () => {
    const { app, a } = await build();
    const id = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-4'))).body.data.id;
    const confA = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
    for (const path of ['confirm', 'submit', 'reconcile']) {
      const r = await request(app).post(`/orders/intents/${id}/${path}`).set(bearer('b@x.com')).send({ confirmationToken: confA.body.data.confirmationToken });
      expect(r.status).toBe(404); // ni siquiera revela que la orden existe
    }
    expect(a.submit).not.toHaveBeenCalled();
  });

  it('el token de una orden no sirve para otra ni tras cambiar sus datos', async () => {
    const { app, a } = await build();
    const id1 = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-5a'))).body.data.id;
    const id2 = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-5b', { strikeCents: 10000, contractsCount: 2, optionSymbol: 'AAPL301220P00100000' }))).body.data.id;
    const conf1 = await request(app).post(`/orders/intents/${id1}/confirm`).set(bearer('a@x.com')).send({});
    const r = await request(app).post(`/orders/intents/${id2}/submit`).set(bearer('a@x.com')).send({ confirmationToken: conf1.body.data.confirmationToken });
    expect(r.status).toBe(409);
    expect(a.submit).not.toHaveBeenCalled();
  });

  it('conciliar usa las credenciales resueltas de la cuenta y no pide confirmación', async () => {
    const { app } = await build();
    const id = (await request(app).post('/orders/intents').set(bearer('a@x.com')).send(intentBody(ACC_A, 'order-custody-6'))).body.data.id;
    const conf = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
    await request(app).post(`/orders/intents/${id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: conf.body.data.confirmationToken });
    const r = await request(app).post(`/orders/intents/${id}/reconcile`).set(bearer('a@x.com')).send({});
    expect(r.status).toBe(200);
  });
});

describe('confirmationToken', () => {
  const intent = { id: 'i1', accountId: 'acc', broker: 'ALPACA', optionSymbol: 'S', orderAction: 'SELL_TO_OPEN', contractsCount: 1, limitPriceCents: 350 };
  it('liga usuario, datos exactos y vigencia', () => {
    const t = issueConfirmationToken(intent, 'A@x.com', KEY, 60, 1_000_000);
    expect(verifyConfirmationToken(t, intent, 'a@x.com', KEY, 1_000_000)).toBe(true);
    expect(verifyConfirmationToken(t, { ...intent, limitPriceCents: 351 }, 'a@x.com', KEY, 1_000_000)).toBe(false);
    expect(verifyConfirmationToken(t, { ...intent, contractsCount: 2 }, 'a@x.com', KEY, 1_000_000)).toBe(false);
    expect(verifyConfirmationToken(t, intent, 'b@x.com', KEY, 1_000_000)).toBe(false);
    expect(verifyConfirmationToken(t, intent, 'a@x.com', KEY, 1_000_000 + 61_000)).toBe(false);
    expect(verifyConfirmationToken(t, intent, 'a@x.com', 'otra-clave-otra-clave-0001', 1_000_000)).toBe(false);
    expect(verifyConfirmationToken(undefined, intent, 'a@x.com', KEY)).toBe(false);
  });
});

describe('registro durable previo al envío (write-ahead) y de cada desenlace', () => {
  const prepared = async (opts: Parameters<typeof build>[0]) => {
    const ctx = await build(opts);
    const created = await ctx.service.createIntent({ ...intentBody(ACC_A, `wal-order-${Math.random().toString(36).slice(2)}`) } as any, 'u-a');
    return { ...ctx, intentId: created.intent.id };
  };
  const creds = { apiKey: 'k', secretKey: 's', paper: true as const };

  it('sin almacén durable no se transmite: la intención vuelve a CREATED y el broker no se contacta', async () => {
    const { exec, a, repo, intentId } = await prepared({ journal: async () => false });
    await expect(exec.submitOrder(intentId, creds)).rejects.toBeInstanceOf(JournalUnavailableError);
    expect(a.submit).not.toHaveBeenCalled();
    expect((await repo.findIntentById(intentId))?.status).toBe('CREATED');
  });

  it('SUBMITTED queda registrado ANTES del POST y el desenlace después', async () => {
    const order: string[] = [];
    const { exec, a, intentId } = await prepared({ journal: async (i) => { order.push(`journal:${i.status}`); return true; } });
    a.submit.mockImplementationOnce(async (i: any) => { order.push('POST'); return { status: 'ACCEPTED' as const, clientOrderId: i.clientOrderId, brokerOrderId: 'B', provenance: 'TEST_DOUBLE' as const }; });
    const r = await exec.submitOrder(intentId, creds);
    expect(order).toEqual(['journal:SUBMITTED', 'POST', 'journal:ACCEPTED']);
    expect(r.journalDurable).toBe(true);
  });

  it('UNKNOWN: si el desenlace no pudo registrarse se informa (journalDurable=false) y el bloqueo de cuenta sigue en memoria', async () => {
    let calls = 0;
    const { exec, a, repo, intentId } = await prepared({ journal: async () => (++calls === 1) }); // el registro previo sí, el posterior no
    a.submit.mockResolvedValueOnce({ status: 'UNKNOWN' as const, clientOrderId: 'x', errorMessage: 'timeout' });
    const r = await exec.submitOrder(intentId, creds);
    expect(r.intent.status).toBe('UNKNOWN');
    expect(r.journalDurable).toBe(false);
    expect((await repo.findIntentById(intentId))?.status).toBe('UNKNOWN');
    // Sin reenvío automático: otra orden de la misma cuenta queda bloqueada.
    const second = await exec['orderRepo'].create({ ...(await repo.findIntentById(intentId))!, id: 'second', clientOrderId: 'second', status: 'CREATED' } as any);
    await expect(exec.submitOrder(second.id, creds)).rejects.toThrow(/UNKNOWN/);
  });
});
