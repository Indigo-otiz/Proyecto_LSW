import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort, BrokerOrderIntent } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService, InvalidOrderStateTransitionError, AccountLockedUnknownOrderError } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { IbkrUnifiedBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js';
import { IbkrTwsBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js';
import { IbkrGatewayBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrGatewayAdapter.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// DOBLES (L0–L1). Sin brokers reales ni credenciales reales. No es certificación de broker.
const KEY = 'synthetic-session-signing-key-001';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const bearer = (email: string) => ({ Authorization: `Bearer ${issueAccessToken(email, KEY)}` });
const creds = { apiKey: 'K', secretKey: 'S', paper: true as const };

async function seed(over: Partial<BrokerOrderIntent> = {}, cancel: BrokerAdapterPort['cancelOrder'] = async () => true, status?: any) {
  const repo = new InMemoryF2ARepository();
  await repo.save({ id: ACC, userId: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-1', environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' });
  const collateral = over.requiredCollateralCents ?? 0;
  if (collateral > 0) await repo.reserveCash(ACC, collateral);
  const now = '2026-11-17T12:00:00.000Z';
  const intent = await repo.create({
    id: 'int-1', clientOrderId: 'order-cancel-1', accountId: ACC, ownerRef: 'a@x.com', broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL',
    optionSymbol: 'AAPL301220P00220000', orderAction: 'SELL_TO_OPEN', contractsCount: 3, strikeCents: 22000, limitPriceCents: 350, orderType: 'LIMIT',
    requiredCollateralCents: 0, requiredShares: 0, status: 'ACCEPTED', brokerOrderId: 'BRK-1', filledQuantity: 0, filledAvgPriceCents: null,
    lastErrorMessage: null, createdAt: now, updatedAt: now, ...over,
  } as BrokerOrderIntent);
  const getOrderStatus = vi.fn(status ?? (async (c: string) => ({ clientOrderId: c, brokerOrderId: 'BRK-1', status: 'CANCELLED' as const, provenance: 'BROKER_RESPONSE' as const, filledQuantity: over.filledQuantity ?? 0 })));
  const port = { brokerId: 'ALPACA', preflightOrder: vi.fn(), submitOrder: vi.fn(), getOrderStatus, getAccount: vi.fn(), cancelOrder: vi.fn(cancel) } as unknown as BrokerAdapterPort;
  const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', port]]));
  return { repo, exec, port, intent, getOrderStatus };
}
const released = async (repo: InMemoryF2ARepository) => (await repo.listLedgerEntries(ACC)).filter((e) => e.movementType === 'RELEASE_COLLATERAL');

describe('4.9 cancelación explícita, confirmada por el broker (diseño §14.8-A)', () => {
  it('SELL_TO_OPEN sin ejecutar: libera todo el colateral solo tras la confirmación del broker', async () => {
    const { repo, exec, getOrderStatus } = await seed({ requiredCollateralCents: 6_600_000 - 1_000_000 });
    const r = await exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: true, releasedCollateralCents: 5_600_000, intent: { status: 'CANCELLED' } });
    expect(getOrderStatus).toHaveBeenCalledWith('order-cancel-1', creds, 'BRK-1'); // se consulta por el id real del broker
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(0);
  });

  it('STO parcial y luego cancelación: libera solo el colateral de lo no ejecutado', async () => {
    const { repo, exec } = await seed({ requiredCollateralCents: 300, filledQuantity: 1 }); // 1 de 3 ejecutado
    const r = await exec.cancelOrder('int-1', creds);
    expect(r.releasedCollateralCents).toBe(200);
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(100); // lo ejecutado conserva su colateral
  });

  it('BUY_TO_CLOSE parcial y luego cancelación: no libera nada (las posiciones no cerradas siguen reservadas)', async () => {
    // La apertura original conserva su colateral reservado; el cierre no reserva uno propio.
    const { repo, exec } = await seed({ orderAction: 'BUY_TO_CLOSE', filledQuantity: 1, requiredCollateralCents: 0 });
    await repo.reserveCash(ACC, 2_200_000); // colateral de la posición original, aún abierta
    const r = await exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: true, releasedCollateralCents: 0, intent: { status: 'CANCELLED' } });
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(2_200_000);
    expect(await released(repo)).toHaveLength(0);
  });

  it('C-CANCEL-FILL: un fill 0→1 llegó entre la última conciliación y la cancelación: no se libera nada y queda pendiente', async () => {
    const { repo, exec } = await seed({ requiredCollateralCents: 300, filledQuantity: 0 }, async () => true,
      async (c: string) => ({ clientOrderId: c, brokerOrderId: 'BRK-1', status: 'CANCELLED', provenance: 'BROKER_RESPONSE', filledQuantity: 1 }));
    const r = await exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: false, releasedCollateralCents: 0, pendingReconciliation: true, intent: { status: 'ACCEPTED' } });
    expect(r.reason).toMatch(/difiere/);
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(300); // ni un centavo liberado
    expect(await released(repo)).toHaveLength(0);
    const again = await exec.cancelOrder('int-1', creds); // reintentar tampoco libera ni duplica
    expect(again).toMatchObject({ cancelled: false, pendingReconciliation: true });
    expect(await released(repo)).toHaveLength(0);
  });

  it('C-CANCEL-FILL: identidad de la orden discrepante o ausente, o cantidad inválida: no se libera nada', async () => {
    const cases: Array<[string, object]> = [
      ['identificador distinto', { brokerOrderId: 'OTRA-ORDEN', filledQuantity: 0 }],
      ['sin identificador', { brokerOrderId: null, filledQuantity: 0 }],
      ['cantidad mayor que lo pedido', { brokerOrderId: 'BRK-1', filledQuantity: 9 }],
      ['cantidad no entera', { brokerOrderId: 'BRK-1', filledQuantity: 1.5 }],
    ];
    for (const [label, over] of cases) {
      const { repo, exec } = await seed({ requiredCollateralCents: 300 }, async () => true,
        async (c: string) => ({ clientOrderId: c, status: 'CANCELLED', provenance: 'BROKER_RESPONSE', ...over }));
      const r = await exec.cancelOrder('int-1', creds);
      expect(r, label).toMatchObject({ cancelled: false, releasedCollateralCents: 0, pendingReconciliation: true, intent: { status: 'ACCEPTED' } });
      expect((await repo.getAccountCash(ACC))?.reservedCollateralCents, label).toBe(300);
      expect(await released(repo), label).toHaveLength(0);
    }
  });

  it('C-CANCEL-FILL: BUY_TO_CLOSE con un fill no registrado tampoco se cierra como cancelada (el débito y la liberación son de 4.8)', async () => {
    const { repo, exec } = await seed({ orderAction: 'BUY_TO_CLOSE', filledQuantity: 0 }, async () => true,
      async (c: string) => ({ clientOrderId: c, brokerOrderId: 'BRK-1', status: 'CANCELLED', provenance: 'BROKER_RESPONSE', filledQuantity: 1 }));
    const r = await exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: false, pendingReconciliation: true, intent: { status: 'ACCEPTED' } });
    expect(await released(repo)).toHaveLength(0);
  });

  it('conciliar una orden cancelada con ejecución parcial no libera el colateral completo: UNKNOWN sin liberar', async () => {
    const { repo, exec } = await seed({ requiredCollateralCents: 300 }, async () => true,
      async (c: string) => ({ clientOrderId: c, brokerOrderId: 'BRK-1', status: 'CANCELLED', provenance: 'BROKER_RESPONSE', filledQuantity: 1 }));
    const r = await exec.reconcileOrder('int-1', creds);
    expect(r.intent.status).toBe('UNKNOWN');
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(300);
    expect(await released(repo)).toHaveLength(0);
  });

  it('solicitud aceptada pero el broker aún no la confirma: no se libera nada y la orden no cambia', async () => {
    const { repo, exec } = await seed({ requiredCollateralCents: 300 }, async () => true, async (c: string) => ({ clientOrderId: c, status: 'ACCEPTED', provenance: 'BROKER_RESPONSE', filledQuantity: 0 }));
    const r = await exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: false, releasedCollateralCents: 0, intent: { status: 'ACCEPTED' } });
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(300);
  });

  it('una cancelación que no es del broker (doble) no cuenta como confirmada', async () => {
    const { exec } = await seed({ requiredCollateralCents: 300 }, async () => true, async (c: string) => ({ clientOrderId: c, status: 'CANCELLED', provenance: 'TEST_DOUBLE', filledQuantity: 0 }));
    expect((await exec.cancelOrder('int-1', creds)).cancelled).toBe(false);
  });

  it('cancelación ambigua (el broker no responde): UNKNOWN, colateral conservado y cuenta bloqueada', async () => {
    const { repo, exec } = await seed({ requiredCollateralCents: 300 }, async () => { throw new Error('timeout'); });
    const r = await exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: false, releasedCollateralCents: 0, intent: { status: 'UNKNOWN' } });
    expect((await repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(300);
    const now = '2026-11-17T12:01:00.000Z';
    await repo.create({ ...(r.intent as BrokerOrderIntent), id: 'int-2', clientOrderId: 'order-cancel-2', status: 'CREATED', requiredCollateralCents: 0, createdAt: now, updatedAt: now });
    await expect(exec.submitOrder('int-2', creds)).rejects.toBeInstanceOf(AccountLockedUnknownOrderError);
  });

  it('el broker rechaza la cancelación (p. ej. ya ejecutada): sin cambios; cancelar de nuevo no duplica la liberación', async () => {
    const refused = await seed({ requiredCollateralCents: 300 }, async () => false);
    expect(await refused.exec.cancelOrder('int-1', creds)).toMatchObject({ cancelled: false, releasedCollateralCents: 0 });

    const ok = await seed({ requiredCollateralCents: 300 });
    await ok.exec.cancelOrder('int-1', creds);
    expect(await ok.exec.cancelOrder('int-1', creds)).toMatchObject({ cancelled: true, releasedCollateralCents: 0 });
    expect(await released(ok.repo)).toHaveLength(1);
  });

  it('solo se cancela una orden aceptada con identificador del broker; no se cancela automáticamente', async () => {
    for (const over of [{ status: 'CREATED' as const }, { status: 'UNKNOWN' as const }, { status: 'FILLED' as const }, { brokerOrderId: null }]) {
      const { exec, port } = await seed(over);
      await expect(exec.cancelOrder('int-1', creds)).rejects.toBeInstanceOf(InvalidOrderStateTransitionError);
      expect(port.cancelOrder).not.toHaveBeenCalled();
    }
  });
});

