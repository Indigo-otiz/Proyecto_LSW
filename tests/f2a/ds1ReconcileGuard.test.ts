import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerOrderIntent } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { issueAccessTokenV2 } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { InMemoryOrderJournal, createInMemoryStore, createOrderJournalRouter } from '../../projects/rest-api/options_api/src/journal/index.js';
import type { Datastore } from '../../projects/rest-api/options_api/src/journal/index.js';
import { createIsolatedOrdersRouter } from '../../projects/rest-api/options_api/src/services/f2a/isolated/isolatedOrdersRoot.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// v2-ds1-disposicion-manual-submitted · DS1-1 (OD-09, AC-G1…AC-G6): guarda de conciliación de una orden SUBMITTED huérfana
// (sin brokerOrderId). Solo dobles: almacenes en memoria y broker simulado; sin red, P-1 cerrada, caja fail-closed.
const KEY = 'synthetic-session-signing-key-001';
const ME = 'owner@x.com';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const DS: Datastore = 'MONGODB';
const headers = () => ({ Authorization: `Bearer ${issueAccessTokenV2(ME, DS, KEY)}` });
const body = (clientOrderId: string, over: Record<string, unknown> = {}) => ({
  clientOrderId, accountId: ACC, broker: 'ALPACA', strategyType: 'COVERED_CALL', symbol: 'SPY', optionSymbol: 'SPY261218C00500000',
  orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 50000, limitPriceCents: 150, orderType: 'LIMIT', ...over,
});
const account = (id: string) => ({ id, userId: ME, broker: 'ALPACA', accountNumber: `PA-${id.slice(0, 4)}`, environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' }) as any;

function setup() {
  const ports = {
    MONGODB: new InMemoryOrderJournal({ datastore: 'MONGODB', store: createInMemoryStore() }),
    POSTGRES_SUPABASE: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE', store: createInMemoryStore() }),
  };
  const sent: string[] = [];
  const adapter = {
    brokerId: 'ALPACA', getAccount: vi.fn(),
    preflightOrder: vi.fn(async () => ({ passed: true })),
    submitOrder: vi.fn(async (i: BrokerOrderIntent) => { sent.push(i.clientOrderId); return { status: 'ACCEPTED', clientOrderId: i.clientOrderId, brokerOrderId: `BRK-${i.clientOrderId}` }; }),
    getOrderStatus: vi.fn(),
    cancelOrder: vi.fn(async () => true),
  } as any;
  const repo = new InMemoryF2ARepository();
  const cash = {
    reserveCash: vi.spyOn(repo, 'reserveCash'), releaseCash: vi.spyOn(repo, 'releaseCash'), creditCash: vi.spyOn(repo, 'creditCash'),
    debitCash: vi.spyOn(repo, 'debitCash'), recordLedgerEntry: vi.spyOn(repo, 'recordLedgerEntry'),
  };
  const transitions = vi.spyOn(ports.MONGODB, 'transition');
  const router = createIsolatedOrdersRouter({
    optionsOrderPolicy: pipelineTestOptionsPolicy(),
    journalRouter: createOrderJournalRouter({ mode: 'isolated', ports, allowNonDurable: true }),
    adapters: new Map([['ALPACA', adapter]]) as any, cashReads: repo, accountRepo: repo, signingKey: KEY,
    resolveCredentials: async () => ({ ok: true, credentials: { apiKey: 'k', secretKey: 's' } }),
    shareReader: { getShares: async () => 1000 },
  });
  const app = express(); app.use(express.json()); app.use('/orders', router);
  const scope = { datastore: DS, ownerRef: ME, sid: 'sid-verifier' };
  const stored = async (id: string) => (await ports.MONGODB.getById(scope, id))!;
  const mutatedCash = () => Object.values(cash).some((s) => s.mock.calls.length > 0);
  /** Una orden huérfana: CREATED → SUBMITTED por escritura directa del almacén (un proceso que murió tras el write-ahead), sin brokerOrderId. */
  const orphan = async (clientOrderId: string) => {
    await repo.save(account(ACC));
    const created = await request(app).post('/orders/intents').set(headers()).send(body(clientOrderId));
    const id = created.body.data.id as string;
    const rec = await stored(id);
    await ports.MONGODB.transition(scope, id, { expectedRevision: rec.revision, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' });
    transitions.mockClear();
    return { id, clientOrderId, before: await stored(id) };
  };
  const reconcile = (id: string) => request(app).post(`/orders/intents/${id}/reconcile`).set(headers()).send({});
  const says = (reply: Record<string, unknown> | ((c: string) => Record<string, unknown>)) =>
    adapter.getOrderStatus.mockImplementation(async (c: string) => ({ filledQuantity: 0, ...(typeof reply === 'function' ? reply(c) : reply) }));
  return { ports, adapter, sent, repo, cash, transitions, app, stored, mutatedCash, orphan, reconcile, says };
}

const unchanged = async (t: ReturnType<typeof setup>, o: Awaited<ReturnType<ReturnType<typeof setup>['orphan']>>) => {
  const now = await t.stored(o.id);
  expect(now.intent.status).toBe('SUBMITTED');
  expect(now.intent.brokerOrderId ?? null).toBeNull();
  expect(now.revision).toBe(o.before.revision);
  expect(t.transitions).not.toHaveBeenCalled();
  expect(t.mutatedCash()).toBe(false);
};

describe('DS1-1 / OD-09: guarda de conciliación de una SUBMITTED huérfana (modo CAS)', () => {
  it('AC-G1: ACCEPTED sin brokerOrderId (doble) → la orden sigue SUBMITTED, la revisión no cambia y la cuenta sigue bloqueada', async () => {
    const t = setup(); const o = await t.orphan('ord-g1-aaaa');
    t.says((c) => ({ status: 'ACCEPTED', clientOrderId: c, provenance: 'BROKER_RESPONSE' }));
    const r = await t.reconcile(o.id);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).toMatch(/UNKNOWN/);        // diagnóstico «no acreditada» (P-6), no un ACCEPTED
    expect(JSON.stringify(r.body)).not.toMatch(/"status":"ACCEPTED"/);
    await unchanged(t, o);
    // la cuenta sigue bloqueada: otra orden no se transmite
    const second = await request(t.app).post('/orders/intents').set(headers()).send(body('ord-g1-bbbb'));
    const token = (await request(t.app).post(`/orders/intents/${second.body.data.id}/confirm`).set(headers()).send({})).body.data.confirmationToken;
    const submit = await request(t.app).post(`/orders/intents/${second.body.data.id}/submit`).set(headers()).send({ confirmationToken: token });
    expect(submit.status).toBe(423);
    expect(t.sent).toEqual([]);
  });

  it.each(['PENDING', 'FILLED', 'CANCELLED', 'REJECTED'])('AC-G1b: %s sin brokerOrderId → sin cambios y sin caja', async (status) => {
    const t = setup(); const o = await t.orphan(`ord-g1b-${status.toLowerCase()}`);
    t.says((c) => ({ status, clientOrderId: c, provenance: 'BROKER_RESPONSE', filledQuantity: status === 'FILLED' ? 1 : 0, filledAvgPriceCents: status === 'FILLED' ? 150 : undefined }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    await unchanged(t, o);
  });

  it.each(['TEST_DOUBLE', 'LOCAL', undefined])('AC-G2: ACCEPTED con brokerOrderId y procedencia %s → sin cambios', async (provenance) => {
    const t = setup(); const o = await t.orphan(`ord-g2-${String(provenance).toLowerCase()}`);
    t.says((c) => ({ status: 'ACCEPTED', clientOrderId: c, brokerOrderId: 'BRK-FORGED', ...(provenance ? { provenance } : {}) }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    await unchanged(t, o);
  });

  it('AC-G3: clientOrderId distinto del de la intención → sin cambios', async () => {
    const t = setup(); const o = await t.orphan('ord-g3-aaaa');
    t.says({ status: 'ACCEPTED', clientOrderId: 'otra-orden', brokerOrderId: 'BRK-OTRA', provenance: 'BROKER_RESPONSE' });
    expect((await t.reconcile(o.id)).status).toBe(200);
    await unchanged(t, o);
  });

  it.each([
    ['UNKNOWN con mensaje', { status: 'UNKNOWN', errorMessage: 'timeout' }],
    ['UNKNOWN por 404 sin forma certificada', { status: 'UNKNOWN', errorMessage: 'HTTP 404 order not found' }],
    ['UNKNOWN con procedencia del broker e identidad', { status: 'UNKNOWN', brokerOrderId: 'BRK-X', provenance: 'BROKER_RESPONSE' }],
  ])('AC-G4: %s → sin escritura: sigue SUBMITTED y elegible (la siguiente conciliación ligada la adopta)', async (_n, reply) => {
    const t = setup(); const o = await t.orphan(`ord-g4-${String(_n).length}`);
    t.says((c) => ({ clientOrderId: c, ...reply }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    await unchanged(t, o);
    // sigue elegible: una respuesta ligada posterior sí la adopta
    t.says((c) => ({ status: 'ACCEPTED', clientOrderId: c, brokerOrderId: `BRK-${c}`, provenance: 'BROKER_RESPONSE' }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    expect((await t.stored(o.id)).intent.status).toBe('ACCEPTED');
  });

  it('AC-G5: respuesta ligada ACCEPTED con brokerOrderId → adopción por CAS: solo la identidad; deja de ser huérfana', async () => {
    const t = setup(); const o = await t.orphan('ord-g5-aaaa');
    t.says((c) => ({ status: 'ACCEPTED', clientOrderId: c, brokerOrderId: `BRK-${c}`, provenance: 'BROKER_RESPONSE' }));
    const r = await t.reconcile(o.id);
    expect(r.status).toBe(200);
    const now = await t.stored(o.id);
    expect([now.intent.status, now.intent.brokerOrderId]).toEqual(['ACCEPTED', `BRK-${o.clientOrderId}`]);
    expect(now.revision).toBe(o.before.revision + 1);
    expect(t.transitions).toHaveBeenCalledTimes(1);
    expect(t.mutatedCash()).toBe(false);
    // ya no es huérfana: la guarda no vuelve a actuar y la conciliación normal sigue funcionando
    t.adapter.getOrderStatus.mockClear();
    expect((await t.reconcile(o.id)).status).toBe(200);
    expect(t.adapter.getOrderStatus).toHaveBeenCalledTimes(1);
  });

  it.each(['FILLED', 'CANCELLED', 'REJECTED', 'PENDING'])('AC-G5b: respuesta ligada %s → solo se adopta la identidad (ACCEPTED); el estado se procesa en la siguiente conciliación y no hay efecto de caja', async (status) => {
    const t = setup(); const o = await t.orphan(`ord-g5b-${status.toLowerCase()}`);
    t.says((c) => ({ status, clientOrderId: c, brokerOrderId: `BRK-${c}`, provenance: 'BROKER_RESPONSE', filledQuantity: status === 'FILLED' ? 1 : 0, filledAvgPriceCents: status === 'FILLED' ? 150 : undefined }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    const now = await t.stored(o.id);
    expect([now.intent.status, now.intent.brokerOrderId, now.intent.filledQuantity]).toEqual(['ACCEPTED', `BRK-${o.clientOrderId}`, 0]);
    expect(t.transitions).toHaveBeenCalledTimes(1);
    expect(t.mutatedCash()).toBe(false);
  });

  it.each(['   ', ''])('AC-G2b: brokerOrderId en blanco (%j) no es una identidad: sin cambios', async (blank) => {
    const t = setup(); const o = await t.orphan(`ord-g2b-${blank.length}`);
    t.says((c) => ({ status: 'ACCEPTED', clientOrderId: c, brokerOrderId: blank, provenance: 'BROKER_RESPONSE' }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    await unchanged(t, o);
  });

  it('AC-G5d: la adopción diferida informa ACCEPTED y solo escribe la identidad (ningún otro campo)', async () => {
    const t = setup(); const o = await t.orphan('ord-g5d-aaaa');
    t.says((c) => ({ status: 'FILLED', clientOrderId: c, brokerOrderId: `BRK-${c}`, provenance: 'BROKER_RESPONSE', filledQuantity: 1, filledAvgPriceCents: 150 }));
    const r = await t.reconcile(o.id);
    expect(JSON.stringify(r.body)).toMatch(/"status":"ACCEPTED"/);
    const now = (await t.stored(o.id)).intent;
    expect([now.filledQuantity, now.filledAvgPriceCents ?? null, now.lastErrorMessage ?? null]).toEqual([0, null, o.before.intent.lastErrorMessage ?? null]);
  });

  it('la guarda no actúa sobre una orden con identidad ya registrada (ACCEPTED se concilia como antes)', async () => {
    const t = setup(); const o = await t.orphan('ord-g5c-aaaa');
    t.says((c) => ({ status: 'ACCEPTED', clientOrderId: c, brokerOrderId: `BRK-${c}`, provenance: 'BROKER_RESPONSE' }));
    await t.reconcile(o.id);
    t.says((c) => ({ status: 'CANCELLED', clientOrderId: c, brokerOrderId: `BRK-${c}`, provenance: 'BROKER_RESPONSE' }));
    expect((await t.reconcile(o.id)).status).toBe(200);
    expect((await t.stored(o.id)).intent.status).toBe('CANCELLED'); // la cancelación acreditada se procesa en la siguiente conciliación (D3 intacta)
  });
});

describe('DS1-1 / AC-G6: el camino legado conserva su comportamiento', () => {
  it('sin CAS, una SUBMITTED sin brokerOrderId que el broker (doble) reporta ACCEPTED pasa a ACCEPTED, como hoy', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save(account(ACC));
    const adapter = {
      brokerId: 'ALPACA', getAccount: vi.fn(), preflightOrder: vi.fn(), submitOrder: vi.fn(), cancelOrder: vi.fn(),
      getOrderStatus: vi.fn(async (c: string) => ({ status: 'ACCEPTED', clientOrderId: c, filledQuantity: 0 })),
    } as any;
    const created = await new OrderIntentService(repo, repo, repo).createIntent(body('ord-g6-legacy') as any, ME);
    await repo.updateStatus(created.intent.id, 'SUBMITTED');
    const exec = new OrderExecutionService(repo, repo, repo, new Map([['ALPACA', adapter]]) as any);
    const r = await exec.reconcileOrder(created.intent.id, {} as any);
    expect(r.intent.status).toBe('ACCEPTED');
    expect(adapter.getOrderStatus).toHaveBeenCalledTimes(1);
  });

  it('sin CAS, UNKNOWN del broker se persiste como UNKNOWN, como hoy', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save(account(ACC));
    const adapter = { brokerId: 'ALPACA', getAccount: vi.fn(), preflightOrder: vi.fn(), submitOrder: vi.fn(), cancelOrder: vi.fn(), getOrderStatus: vi.fn(async (c: string) => ({ status: 'UNKNOWN', clientOrderId: c, filledQuantity: 0, errorMessage: 'timeout' })) } as any;
    const created = await new OrderIntentService(repo, repo, repo).createIntent(body('ord-g6-legacy-u') as any, ME);
    await repo.updateStatus(created.intent.id, 'SUBMITTED');
    const r = await new OrderExecutionService(repo, repo, repo, new Map([['ALPACA', adapter]]) as any).reconcileOrder(created.intent.id, {} as any);
    expect(r.intent.status).toBe('UNKNOWN');
  });
});
