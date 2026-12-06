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
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// v2-s3-journal-aislado-correcciones (ISO-08, ISO-09, ISO-10). Solo dobles: almacenes en memoria y broker simulado;
// ninguna red, ninguna conexión real, P-1 cerrada y caja fail-closed.
const KEY = 'synthetic-session-signing-key-001';
const ME = 'owner@x.com';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const ACC2 = 'b1ffcd99-9c0b-4ef8-bb6d-6bb9bd380a22';
const DS: Datastore = 'MONGODB';
const headers = () => ({ Authorization: `Bearer ${issueAccessTokenV2(ME, DS, KEY)}` });
const body = (clientOrderId: string, over: Record<string, unknown> = {}) => ({
  clientOrderId, accountId: ACC, broker: 'ALPACA', strategyType: 'COVERED_CALL', symbol: 'SPY', optionSymbol: 'SPY261218C00500000',
  orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 50000, limitPriceCents: 150, orderType: 'LIMIT', ...over,
});
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };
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
    getOrderStatus: vi.fn(async (c: string, _x: unknown, b?: string | null) => ({ status: 'ACCEPTED', clientOrderId: c, brokerOrderId: b, provenance: 'BROKER_RESPONSE', filledQuantity: 0 })),
    cancelOrder: vi.fn(async () => true),
  } as any;
  const repo = new InMemoryF2ARepository();
  const cash = {
    reserveCash: vi.spyOn(repo, 'reserveCash'), releaseCash: vi.spyOn(repo, 'releaseCash'), creditCash: vi.spyOn(repo, 'creditCash'),
    debitCash: vi.spyOn(repo, 'debitCash'), recordLedgerEntry: vi.spyOn(repo, 'recordLedgerEntry'),
  };
  const realTransition = ports.MONGODB.transition.bind(ports.MONGODB);
  const transitions = vi.spyOn(ports.MONGODB, 'transition');
  /** Un «reinicio»: router, servicios y guarda de cierre nuevos sobre los mismos almacenes. */
  const mount = () => {
    const router = createIsolatedOrdersRouter({
    optionsOrderPolicy: pipelineTestOptionsPolicy(),
      journalRouter: createOrderJournalRouter({ mode: 'isolated', ports, allowNonDurable: true }),
      adapters: new Map([['ALPACA', adapter]]) as any, cashReads: repo, accountRepo: repo, signingKey: KEY,
      resolveCredentials: async () => ({ ok: true, credentials: { apiKey: 'k', secretKey: 's' } }),
      shareReader: { getShares: async () => 1000 },
    });
    const app = express(); app.use(express.json()); app.use('/orders', router);
    return app;
  };
  const app = mount();
  const seed = async () => { await repo.save(account(ACC)); await repo.save(account(ACC2)); };
  const create = async (c: string, over = {}, a = app) => request(a).post('/orders/intents').set(headers()).send(body(c, over));
  const confirm = async (id: string, a = app) => (await request(a).post(`/orders/intents/${id}/confirm`).set(headers()).send({})).body.data.confirmationToken as string;
  const submit = (id: string, token: string, a = app) => request(a).post(`/orders/intents/${id}/submit`).set(headers()).send({ confirmationToken: token }).then((r) => r);
  const reconcile = (id: string, a = app) => request(a).post(`/orders/intents/${id}/reconcile`).set(headers()).send({}).then((r) => r);
  const scope = { datastore: DS, ownerRef: ME, sid: 'sid-verifier' };
  const stored = async (id: string) => (await ports.MONGODB.getById(scope, id))?.intent;
  const prepared = async (c: string, a: string = ACC) => { const id = (await create(c, { accountId: a })).body.data.id as string; return { id, token: await confirm(id) }; };
  const mutated = () => Object.values(cash).some((s) => s.mock.calls.length > 0);
  return { realTransition, ports, adapter, sent, repo, cash, transitions, mount, app, seed, create, confirm, submit, reconcile, stored, prepared, mutated, scope };
}

const failingSubmitFor = (t: ReturnType<typeof setup>, clientOrderId: string) =>
  t.adapter.submitOrder.mockImplementation(async (i: BrokerOrderIntent) => {
    t.sent.push(i.clientOrderId);
    if (i.clientOrderId === clientOrderId) throw new Error('socket hang up'); // resultado ambiguo: cierra la transmisión del almacén
    return { status: 'ACCEPTED', clientOrderId: i.clientOrderId, brokerOrderId: `BRK-${i.clientOrderId}` };
  });