describe('C-RECONCILE-PARCIAL: conciliar una cancelación/rechazo no libera colateral sin identidad, procedencia y cantidad consistentes', () => {
  const status = (over: object) => async (c: string) => ({ clientOrderId: c, brokerOrderId: 'BRK-1', status: 'CANCELLED', provenance: 'BROKER_RESPONSE', filledQuantity: 0, ...over });
  const run = async (intentOver: Partial<BrokerOrderIntent>, brokerOver: object) => {
    const ctx = await seed({ requiredCollateralCents: 300, ...intentOver }, async () => true, status(brokerOver));
    const result = await ctx.exec.reconcileOrder('int-1', creds);
    return { ...ctx, result, reserved: (await ctx.repo.getAccountCash(ACC))?.reservedCollateralCents, entries: await released(ctx.repo) };
  };

  it('journal con 1 ejecutado y el broker devuelve CANCELLED con 0 (observación rezagada): colateral íntegro, UNKNOWN', async () => {
    const r = await run({ filledQuantity: 1 }, { filledQuantity: 0 });
    expect(r.result.intent.status).toBe('UNKNOWN');
    expect(r.reserved).toBe(300);
    expect(r.entries).toHaveLength(0);
  });

  it('CANCELLED sin cantidad (filledQuantity ausente): colateral íntegro, UNKNOWN', async () => {
    const r = await run({}, { filledQuantity: undefined });
    expect(r.result.intent.status).toBe('UNKNOWN');
    expect(r.reserved).toBe(300);
    expect(r.entries).toHaveLength(0);
  });

  it('cantidad no entera o mayor que lo pedido: colateral íntegro, UNKNOWN', async () => {
    for (const filledQuantity of [1.5, 9, -1]) {
      const r = await run({}, { filledQuantity });
      expect(r.result.intent.status, String(filledQuantity)).toBe('UNKNOWN');
      expect(r.reserved).toBe(300);
      expect(r.entries).toHaveLength(0);
    }
  });

  it('brokerOrderId distinto o ausente: no se acredita; la orden no cambia y no se libera nada', async () => {
    for (const brokerOrderId of ['OTRA-ORDEN', null]) {
      const r = await run({}, { brokerOrderId });
      expect(r.result.intent.status, String(brokerOrderId)).toBe('ACCEPTED');
      expect(r.result.reconciliation.status).toBe('UNKNOWN');
      expect(r.reserved).toBe(300);
      expect(r.entries).toHaveLength(0);
    }
  });

  it('procedencia ausente o de un doble: no se acredita y no se libera nada', async () => {
    for (const provenance of [undefined, 'TEST_DOUBLE', 'LOCAL']) {
      const r = await run({}, { provenance });
      expect(r.result.intent.status, String(provenance)).toBe('ACCEPTED');
      expect(r.reserved).toBe(300);
      expect(r.entries).toHaveLength(0);
    }
  });

  it('REJECTED después de un fill previo (registrado o del broker): no libera el colateral, UNKNOWN', async () => {
    const a = await run({ filledQuantity: 1 }, { status: 'REJECTED', filledQuantity: 1 });
    expect(a.result.intent.status).toBe('UNKNOWN');
    expect(a.reserved).toBe(300);
    expect(a.entries).toHaveLength(0);
    const b = await run({}, { status: 'REJECTED', filledQuantity: 1 });
    expect(b.result.intent.status).toBe('UNKNOWN');
    expect(b.entries).toHaveLength(0);
  });

  it('repetir la conciliación pendiente no escribe ningún movimiento', async () => {
    const r = await run({ filledQuantity: 1 }, { filledQuantity: 0 });
    await r.exec.reconcileOrder('int-1', creds);
    await r.exec.reconcileOrder('int-1', creds);
    expect(await released(r.repo)).toHaveLength(0);
    expect((await r.repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(300);
  });

  it('caso consistente sin fills (identidad, procedencia y 0=0): libera una sola vez aunque se repita', async () => {
    const r = await run({}, { filledQuantity: 0 });
    expect(r.result.intent.status).toBe('CANCELLED');
    expect(r.entries).toHaveLength(1);
    expect(r.reserved).toBe(0);
    await r.exec.reconcileOrder('int-1', creds);
    expect(await released(r.repo)).toHaveLength(1); // sin doble ledger
  });

  it('REJECTED limpio (sin fills, misma orden, del broker) libera una vez', async () => {
    const r = await run({}, { status: 'REJECTED', filledQuantity: 0 });
    expect(r.result.intent.status).toBe('REJECTED');
    expect(r.entries).toHaveLength(1);
  });
});

describe('4.9 ruta de cancelación: autenticada y solo del dueño', () => {
  it('sin token 401; otro usuario 404; el dueño cancela con las credenciales de su cuenta', async () => {
    const { repo, exec, port } = await seed({ requiredCollateralCents: 300 });
    const resolveCredentials = vi.fn(async (p: { email: string }) => (p.email === 'a@x.com' ? { ok: true as const, credentials: { apiKey: 'K_A', secretKey: 'S' } } : { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const }));
    const app = express();
    app.use(express.json());
    app.use('/orders', createOrderIntentRouter(new OrderIntentController(new OrderIntentService(repo, repo, repo), exec, undefined, { signingKey: KEY, resolveCredentials }, pipelineTestOptionsPolicy())));
    expect((await request(app).post('/orders/intents/int-1/cancel').send({})).status).toBe(401);
    expect((await request(app).post('/orders/intents/int-1/cancel').set(bearer('b@x.com')).send({})).status).toBe(404);
    expect(port.cancelOrder).not.toHaveBeenCalled();
    const ok = await request(app).post('/orders/intents/int-1/cancel').set(bearer('a@x.com')).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ cancelled: true, releasedCollateralCents: 300 });
    expect(port.cancelOrder).toHaveBeenCalledWith('BRK-1', expect.objectContaining({ apiKey: 'K_A' }));
    expect((await request(app).post('/orders/intents/int-1/cancel').set(bearer('a@x.com')).send({})).status).toBe(200); // idempotente
  });
});

describe('5.1 canal IBKR explícito en la ejecución (TWS y Gateway no se mezclan)', () => {
  async function buildIbkr() {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: ACC, userId: 'a@x.com', broker: 'IBKR', accountNumber: 'DU111', environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' });
    const double = (tag: string) => ({
      brokerId: 'IBKR',
      preflightOrder: vi.fn(async () => ({ passed: true })),
      submitOrder: vi.fn(async (i: any) => ({ status: 'ACCEPTED' as const, clientOrderId: i.clientOrderId, brokerOrderId: tag, provenance: 'BROKER_RESPONSE' as const })),
      getOrderStatus: vi.fn(), getAccount: vi.fn(), cancelOrder: vi.fn(),
    });
    const tws = double('TWS-1'), gateway = double('GW-1');
    const unified = new IbkrUnifiedBrokerAdapter({ twsAdapter: tws as any, gatewayAdapter: gateway as any });
    const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['IBKR', unified]]));
    const resolveCredentials = vi.fn(async () => ({ ok: true as const, credentials: { apiKey: 'DU111', secretKey: 'S' } }));
    const app = express();
    app.use(express.json());
    app.use('/orders', createOrderIntentRouter(new OrderIntentController(new OrderIntentService(repo, repo, repo), exec, undefined, { signingKey: KEY, resolveCredentials }, pipelineTestOptionsPolicy())));
    const create = async (clientOrderId: string) => {
      const c = await request(app).post('/orders/intents').set(bearer('a@x.com')).send({ clientOrderId, accountId: ACC, broker: 'IBKR', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00220000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 22000, limitPriceCents: 350, orderType: 'LIMIT' });
      const id = c.body.data.id as string;
      const conf = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer('a@x.com')).send({});
      return { id, token: conf.body.data.confirmationToken as string };
    };
    return { app, tws, gateway, create };
  }

  it('sin canal no se transmite; con TWS solo se usa TWS; con GATEWAY solo el Gateway', async () => {
    const { app, tws, gateway, create } = await buildIbkr();
    const a = await create('order-ibkr-tws');
    const missing = await request(app).post(`/orders/intents/${a.id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: a.token });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('IBKR_CHANNEL_REQUIRED');
    const invalid = await request(app).post(`/orders/intents/${a.id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: a.token, ibkrChannel: 'AUTO' });
    expect(invalid.status).toBe(400);
    expect(tws.submitOrder).not.toHaveBeenCalled();
    expect(gateway.submitOrder).not.toHaveBeenCalled();

    expect((await request(app).post(`/orders/intents/${a.id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: a.token, ibkrChannel: 'TWS' })).status).toBe(200);
    expect(tws.submitOrder).toHaveBeenCalledTimes(1);
    expect(tws.preflightOrder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ ibkrChannel: 'TWS' }));
    expect(gateway.submitOrder).not.toHaveBeenCalled(); // TWS no cae al Gateway

    const b = await create('order-ibkr-gw');
    expect((await request(app).post(`/orders/intents/${b.id}/submit`).set(bearer('a@x.com')).send({ confirmationToken: b.token, ibkrChannel: 'GATEWAY' })).status).toBe(200);
    expect(gateway.submitOrder).toHaveBeenCalledTimes(1);
    expect(tws.submitOrder).toHaveBeenCalledTimes(1); // y el Gateway no cae a TWS
  });

  it('conciliar y cancelar también exigen el canal', async () => {
    const { app, create } = await buildIbkr();
    const a = await create('order-ibkr-rec');
    for (const step of ['reconcile', 'cancel']) {
      const r = await request(app).post(`/orders/intents/${a.id}/${step}`).set(bearer('a@x.com')).send({});
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('IBKR_CHANNEL_REQUIRED');
    }
  });
});

describe('4.4 conciliación por identificador real del broker (D0-08/09)', () => {
  const orderOf = (over: object) => ({ items: [{ orderId: 7, permId: 99887, status: 'Submitted', filled: 0, totalQuantity: 2, ...over }] });
  const tws = (data: object) => new IbkrTwsBrokerAdapter({ transport: { read: vi.fn(async () => data) } as any });

  it('TWS encuentra la orden por permId u orderId, no por el clientOrderId', async () => {
    const adapter = tws(orderOf({}));
    expect(await adapter.getOrderStatus('order-client-1', creds, '99887')).toMatchObject({ brokerOrderId: '99887', status: 'ACCEPTED', provenance: 'BROKER_RESPONSE' });
    expect((await adapter.getOrderStatus('order-client-1', creds, '7')).brokerOrderId).toBe('99887');
    expect(await adapter.getOrderStatus('99887', creds)).toMatchObject({ status: 'UNKNOWN' }); // sin id del broker no se adivina
    expect(await adapter.getOrderStatus('order-client-1', creds, '555')).toMatchObject({ status: 'UNKNOWN' });
  });

  it('TWS: fill con precio; Filled sin precio no inventa uno; Inactive o desconocido nunca es aceptado', async () => {
    expect(await tws(orderOf({ status: 'Filled', filled: 2, avgFillPrice: 3.5 })).getOrderStatus('c', creds, '99887')).toMatchObject({ status: 'FILLED', filledQuantity: 2, filledAvgPriceCents: 350 });
    const noPrice = await tws(orderOf({ status: 'Filled', filled: 2 })).getOrderStatus('c', creds, '99887');
    expect(noPrice.status).toBe('FILLED');
    expect(noPrice.filledAvgPriceCents).toBeUndefined(); // la guarda D3 del servicio lo rechazará; nunca se fabrica
    expect((await tws(orderOf({ status: 'Inactive' })).getOrderStatus('c', creds, '99887')).status).toBe('UNKNOWN');
    expect((await tws(orderOf({ status: 'Cancelled' })).getOrderStatus('c', creds, '99887')).status).toBe('CANCELLED');
    expect((await tws(orderOf({ status: 'Submitted', filled: 1 })).getOrderStatus('c', creds, '99887')).status).toBe('PARTIALLY_FILLED');
  });

  it('Gateway: consulta por el id del Gateway y un estado no reconocido es UNKNOWN, no PENDING/aceptado', async () => {
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ order_id: 'GW-9', status: 'weird_state' }) }; });
    const gw = new IbkrGatewayBrokerAdapter({ defaultBaseUrl: 'https://localhost:5000/v1/api', fetchFn: fetchFn as any });
    const r = await gw.getOrderStatus('order-client-1', creds, 'GW-9');
    expect(urls[0]).toContain('/iserver/account/order/GW-9');
    expect(urls[0]).not.toContain('order-client-1');
    expect(r.status).toBe('UNKNOWN');
  });
});

describe('C-RECONCILE-IDENTIDAD: sin identidad ligada a la intención no se libera colateral ni se acredita caja', () => {
  const resp = (over: object) => async () => ({ clientOrderId: 'order-cancel-1', brokerOrderId: 'BRK-1', status: 'CANCELLED', provenance: 'BROKER_RESPONSE', filledQuantity: 0, ...over });
  const run = async (intentOver: Partial<BrokerOrderIntent>, brokerOver: object) => {
    const ctx = await seed({ requiredCollateralCents: 300, ...intentOver }, async () => true, resp(brokerOver));
    const result = await ctx.exec.reconcileOrder('int-1', creds);
    const cash = await ctx.repo.getAccountCash(ACC);
    const ledger = await ctx.repo.listLedgerEntries(ACC);
    return { result, reserved: cash?.reservedCollateralCents, total: cash?.totalCashCents, ledger };
  };

  it('brokerOrderId local nulo + respuesta de OTRA orden (id y clientOrderId ajenos): no libera nada', async () => {
    const r = await run({ brokerOrderId: null }, { clientOrderId: 'orden-B', brokerOrderId: 'OTRA-ORDEN' });
    expect(r.result.intent.status).toBe('ACCEPTED');
    expect(r.result.reconciliation.status).toBe('UNKNOWN');
    expect(r.reserved).toBe(300);
    expect(r.ledger.filter((e) => e.movementType === 'RELEASE_COLLATERAL')).toHaveLength(0);
  });

  it('brokerOrderId local nulo aunque la respuesta parezca propia (clientOrderId puede ser eco): no libera nada', async () => {
    const r = await run({ brokerOrderId: null }, {});
    expect(r.result.intent.status).toBe('ACCEPTED');
    expect(r.reserved).toBe(300);
    expect(r.ledger).toHaveLength(0);
  });

  it('id de broker correcto pero clientOrderId ajeno o ausente: no libera nada', async () => {
    for (const clientOrderId of ['orden-B', undefined]) {
      const r = await run({}, { clientOrderId });
      expect(r.result.intent.status, String(clientOrderId)).toBe('ACCEPTED');
      expect(r.reserved).toBe(300);
      expect(r.ledger.filter((e) => e.movementType === 'RELEASE_COLLATERAL')).toHaveLength(0);
    }
  });

  it('FILLED de otra orden (id local nulo, id ajeno o clientOrderId ajeno): no acredita prima ni toca la caja', async () => {
    for (const [intentOver, brokerOver] of [
      [{ brokerOrderId: null }, { brokerOrderId: 'OTRA-ORDEN', clientOrderId: 'orden-B' }],
      [{ brokerOrderId: null }, {}],
      [{}, { brokerOrderId: 'OTRA-ORDEN' }],
      [{}, { clientOrderId: 'orden-B' }],
    ] as const) {
      const r = await run(intentOver, { status: 'FILLED', filledQuantity: 1, filledAvgPriceCents: 350, ...brokerOver });
      expect(r.result.intent.status).toBe('ACCEPTED');
      expect(r.total).toBe(5_000_000);
      expect(r.ledger.filter((e) => e.movementType === 'CREDIT_PREMIUM')).toHaveLength(0);
    }
  });

  it('cancelación explícita con clientOrderId ajeno: no libera, queda pendiente de conciliación', async () => {
    const ctx = await seed({ requiredCollateralCents: 300 }, async () => true, resp({ clientOrderId: 'orden-B' }));
    const r = await ctx.exec.cancelOrder('int-1', creds);
    expect(r).toMatchObject({ cancelled: false, pendingReconciliation: true, releasedCollateralCents: 0 });
    expect((await ctx.repo.getAccountCash(ACC))?.reservedCollateralCents).toBe(300);
  });

  it('caso ligado (id de broker almacenado y clientOrderId propios): sigue liberando una vez', async () => {
    const r = await run({}, {});
    expect(r.result.intent.status).toBe('CANCELLED');
    expect(r.ledger.filter((e) => e.movementType === 'RELEASE_COLLATERAL')).toHaveLength(1);
  });
});