describe('ISO-08: el cierre de transmisión se revalida justo antes del envío', () => {
  it('T1: una solicitud en preflight no llega al broker si otra cierra el almacén', async () => {
    const t = setup(); await t.seed();
    const a = await t.prepared('ord-t1-aaaa', ACC); const b = await t.prepared('ord-t1-bbbb', ACC2);
    const gate = deferred();
    t.adapter.preflightOrder.mockImplementation(async (i: BrokerOrderIntent) => { if (i.clientOrderId === 'ord-t1-aaaa') await gate.promise; return { passed: true }; });
    failingSubmitFor(t, 'ord-t1-bbbb');
    const pa = t.submit(a.id, a.token);
    await vi.waitFor(() => expect(t.adapter.preflightOrder).toHaveBeenCalledTimes(1));
    expect((await t.submit(b.id, b.token)).status).toBe(503); // ORDER_OUTCOME_UNCERTAIN: cierra el almacén
    gate.resolve();
    const ra = await pa;
    expect({ sent: t.sent, status: ra.status, code: ra.body?.error?.code }).toEqual({ sent: ['ord-t1-bbbb'], status: 503, code: 'TRANSMISSION_CLOSED' });
    expect((await t.stored(a.id))?.status).toBe('CREATED'); // cerrado antes del write-ahead: sin SUBMITTED innecesario
  });

  it('T1c (control): con el almacén ya cerrado al iniciar, 503 sin escribir ni llamar al broker', async () => {
    const t = setup(); await t.seed();
    const a = await t.prepared('ord-t1c-aaa', ACC); const b = await t.prepared('ord-t1c-bbb', ACC2);
    failingSubmitFor(t, 'ord-t1c-bbb');
    expect((await t.submit(b.id, b.token)).status).toBe(503);
    t.transitions.mockClear();
    const ra = await t.submit(a.id, a.token);
    expect({ sent: t.sent, status: ra.status, code: ra.body?.error?.code }).toEqual({ sent: ['ord-t1c-bbb'], status: 503, code: 'TRANSMISSION_CLOSED' });
    expect(t.transitions).not.toHaveBeenCalled();
  });

  it('T1d: cierre tras el write-ahead y antes del envío: sin broker, SUBMITTED durable, 503 y cuenta bloqueada', async () => {
    const t = setup(); await t.seed();
    const a = await t.prepared('ord-t1d-aaa', ACC); const b = await t.prepared('ord-t1d-bbb', ACC2); const c = await t.prepared('ord-t1d-ccc', ACC);
    failingSubmitFor(t, 'ord-t1d-bbb');
    // En cuanto A persiste SUBMITTED, otra solicitud (cuenta distinta) falla de forma ambigua y cierra el almacén.
    const real = t.realTransition;
    let fired = false;
    t.transitions.mockImplementation(async (s: any, id: string, pre: any, next: any) => {
      const record = await real(s, id, pre, next);
      if (!fired && id === a.id && next.status === 'SUBMITTED') { fired = true; expect((await t.submit(b.id, b.token)).status).toBe(503); }
      return record;
    });
    const ra = await t.submit(a.id, a.token);
    expect({ sent: t.sent, status: ra.status, code: ra.body?.error?.code }).toEqual({ sent: ['ord-t1d-bbb'], status: 503, code: 'TRANSMISSION_CLOSED' });
    expect((await t.stored(a.id))?.status).toBe('SUBMITTED'); // sin compensación a CREATED (DS-1)
    // Tras un «reinicio» (guarda nueva) el SUBMITTED huérfano sigue bloqueando la cuenta y nada se reenvía.
    const after = t.mount();
    const rc = await t.submit(c.id, c.token, after);
    // Códigos exactos (no `>= 400`): un 500 cualquiera NO debe pasar esta prueba.
    expect([rc.status, rc.body?.error?.code]).toEqual([423, 'ACCOUNT_LOCKED_UNKNOWN_ORDER']);
    const ra2 = await t.submit(a.id, a.token, after); // reenviar la propia orden huérfana
    expect([ra2.status, ra2.body?.error?.code]).toEqual([400, 'INVALID_ORDER_STATE']);
    expect(t.sent).toEqual(['ord-t1d-bbb']);
    expect((await t.stored(a.id))?.status).toBe('SUBMITTED');
    expect(t.mutated()).toBe(false);
  });
});

describe('ISO-09: un reintento con otro precio límite es un conflicto en modo aislado', () => {
  it('T2: 150 y luego 175 con el mismo clientOrderId → 409 y el journal conserva 150', async () => {
    const t = setup(); await t.seed();
    expect((await t.create('ord-t2-iso01', { limitPriceCents: 150 })).status).toBe(201);
    const retry = await t.create('ord-t2-iso01', { limitPriceCents: 175 });
    expect(retry.status).toBe(409);
    expect((await t.ports.MONGODB.getByClientOrderId(t.scope, 'ord-t2-iso01'))?.intent.limitPriceCents).toBe(150);
  });

  it('T2b: reintento idéntico con precio sigue siendo idempotente; sin precio se rechaza ([BRK-06-B], D1)', async () => {
    const t = setup(); await t.seed();
    const first = await t.create('ord-t2b-same', { limitPriceCents: 150 });
    const same = await t.create('ord-t2b-same', { limitPriceCents: 150 });
    expect([first.status, same.status]).toEqual([201, 200]);
    expect(same.body.data.id).toBe(first.body.data.id);
    const noPx = { limitPriceCents: undefined, orderType: 'MARKET' };
    // [BRK-06-B] (v2-ordenes-paper-desde-modos D1): una venta a la apertura de opción a mercado o sin precio no se crea.
    const m1 = await t.create('ord-t2b-mkt1', noPx); const m2 = await t.create('ord-t2b-mkt1', noPx);
    expect([m1.status, m2.status]).toEqual([400, 400]);
    expect([m1.body.error.code, m2.body.error.code]).toEqual(['LIMIT_PRICE_REQUIRED', 'LIMIT_PRICE_REQUIRED']);
  });

  it('T2l: el servicio legado conserva su comportamiento histórico (200 con el precio anterior; deuda separada DL-1)', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save(account(ACC));
    const svc = new OrderIntentService(repo, repo, repo);
    await svc.createIntent(body('ord-t2l-leg01', { limitPriceCents: 150 }) as any, ME);
    const second = await svc.createIntent(body('ord-t2l-leg01', { limitPriceCents: 175 }) as any, ME);
    expect({ existing: second.isExisting, price: second.intent.limitPriceCents }).toEqual({ existing: true, price: 150 });
  });
});

describe('ISO-10: la conciliación de una orden terminal es idempotente en modo aislado', () => {
  const brokerSays = (t: ReturnType<typeof setup>, status: 'CANCELLED' | 'REJECTED') =>
    t.adapter.getOrderStatus.mockImplementation(async (c: string, _x: unknown, b?: string | null) => ({ status, clientOrderId: c, brokerOrderId: b, provenance: 'BROKER_RESPONSE', filledQuantity: 0 }));

  for (const [tag, terminal] of [['T3a', 'CANCELLED'], ['T3b', 'REJECTED']] as const) {
    it(`${tag}: segunda conciliación de una orden ${terminal} → 200, sin broker, sin escritura y sin caja`, async () => {
      const t = setup(); await t.seed();
      const o = await t.prepared(`ord-${tag.toLowerCase()}-aaaa`);
      expect((await t.submit(o.id, o.token)).status).toBe(200);
      brokerSays(t, terminal);
      const first = await t.reconcile(o.id);
      expect(first.status).toBe(200);
      t.adapter.getOrderStatus.mockClear(); t.transitions.mockClear();
      const second = await t.reconcile(o.id);
      expect(second.status).toBe(200);
      expect(second.body.data.reconciliation?.status ?? second.body.data.status).toBe(terminal);
      expect(t.adapter.getOrderStatus).not.toHaveBeenCalled();
      expect(t.transitions).not.toHaveBeenCalled();
      expect(t.mutated()).toBe(false);
      expect(second.body.data.intent?.revision ?? first.body.data.intent?.revision).toBeUndefined(); // ISO-06 se conserva
    });
  }

  it('T3c: dos conciliaciones concurrentes de la misma orden: ambas 200 y una sola escritura efectiva', async () => {
    const t = setup(); await t.seed();
    const o = await t.prepared('ord-t3c-aaaa');
    await t.submit(o.id, o.token);
    t.adapter.getOrderStatus.mockImplementation(async (c: string, _x: unknown, b?: string | null) => { await new Promise((r) => setTimeout(r, 5)); return { status: 'CANCELLED', clientOrderId: c, brokerOrderId: b, provenance: 'BROKER_RESPONSE', filledQuantity: 0 }; });
    const before = (await t.ports.MONGODB.getById(t.scope, o.id))!.revision;
    const [r1, r2] = await Promise.all([t.reconcile(o.id), t.reconcile(o.id)]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    // Una sola escritura efectiva: la perdedora del CAS no escribe y recarga el estado terminal.
    expect((await t.ports.MONGODB.getById(t.scope, o.id))!.revision).toBe(before + 1);
    expect((await t.stored(o.id))?.status).toBe('CANCELLED');
    expect(t.mutated()).toBe(false);
  });

  it('T3d: una orden ACCEPTED sigue conciliándose con el broker (el retorno temprano solo aplica a terminales)', async () => {
    const t = setup(); await t.seed();
    const o = await t.prepared('ord-t3d-aaaa');
    await t.submit(o.id, o.token);
    const r = await t.reconcile(o.id);
    expect(r.status).toBe(200);
    expect(t.adapter.getOrderStatus).toHaveBeenCalledTimes(1);
  });
});
