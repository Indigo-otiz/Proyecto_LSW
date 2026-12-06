import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort, BrokerOrderIntent } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { issueAccessToken, issueAccessTokenV2 } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { InMemoryOrderJournal, JournalError, createInMemoryStore, createJournalOrderIntentRepository, createOrderJournalRouter } from '../../projects/rest-api/options_api/src/journal/index.js';
import type { Datastore } from '../../projects/rest-api/options_api/src/journal/index.js';
import { createIsolatedOrdersRouter, toClientIntent } from '../../projects/rest-api/options_api/src/services/f2a/isolated/isolatedOrdersRoot.js';
import { createFailClosedCashPort, FinancialEffectsDisabledError } from '../../projects/rest-api/options_api/src/services/f2a/isolated/failClosedCashPort.js';
import { OrderExecutionService } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { IsolatedOrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/isolated/isolatedOrderIntentService.js';
import { OrderIntentService, OrderIntentCore, ClientOrderIdConflictError, InsufficientFundsError, AccountNotFoundError } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import * as core from '../../projects/rest-api/options_api/src/services/f2a/orderIntentCore.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { createIsolatedLegacyBlock } from '../../projects/rest-api/options_api/src/services/f2a/isolated/isolatedOrdersRoot.js';
import { createDefaultV2Router } from '../../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

// S3 restringido (v2-s3-journal-aislado). Solo dobles: almacenes en memoria, broker simulado, ninguna red ni conexión real.
const KEY = 'synthetic-session-signing-key-001';
const ME = 'owner@x.com';
const OTHER = 'other@x.com';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const DS: Datastore[] = ['MONGODB', 'POSTGRES_SUPABASE'];
const v2 = (email: string, ds: Datastore) => ({ Authorization: `Bearer ${issueAccessTokenV2(email, ds, KEY)}` });
const v1 = (email: string) => ({ Authorization: `Bearer ${issueAccessToken(email, KEY)}` });

const ccBody = (clientOrderId: string, over: Record<string, unknown> = {}) => ({
  clientOrderId, accountId: ACC, broker: 'ALPACA', strategyType: 'COVERED_CALL', symbol: 'SPY', optionSymbol: 'SPY261218C00500000',
  orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 50000, limitPriceCents: 150, orderType: 'LIMIT', ...over,
});
const cspBody = (clientOrderId: string) => ccBody(clientOrderId, { strategyType: 'CASH_SECURED_PUT', optionSymbol: 'SPY261218P00400000', strikeCents: 40000 });

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((v) => hasKey(v, key));
  if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => k === key || hasKey(v, key));
  return false;
}

function fakeBroker(over: { submit?: () => Promise<any>; status?: () => Promise<any> } = {}) {
  const sent: string[] = [];
  const adapter = {
    brokerId: 'ALPACA',
    getAccount: vi.fn(),
    preflightOrder: vi.fn(async () => ({ passed: true })),
    submitOrder: vi.fn(async (intent: BrokerOrderIntent) => {
      sent.push(intent.clientOrderId);
      return over.submit ? over.submit() : { status: 'ACCEPTED', clientOrderId: intent.clientOrderId, brokerOrderId: `BRK-${sent.length}` };
    }),
    getOrderStatus: vi.fn(async (clientOrderId: string, _c: unknown, brokerOrderId?: string | null) =>
      over.status ? over.status() : { status: 'ACCEPTED', clientOrderId, brokerOrderId, provenance: 'BROKER_RESPONSE', filledQuantity: 0 }),
    cancelOrder: vi.fn(async () => true),
  } as unknown as BrokerAdapterPort;
  return { adapter, sent };
}

/** Almacenes efímeros que sobreviven a un «reinicio»: `mount()` crea router, servicios y repositorios nuevos sobre los mismos almacenes. */
function world(brokerOver: Parameters<typeof fakeBroker>[0] = {}) {
  const stores = { MONGODB: createInMemoryStore(), POSTGRES_SUPABASE: createInMemoryStore() };
  const ports = {
    MONGODB: new InMemoryOrderJournal({ datastore: 'MONGODB', store: stores.MONGODB }),
    POSTGRES_SUPABASE: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE', store: stores.POSTGRES_SUPABASE }),
  };
  const broker = fakeBroker(brokerOver);
  const mount = () => {
    const repo = new InMemoryF2ARepository();
    const cashSpies = {
      reserveCash: vi.spyOn(repo, 'reserveCash'), releaseCash: vi.spyOn(repo, 'releaseCash'), creditCash: vi.spyOn(repo, 'creditCash'),
      debitCash: vi.spyOn(repo, 'debitCash'), recordLedgerEntry: vi.spyOn(repo, 'recordLedgerEntry'),
    };
    const journalRouter = createOrderJournalRouter({ mode: 'isolated', ports, allowNonDurable: true });
    const router = createIsolatedOrdersRouter({
    optionsOrderPolicy: pipelineTestOptionsPolicy(),
      journalRouter,
      adapters: new Map([['ALPACA', broker.adapter]]) as any,
      cashReads: repo, accountRepo: repo, signingKey: KEY,
      resolveCredentials: async ({ email }) => email === ME ? { ok: true, credentials: { apiKey: 'k', secretKey: 's' } } : { ok: false, reason: 'ACCOUNT_NOT_OWNED' },
      shareReader: { getShares: async () => 1000 },
    });
    const app = express();
    app.use(express.json());
    app.use('/orders', router);
    return { app, repo, cashSpies };
  };
  const seed = async (repo: InMemoryF2ARepository, cash = 5_000_000) => {
    await repo.save({ id: ACC, userId: ME, broker: 'ALPACA', accountNumber: 'PA123', environment: 'PAPER', totalCashCents: cash, reservedCollateralCents: 0, availableFreeCashCents: cash, isActive: true, cashSource: 'BROKER' } as any);
  };
  const scope = (ds: Datastore, ownerRef = ME) => ({ datastore: ds, ownerRef, sid: 'sid-verifier' });
  const callCounts = () => Object.fromEntries(DS.map((d) => [d, ['append', 'transition', 'getById', 'getByClientOrderId', 'listByAccount', 'listUnresolved'].map((m) => (vi.spyOn(ports[d] as any, m) as any))]));
  return { stores, ports, broker, mount, seed, scope, callCounts };
}

async function createAndSubmit(app: express.Express, headers: Record<string, string>, clientOrderId: string) {
  const created = await request(app).post('/orders/intents').set(headers).send(ccBody(clientOrderId));
  const id = created.body?.data?.id as string;
  const confirm = await request(app).post(`/orders/intents/${id}/confirm`).set(headers).send({});
  const submit = await request(app).post(`/orders/intents/${id}/submit`).set(headers).send({ confirmationToken: confirm.body?.data?.confirmationToken });
  return { created, confirm, submit, id };
}

describe('ISO-03: sesión v2 obligatoria y almacén firmado en modo aislado', () => {
  it('v1 válido: 401 SESSION_V2_REQUIRED en todas las rutas de órdenes y ningún almacén recibe I/O', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const spies = w.callCounts();
    for (const [m, p] of [['post', '/orders/intents'], ['get', '/orders/intents?accountId=' + ACC], ['get', '/orders/intents/by-id/x'], ['post', '/orders/intents/x/submit'], ['post', '/orders/intents/x/reconcile'], ['post', '/orders/intents/x/cancel'], ['post', '/orders/intents/x/confirm']] as const) {
      const r = await (request(app) as any)[m](p).set(v1(ME)).send(m === 'post' ? ccBody('ord-c-v1') : undefined);
      expect([p, r.status, r.body?.error?.code]).toEqual([p, 401, 'SESSION_V2_REQUIRED']);
    }
    for (const d of DS) for (const s of spies[d]!) expect(s).not.toHaveBeenCalled();
  });

  it('sin token o con token inválido: 401 AUTH_REQUIRED sin I/O', async () => {
    const w = world(); const { app } = w.mount(); const spies = w.callCounts();
    expect((await request(app).post('/orders/intents').send(ccBody('ord-c-0'))).body.error.code).toBe('AUTH_REQUIRED');
    expect((await request(app).get('/orders/intents/by-id/x').set({ Authorization: 'Bearer basura' })).status).toBe(401);
    for (const d of DS) for (const s of spies[d]!) expect(s).not.toHaveBeenCalled();
  });

  it('encabezado contradictorio: 409 DATASTORE_MISMATCH antes de cualquier I/O', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo); const spies = w.callCounts();
    const r = await request(app).post('/orders/intents').set(v2(ME, 'MONGODB')).set('x-datastore-mode', 'POSTGRES_SUPABASE').send(ccBody('ord-c-h'));
    expect([r.status, r.body.error.code]).toEqual([409, 'DATASTORE_MISMATCH']);
    for (const d of DS) for (const s of spies[d]!) expect(s).not.toHaveBeenCalled();
  });

  it('sin encabezado el almacén es el ds firmado: la orden vive en un solo almacén', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const r = await request(app).post('/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-ds'));
    expect(r.status).toBe(201);
    expect(await w.ports.MONGODB.getByClientOrderId(w.scope('MONGODB'), 'ord-c-ds')).not.toBeNull();
    expect(await w.ports.POSTGRES_SUPABASE.getByClientOrderId(w.scope('POSTGRES_SUPABASE'), 'ord-c-ds')).toBeNull();
  });

  it('la misma cuenta externa en ambos almacenes: cada sesión ve solo lo suyo, por lectura directa y por listado', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const a = await request(app).post('/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-mongo'));
    const b = await request(app).post('/orders/intents').set(v2(ME, 'POSTGRES_SUPABASE')).send(ccBody('ord-c-pg'));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await request(app).get(`/orders/intents/by-id/${a.body.data.id}`).set(v2(ME, 'POSTGRES_SUPABASE'))).status).toBe(404);
    expect((await request(app).get(`/orders/intents/by-id/${b.body.data.id}`).set(v2(ME, 'MONGODB'))).status).toBe(404);
    const listM = await request(app).get('/orders/intents').query({ accountId: ACC }).set(v2(ME, 'MONGODB'));
    const listP = await request(app).get('/orders/intents').query({ accountId: ACC }).set(v2(ME, 'POSTGRES_SUPABASE'));
    expect(listM.body.data.map((i: any) => i.clientOrderId)).toEqual(['ord-c-mongo']);
    expect(listP.body.data.map((i: any) => i.clientOrderId)).toEqual(['ord-c-pg']);
  });

  it('un dueño ajeno no ve ni toca la orden (404 opaco)', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const a = await request(app).post('/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-own'));
    const r = await request(app).get(`/orders/intents/by-id/${a.body.data.id}`).set(v2(OTHER, 'MONGODB'));
    expect(r.status).toBe(404);
    expect((await request(app).post(`/orders/intents/${a.body.data.id}/confirm`).set(v2(OTHER, 'MONGODB')).send({})).status).toBe(404);
  });
});

describe('ISO-02: CAS con precondición leída por el servicio', () => {
  it('flujo completo: CREATED→SUBMITTED→ACCEPTED persiste el brokerOrderId y encadena revisión y estado', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const transition = vi.spyOn(w.ports.MONGODB, 'transition');
    const { submit, id } = await createAndSubmit(app, h, 'ord-c-flow');
    expect(submit.status).toBe(200);
    expect(submit.body.data.intent.status).toBe('ACCEPTED');
    expect(w.broker.sent).toEqual(['ord-c-flow']);
    const stored = await w.ports.MONGODB.getById(w.scope('MONGODB'), id);
    expect([stored!.intent.status, stored!.intent.brokerOrderId]).toEqual(['ACCEPTED', 'BRK-1']);
    const pre = transition.mock.calls.map((c) => c[2]);
    expect(pre).toEqual([{ expectedRevision: 1, expectedStatus: 'CREATED' }, { expectedRevision: 2, expectedStatus: 'SUBMITTED' }]);
  });

  it('dos envíos que parten de CREATED (ambas lecturas antes de cualquier escritura): una sola transmisión; el otro recibe conflicto', async () => {
    const w = world(); const { repo } = w.mount(); await w.seed(repo);
    const base = createJournalOrderIntentRepository({ port: w.ports.MONGODB, scope: w.scope('MONGODB'), requireDurable: false });
    const created = await new IsolatedOrderIntentService(base, createFailClosedCashPort(repo), repo).createIntent(ccBody('ord-c-race') as any, ME);
    let arrived = 0; let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const gated = Object.create(base) as typeof base;
    gated.findIntentById = async (id: string) => { const v = await base.findIntentById(id); arrived += 1; if (arrived === 2) release(); await gate; return v; };
    const svc = () => new OrderExecutionService(gated, createFailClosedCashPort(repo), repo, new Map([['ALPACA', w.broker.adapter]]) as any, undefined, undefined, undefined, { getShares: async () => 1000 });
    const results = await Promise.allSettled([svc().submitOrder(created.intent.id, {} as any), svc().submitOrder(created.intent.id, {} as any)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(JournalError);
    expect(rejected.reason.code).toBe('JOURNAL_CONFLICT');
    expect(w.broker.sent).toHaveLength(1);
  });

  it('conflicto ANTES del envío: 409 ORDER_STATE_CONFLICT y el broker no se llama', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const created = await request(app).post('/orders/intents').set(h).send(ccBody('ord-c-pre'));
    const confirm = await request(app).post(`/orders/intents/${created.body.data.id}/confirm`).set(h).send({});
    vi.spyOn(w.ports.MONGODB, 'transition').mockRejectedValueOnce(new JournalError('JOURNAL_CONFLICT'));
    const r = await request(app).post(`/orders/intents/${created.body.data.id}/submit`).set(h).send({ confirmationToken: confirm.body.data.confirmationToken });
    expect([r.status, r.body.error.code]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    expect(w.broker.sent).toEqual([]);
  });

  it('almacén no disponible antes del envío: 503 sin transmitir y sin tocar el otro almacén', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const created = await request(app).post('/orders/intents').set(h).send(ccBody('ord-c-un'));
    const confirm = await request(app).post(`/orders/intents/${created.body.data.id}/confirm`).set(h).send({});
    const other = [vi.spyOn(w.ports.POSTGRES_SUPABASE, 'append'), vi.spyOn(w.ports.POSTGRES_SUPABASE, 'transition'), vi.spyOn(w.ports.POSTGRES_SUPABASE, 'getById'), vi.spyOn(w.ports.POSTGRES_SUPABASE, 'listUnresolved')];
    vi.spyOn(w.ports.MONGODB, 'transition').mockRejectedValue(new JournalError('JOURNAL_UNAVAILABLE'));
    const r = await request(app).post(`/orders/intents/${created.body.data.id}/submit`).set(h).send({ confirmationToken: confirm.body.data.confirmationToken });
    expect([r.status, r.body.error.code]).toEqual([503, 'ORDER_JOURNAL_UNAVAILABLE']);
    expect(w.broker.sent).toEqual([]);
    for (const s of other) expect(s).not.toHaveBeenCalled();
    expect(vi.mocked(repo.reserveCash)).toBeDefined();
  });

  it('fallo POSTERIOR al envío: desenlace ambiguo, sin reenvío, SUBMITTED intacto (sin compensación a CREATED) y transmisión del almacén cerrada', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const created = await request(app).post('/orders/intents').set(h).send(ccBody('ord-c-post'));
    const confirm = await request(app).post(`/orders/intents/${created.body.data.id}/confirm`).set(h).send({});
    const real = w.ports.MONGODB.transition.bind(w.ports.MONGODB);
    let calls = 0;
    vi.spyOn(w.ports.MONGODB, 'transition').mockImplementation(async (...a: Parameters<typeof real>) => {
      calls += 1;
      if (calls === 2) throw new JournalError('JOURNAL_UNAVAILABLE');
      return real(...a);
    });
    const r = await request(app).post(`/orders/intents/${created.body.data.id}/submit`).set(h).send({ confirmationToken: confirm.body.data.confirmationToken });
    expect([r.status, r.body.error.code]).toEqual([503, 'ORDER_OUTCOME_UNCERTAIN']);
    expect(w.broker.sent).toEqual(['ord-c-post']);
    const stored = await w.ports.MONGODB.getById(w.scope('MONGODB'), created.body.data.id);
    expect(stored!.intent.status).toBe('SUBMITTED');
    // otra orden del mismo almacén: la transmisión está cerrada y no hay segundo envío
    const second = await createAndSubmit(app, h, 'ord-c-post-2');
    expect(second.submit.status).toBe(503);
    expect(w.broker.sent).toEqual(['ord-c-post']);
  });

  it('conciliar: ante un conflicto se recarga UNA vez; con un segundo conflicto responde 409 y nunca transmite', async () => {
    const w = world({ status: async () => ({ status: 'ACCEPTED', clientOrderId: 'ord-c-rec', brokerOrderId: 'BRK-1', provenance: 'BROKER_RESPONSE', filledQuantity: 0 }) });
    const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const { id } = await createAndSubmit(app, h, 'ord-c-rec');
    const real = w.ports.MONGODB.transition.bind(w.ports.MONGODB);
    const spy = vi.spyOn(w.ports.MONGODB, 'transition');
    spy.mockRejectedValueOnce(new JournalError('JOURNAL_CONFLICT'));
    const ok = await request(app).post(`/orders/intents/${id}/reconcile`).set(h).send({ confirmationToken: undefined });
    expect(ok.status).toBe(200);
    spy.mockReset(); spy.mockRejectedValue(new JournalError('JOURNAL_CONFLICT'));
    const bad = await request(app).post(`/orders/intents/${id}/reconcile`).set(h).send({});
    expect([bad.status, bad.body.error.code]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(w.broker.sent).toEqual(['ord-c-rec']);
    void real;
  });

  it('el updateStatus heredado nunca se usa en modo aislado (falla cerrado)', async () => {
    const w = world(); const { repo } = w.mount();
    const base = createJournalOrderIntentRepository({ port: w.ports.MONGODB, scope: w.scope('MONGODB'), requireDurable: false });
    await expect(base.updateStatus('x', 'SUBMITTED')).rejects.toMatchObject({ code: 'JOURNAL_CONTRACT' });
    void repo;
  });
});

describe('ISO-04: bloqueo por estado y recuperación tras reinicio', () => {
  it('UNKNOWN bloquea el envío de otra orden de la cuenta y no hay segundo envío', async () => {
    const w = world({ submit: async () => ({ status: 'UNKNOWN', errorMessage: 'timeout' }) });
    const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const first = await createAndSubmit(app, h, 'ord-c-u1');
    expect(first.submit.body.data.intent.status).toBe('UNKNOWN');
    const second = await createAndSubmit(app, h, 'ord-c-u2');
    expect(second.submit.status).toBe(423);
    expect(w.broker.sent).toEqual(['ord-c-u1']);
  });

  it('reinicio: SUBMITTED huérfano sigue bloqueando (sin conversión automática) y ACCEPTED se recupera con su brokerOrderId', async () => {
    const w = world(); let m = w.mount(); await w.seed(m.repo);
    const h = v2(ME, 'MONGODB');
    const accepted = await createAndSubmit(m.app, h, 'ord-c-acc');
    const orphan = await request(m.app).post('/orders/intents').set(h).send(ccBody('ord-c-orph'));
    // deja el segundo en SUBMITTED por escritura directa del almacén (como un proceso que murió tras el write-ahead)
    const rec = await w.ports.MONGODB.getById(w.scope('MONGODB'), orphan.body.data.id);
    await w.ports.MONGODB.transition(w.scope('MONGODB'), orphan.body.data.id, { expectedRevision: rec!.revision, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' });

    m = w.mount(); await w.seed(m.repo); // reinicio: router, servicios y repositorios nuevos; mismos almacenes; sesión nueva (sid distinto)
    const h2 = v2(ME, 'MONGODB');
    const recovered = await request(m.app).get(`/orders/intents/by-id/${accepted.id}`).set(h2);
    expect([recovered.body.data.status, recovered.body.data.brokerOrderId]).toEqual(['ACCEPTED', 'BRK-1']);
    const sentBefore = w.broker.sent.length;
    const third = await createAndSubmit(m.app, h2, 'ord-c-third');
    expect(third.submit.status).toBe(423);
    expect(w.broker.sent.length).toBe(sentBefore);
    const stillSubmitted = await w.ports.MONGODB.getById(w.scope('MONGODB'), orphan.body.data.id);
    expect(stillSubmitted!.intent.status).toBe('SUBMITTED'); // nunca se convierte por antigüedad
  });

  it('CREATED y ACCEPTED de la cuenta no bloquean otro envío', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    await request(app).post('/orders/intents').set(h).send(ccBody('ord-c-pend'));
    const a = await createAndSubmit(app, h, 'ord-c-a1');
    const b = await createAndSubmit(app, h, 'ord-c-a2');
    expect([a.submit.status, b.submit.status]).toEqual([200, 200]);
    expect(w.broker.sent).toEqual(['ord-c-a1', 'ord-c-a2']);
  });
});

describe('ISO-05: caja y ledger fail-closed (DIF-2)', () => {
  const noCashEffects = (spies: Record<string, { mock: { calls: unknown[] } }>) => { for (const [k, s] of Object.entries(spies)) expect([k, s.mock.calls.length]).toEqual([k, 0]); };

  it('CSP con colateral: se rechaza ANTES de reservar y de escribir en el journal; caja y almacenes intactos', async () => {
    const w = world(); const { app, repo, cashSpies } = w.mount(); await w.seed(repo);
    const spies = w.callCounts();
    const r = await request(app).post('/orders/intents').set(v2(ME, 'MONGODB')).send(cspBody('ord-c-csp'));
    expect([r.status, r.body.error.code]).toEqual([503, 'ORDER_FINANCIAL_EFFECTS_DISABLED']);
    noCashEffects(cashSpies as any);
    for (const d of DS) for (const s of spies[d]!) expect(s).not.toHaveBeenCalled();
    expect((await repo.getAccountCash(ACC))!.reservedCollateralCents).toBe(0);
    expect(await repo.listLedgerEntries(ACC)).toEqual([]);
  });

  it('dos creaciones concurrentes del mismo clientOrderId, y su reintento tras un reinicio: ninguna reserva ni asiento', async () => {
    const w = world(); let m = w.mount(); await w.seed(m.repo);
    const h = v2(ME, 'MONGODB');
    const [a, b] = await Promise.all([request(m.app).post('/orders/intents').set(h).send(cspBody('ord-c-dup')), request(m.app).post('/orders/intents').set(h).send(cspBody('ord-c-dup'))]);
    expect([a.status, b.status]).toEqual([503, 503]);
    m = w.mount(); await w.seed(m.repo);
    const c = await request(m.app).post('/orders/intents').set(v2(ME, 'MONGODB')).send(cspBody('ord-c-dup'));
    expect(c.status).toBe(503);
    noCashEffects(m.cashSpies as any);
    expect((await m.repo.getAccountCash(ACC))!.reservedCollateralCents).toBe(0);
    expect(await w.ports.MONGODB.getByClientOrderId(w.scope('MONGODB'), 'ord-c-dup')).toBeNull();
  });

  it('una intención sin colateral (CC) sí se crea y no toca la caja', async () => {
    const w = world(); const { app, repo, cashSpies } = w.mount(); await w.seed(repo);
    const r = await request(app).post('/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-cc'));
    expect(r.status).toBe(201);
    noCashEffects(cashSpies as any);
  });

  it('FailClosedCashPort: las cinco mutaciones lanzan sin delegar y las lecturas delegan', async () => {
    const reads = { getAccountCash: vi.fn(async () => ({ totalCashCents: 1, reservedCollateralCents: 0, availableFreeCashCents: 1 })), listLedgerEntries: vi.fn(async () => []) };
    const port = createFailClosedCashPort(reads);
    await expect(port.reserveCash('a', 1)).rejects.toBeInstanceOf(FinancialEffectsDisabledError);
    await expect(port.releaseCash('a', 1)).rejects.toBeInstanceOf(FinancialEffectsDisabledError);
    await expect(port.creditCash('a', 1)).rejects.toBeInstanceOf(FinancialEffectsDisabledError);
    await expect(port.debitCash('a', 1)).rejects.toBeInstanceOf(FinancialEffectsDisabledError);
    await expect(port.recordLedgerEntry({} as any)).rejects.toBeInstanceOf(FinancialEffectsDisabledError);
    expect(await port.getAccountCash('a')).toMatchObject({ totalCashCents: 1 });
    expect(await port.listLedgerEntries('a')).toEqual([]);
  });

  it('conciliar un FILLED legítimo: falla cerrado, la orden queda ACCEPTED y no hay movimiento de caja', async () => {
    let filled = false;
    const w = world({ status: async () => filled
      ? { status: 'FILLED', clientOrderId: 'ord-c-fill', brokerOrderId: 'BRK-1', provenance: 'BROKER_RESPONSE', filledQuantity: 1, filledAvgPriceCents: 150 }
      : { status: 'ACCEPTED', clientOrderId: 'ord-c-fill', brokerOrderId: 'BRK-1', provenance: 'BROKER_RESPONSE', filledQuantity: 0 } });
    const { app, repo, cashSpies } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const { id } = await createAndSubmit(app, h, 'ord-c-fill');
    filled = true;
    const r = await request(app).post(`/orders/intents/${id}/reconcile`).set(h).send({});
    expect([r.status, r.body.error.code]).toEqual([503, 'ORDER_FINANCIAL_EFFECTS_DISABLED']);
    expect((await w.ports.MONGODB.getById(w.scope('MONGODB'), id))!.intent.status).toBe('ACCEPTED');
    noCashEffects(cashSpies as any);
    expect(await repo.listLedgerEntries(ACC)).toEqual([]);
  });
});

describe('ISO-06: la revisión no sale al cliente y los errores no filtran', () => {
  it('ninguna respuesta de órdenes contiene la clave revision (éxito, lecturas, listado, envío, conciliación, cancelación y errores)', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    const { created, confirm, submit, id } = await createAndSubmit(app, h, 'ord-c-rev');
    const bodies = [created.body, confirm.body, submit.body];
    bodies.push((await request(app).get(`/orders/intents/by-id/${id}`).set(h)).body);
    bodies.push((await request(app).get('/orders/intents/c-rev').set(h)).body);
    bodies.push((await request(app).get('/orders/intents').query({ accountId: ACC }).set(h)).body);
    bodies.push((await request(app).post(`/orders/intents/${id}/reconcile`).set(h).send({})).body);
    bodies.push((await request(app).post(`/orders/intents/${id}/cancel`).set(h).send({})).body);
    bodies.push((await request(app).get('/orders/intents/by-id/no-existe').set(h)).body);
    bodies.push((await request(app).post('/orders/intents').set(h).send(cspBody('ord-c-rev-csp'))).body);
    for (const b of bodies) expect(hasKey(b, 'revision'), JSON.stringify(b)).toBe(false);
    expect(hasKey(bodies[3], 'brokerOrderId')).toBe(true); // el resto del contrato se conserva
  });

  it('toClientIntent elimina revision en cualquier profundidad y no altera lo demás', () => {
    expect(toClientIntent({ a: 1, revision: 3, n: [{ revision: 1, b: 2 }], d: { revision: 9, c: null } })).toEqual({ a: 1, n: [{ b: 2 }], d: { c: null } });
  });

  it('errores del almacén y errores inesperados: cuerpo saneado, sin direcciones, usuarios ni causas internas', async () => {
    const w = world(); const { app, repo } = w.mount(); await w.seed(repo);
    const h = v2(ME, 'MONGODB');
    vi.spyOn(w.ports.MONGODB, 'append').mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.1.2.3:5432 user=svc_orders password=hunter2'));
    const a = await request(app).post('/orders/intents').set(h).send(ccBody('ord-c-err1'));
    expect([a.status, a.body.error.code]).toEqual([503, 'ORDER_JOURNAL_UNAVAILABLE']); // #100: un error ajeno al contrato sale como JOURNAL_UNAVAILABLE
    vi.spyOn(w.ports.MONGODB, 'append').mockRejectedValueOnce(new JournalError('JOURNAL_UNAVAILABLE', 'tiempo agotado'));
    const b = await request(app).post('/orders/intents').set(h).send(ccBody('ord-c-err2'));
    expect([b.status, b.body.error.code]).toEqual([503, 'ORDER_JOURNAL_UNAVAILABLE']);
    for (const r of [a, b]) expect(JSON.stringify(r.body)).not.toMatch(/10\.1\.2\.3|5432|svc_orders|hunter2|ECONNREFUSED|tiempo agotado/);
  });
});

describe('ISO-07 y modo: composición real (bootstrapV2) con puertos inyectados', () => {
  const config = () => parseConfiguration({ SESSION_SIGNING_KEY: KEY } as any);
  const build = (options: Parameters<typeof createDefaultV2Router>[1]) => { const app = express(); app.use(express.json()); app.use('/api/v2', createDefaultV2Router(config(), options)); return app; };
  const sixFamilies: Array<['get' | 'post', string]> = [
    ['get', '/api/v2/orders/csp/x'], ['post', '/api/v2/orders/csp'], ['post', '/api/v2/orders/cc/orders'],
    ['post', '/api/v2/brokers/alpaca/orders'], ['post', '/api/v2/brokers/webull/orders'], ['post', '/api/v2/brokers/ibkr/orders'],
    ['post', '/api/v2/brokers/alpaca/orders/x/reconcile'], ['post', '/api/v2/trading/reconcile/a'], ['get', '/api/v2/trading/summary/a'],
  ];

  it('modo aislado: lecturas y escrituras de las rutas heredadas responden 503 ISOLATED_MODE_LEGACY_ROUTE', async () => {
    const app = build({ orderJournalMode: 'isolated' });
    for (const [m, p] of sixFamilies) {
      const r = await (request(app) as any)[m](p).send({});
      expect([p, r.status, r.body?.error?.code]).toEqual([p, 503, 'ISOLATED_MODE_LEGACY_ROUTE']);
    }
  });

  it('modo legacy (por omisión): las rutas heredadas no responden el cierre del modo aislado (el cierre es solo del modo aislado)', async () => {
    const app = build({});
    for (const [m, p] of sixFamilies) {
      const r = await (request(app) as any)[m](p).send({});
      expect([p, r.body?.error?.code]).not.toEqual([p, 'ISOLATED_MODE_LEGACY_ROUTE']);
    }
    expect((await request(app).post('/api/v2/orders/intents/x/submit').send({})).body.error.code).toBe('TRANSMISSION_DISABLED');
  });

  it('P-1 sigue cerrada con el modo aislado: las rutas que transmiten responden TRANSMISSION_DISABLED', async () => {
    const app = build({ orderJournalMode: 'isolated' });
    for (const p of ['/api/v2/orders/intents/x/submit', '/api/v2/orders/intents/x/reconcile', '/api/v2/orders/intents/x/cancel']) {
      const r = await request(app).post(p).set(v2(ME, 'MONGODB')).send({});
      expect([p, r.status, r.body?.error?.code]).toEqual([p, 403, 'TRANSMISSION_DISABLED']);
    }
  });

  it('composición real con mayúsculas (VERIFY de #101): rutas heredadas 503 y transmisión 403 en aislado; 403 en legacy', async () => {
    const iso = build({ orderJournalMode: 'isolated' });
    for (const [m, p] of [['get', '/api/v2/Orders/CSP/x'], ['get', '/api/v2/Trading/summary/a'], ['post', '/api/v2/TRADING/reconcile/a'], ['get', '/api/v2/orders/CC/x'], ['get', '/api/v2/Brokers/alpaca/orders/x']] as const) {
      const r = await (request(iso) as any)[m](p).send({});
      expect([m, p, r.status, r.body?.error?.code]).toEqual([m, p, 503, 'ISOLATED_MODE_LEGACY_ROUTE']);
    }
    for (const p of ['/api/v2/Orders/intents/x/submit', '/api/v2/ORDERS/INTENTS/x/reconcile']) {
      const r = await request(iso).post(p).set(v2(ME, 'MONGODB')).send({});
      expect([p, r.status, r.body?.error?.code]).toEqual([p, 403, 'TRANSMISSION_DISABLED']);
    }
    const legacy = build({});
    for (const p of ['/api/v2/TRADING/reconcile/a', '/api/v2/Orders/CSP', '/api/v2/Brokers/alpaca/Orders']) {
      const r = await request(legacy).post(p).send({});
      expect([p, r.status, r.body?.error?.code]).toEqual([p, 403, 'TRANSMISSION_DISABLED']);
    }
  });

  it('modo aislado sin puertos inyectados: 503 sin respaldo en memoria ni en el otro almacén', async () => {
    const app = build({ orderJournalMode: 'isolated' });
    const r = await request(app).post('/api/v2/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-np'));
    expect([r.status, r.body.error.code]).toEqual([503, 'ORDER_JOURNAL_UNAVAILABLE']);
    const rv1 = await request(app).post('/api/v2/orders/intents').set(v1(ME)).send(ccBody('ord-c-np'));
    expect([rv1.status, rv1.body.error.code]).toEqual([401, 'SESSION_V2_REQUIRED']);
  });

  it('modo con valor inválido: falla cerrado (503) en vez de degradar a legado', async () => {
    const app = build({ orderJournalMode: 'aislado' });
    const r = await request(app).post('/api/v2/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-bad'));
    expect(r.status).toBe(503);
    expect((await request(app).get('/api/v2/orders/csp/x')).body.error.code).toBe('ISOLATED_MODE_LEGACY_ROUTE');
  });

  it('modo aislado sin SESSION_SIGNING_KEY: el arranque falla', () => {
    expect(() => createDefaultV2Router(parseConfiguration({} as any), { orderJournalMode: 'isolated' })).toThrow(/SESSION_SIGNING_KEY/);
  });

  it('la composición real crea la orden de punta a punta en el journal inyectado (201), sin revision y sin tocar el otro almacén', async () => {
    const ports = { MONGODB: new InMemoryOrderJournal({ datastore: 'MONGODB' }), POSTGRES_SUPABASE: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' }) };
    const app = build({ orderJournalMode: 'isolated', journalPorts: ports, allowNonDurableJournal: true });
    // la composición siembra su cuenta de demostración (a0eebc99…) en el repositorio legado
    const r = await request(app).post('/api/v2/orders/intents').set(v2(ME, 'MONGODB')).send(ccBody('ord-c-real'));
    expect(r.status).toBe(201);
    expect(hasKey(r.body, 'revision')).toBe(false);
    const sc = (datastore: Datastore) => ({ datastore, ownerRef: ME, sid: 'sid-verifier' });
    expect((await ports.MONGODB.getByClientOrderId(sc('MONGODB'), 'ord-c-real'))?.intent.id).toBe(r.body.data.id);
    expect(await ports.POSTGRES_SUPABASE.getByClientOrderId(sc('POSTGRES_SUPABASE'), 'ord-c-real')).toBeNull();
    expect((await request(app).get(`/api/v2/orders/intents/by-id/${r.body.data.id}`).set(v2(ME, 'MONGODB'))).status).toBe(200);
    expect((await request(app).get(`/api/v2/orders/intents/by-id/${r.body.data.id}`).set(v2(ME, 'POSTGRES_SUPABASE'))).status).toBe(404);
  });
});

describe('Compatibilidad del camino legado (ISO-01)', () => {
  it('OrderIntentService extiende el núcleo y reexporta los mismos errores (identidad de clase conservada)', () => {
    expect(Object.getPrototypeOf(OrderIntentService)).toBe(OrderIntentCore);
    expect(ClientOrderIdConflictError).toBe(core.ClientOrderIdConflictError);
    expect(InsufficientFundsError).toBe(core.InsufficientFundsError);
    expect(AccountNotFoundError).toBe(core.AccountNotFoundError);
  });

  it('el servicio de ejecución sin repositorio con CAS conserva updateStatus y la compensación SUBMITTED→CREATED con journal heredado', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: ACC, userId: ME, broker: 'ALPACA', accountNumber: 'PA', environment: 'PAPER', totalCashCents: 1e7, reservedCollateralCents: 0, availableFreeCashCents: 1e7, isActive: true, cashSource: 'BROKER' } as any);
    const { adapter } = fakeBroker();
    const created = await new OrderIntentService(repo, repo, repo).createIntent(ccBody('ord-c-leg') as any, ME);
    const spy = vi.spyOn(repo, 'updateStatus');
    const svc = new OrderExecutionService(repo, repo, repo, new Map([['ALPACA', adapter]]) as any, undefined, undefined, async () => false, { getShares: async () => 1000 });
    await expect(svc.submitOrder(created.intent.id, {} as any)).rejects.toThrow(/almacén durable/);
    expect(spy.mock.calls.map((c) => c[1])).toEqual(['SUBMITTED', 'CREATED']);
  });

  it('un repositorio con CAS no admite el registro durable heredado', () => {
    const w = world();
    const base = createJournalOrderIntentRepository({ port: w.ports.MONGODB, scope: w.scope('MONGODB'), requireDurable: false });
    expect(() => new OrderExecutionService(base, {} as any, {} as any, new Map(), undefined, undefined, async () => true)).toThrow(/compare-and-set/);
  });
});

describe('ISO-05 (SUGGESTION-3 del VERIFY): rechazo formal del broker con colateral registrado', () => {
  it('releaseCash falla cerrado tras el envío: ORDER_OUTCOME_UNCERTAIN, SUBMITTED bloqueante y cero movimientos', async () => {
    const w = world({ submit: async () => ({ status: 'REJECTED', errorMessage: 'rechazada' }) });
    const { app, repo, cashSpies } = w.mount(); await w.seed(repo);
    // una intención con colateral solo puede existir por escritura directa (la creación la rechaza): se fija el comportamiento por si cambia la guarda
    const now = new Date().toISOString();
    const intent: BrokerOrderIntent = { id: '11111111-1111-4111-8111-111111111111', clientOrderId: 'ord-c-coll-1', accountId: ACC, ownerRef: ME, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'SPY', optionSymbol: 'SPY261218P00400000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 40000, limitPriceCents: 150, orderType: 'LIMIT', requiredCollateralCents: 4_000_000, requiredShares: 0, status: 'CREATED', brokerOrderId: null, filledQuantity: 0, filledAvgPriceCents: null, lastErrorMessage: null, createdAt: now, updatedAt: now };
    await w.ports.MONGODB.append(w.scope('MONGODB'), intent);
    const h = v2(ME, 'MONGODB');
    const confirm = await request(app).post(`/orders/intents/${intent.id}/confirm`).set(h).send({});
    const r = await request(app).post(`/orders/intents/${intent.id}/submit`).set(h).send({ confirmationToken: confirm.body.data.confirmationToken });
    expect([r.status, r.body.error.code]).toEqual([503, 'ORDER_OUTCOME_UNCERTAIN']);
    expect((await w.ports.MONGODB.getById(w.scope('MONGODB'), intent.id))!.intent.status).toBe('SUBMITTED');
    for (const [k, sp] of Object.entries(cashSpies)) expect([k, sp.mock.calls.length]).toEqual([k, 0]);
  });
});

describe('ISO-07 / P-1 (CRITICAL-1 del VERIFY): el enrutador no distingue mayúsculas, los controles tampoco', () => {
  /** Controladores simulados cuyos handlers cuentan cada llamada: «no alcanzó ningún servicio» = 0 llamadas. */
  function fakeStack(opts: { isolated: boolean; gateOpen?: boolean }) {
    const calls: string[] = [];
    const fake = (name: string) => new Proxy({} as Record<string, unknown>, {
      get: (t, k) => (t[String(k)] ??= (_req: unknown, res: express.Response) => { calls.push(`${name}.${String(k)}`); res.status(200).json({ reached: `${name}.${String(k)}` }); }),
    });
    const isolatedRouter = express.Router();
    isolatedRouter.use((_req, res) => { calls.push('isolated'); res.status(200).json({ reached: 'isolated' }); });
    const router = createV2Router({
      orderIntentController: fake('orders') as any, cashController: fake('cash') as any, webullController: fake('webull') as any,
      alpacaController: fake('alpaca') as any, tradingController: fake('trading') as any, ccPortfolioController: fake('cc') as any,
      transmissionGate: () => opts.gateOpen === true,
      ...(opts.isolated ? { isolatedOrders: { router: isolatedRouter, legacyBlock: createIsolatedLegacyBlock() } } : {}),
    } as any);
    const app = express(); app.use(express.json()); app.use('/api/v2', router);
    return { app, calls };
  }
  const WRITES: Array<[string, string]> = [
    ['post', '/api/v2/orders/csp'], ['post', '/api/v2/Orders/CSP'], ['post', '/api/v2/ORDERS/csp/'], ['post', '/api/v2/orders/cc/orders'], ['post', '/api/v2/Orders/CC/orders'],
    ['post', '/api/v2/brokers/alpaca/orders'], ['post', '/api/v2/Brokers/Alpaca/Orders'], ['post', '/api/v2/BROKERS/webull/ORDERS/x/reconcile'], ['post', '/api/v2/brokers/ibkr/orders'], ['post', '/api/v2/Brokers/IBKR/orders'],
    ['post', '/api/v2/trading/reconcile/a'], ['post', '/api/v2/TRADING/reconcile/a'], ['post', '/api/v2/Trading/Reconcile/a/'],
  ];
  const READS: Array<[string, string]> = [
    ['get', '/api/v2/orders/csp/x'], ['get', '/api/v2/Orders/CSP/x'], ['get', '/api/v2/orders/CC/x'], ['get', '/api/v2/Trading/summary/a'], ['get', '/api/v2/TRADING/SUMMARY/a'], ['get', '/api/v2/Brokers/alpaca/orders/x'],
  ];
  const SUBMITS = ['/api/v2/orders/intents/x/submit', '/api/v2/Orders/intents/x/submit', '/api/v2/ORDERS/INTENTS/x/SUBMIT', '/api/v2/Orders/Intents/x/Reconcile', '/api/v2/orders/INTENTS/x/cancel/'];

  it('aislado: lecturas y escrituras heredadas, con cualquier combinación de mayúsculas, responden 503 y no alcanzan ningún servicio', async () => {
    const { app, calls } = fakeStack({ isolated: true });
    for (const [m, p] of [...WRITES, ...READS]) {
      const r = await (request(app) as any)[m](p).send({});
      expect([m, p, r.status, r.body?.error?.code]).toEqual([m, p, 503, 'ISOLATED_MODE_LEGACY_ROUTE']);
    }
    expect(calls).toEqual([]);
  });

  it('aislado: las rutas que transmiten con mayúsculas responden 403 TRANSMISSION_DISABLED y no llegan al despachador aislado', async () => {
    const { app, calls } = fakeStack({ isolated: true });
    for (const p of SUBMITS) {
      const r = await request(app).post(p).set(v2(ME, 'MONGODB')).send({});
      expect([p, r.status, r.body?.error?.code]).toEqual([p, 403, 'TRANSMISSION_DISABLED']);
    }
    expect(calls).toEqual([]);
  });

  it('legacy (P-1 cerrada): las escrituras que transmiten, con cualquier casing, responden 403 y no alcanzan ningún controlador', async () => {
    const { app, calls } = fakeStack({ isolated: false });
    for (const [m, p] of WRITES) {
      const r = await (request(app) as any)[m](p).send({});
      expect([m, p, r.status, r.body?.error?.code]).toEqual([m, p, 403, 'TRANSMISSION_DISABLED']);
    }
    for (const p of SUBMITS) expect((await request(app).post(p).send({})).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('legacy: las rutas legítimas (lecturas y no operativas) siguen alcanzando su controlador, con cualquier casing', async () => {
    const { app, calls } = fakeStack({ isolated: false });
    expect((await request(app).get('/api/v2/orders/csp/x')).status).toBe(200);
    expect((await request(app).get('/api/v2/Trading/summary/a')).status).toBe(200);
    expect((await request(app).post('/api/v2/Brokers/webull/detect-account').send({})).status).toBe(200);
    expect(calls).toEqual(['alpaca.getCspOrder', 'trading.getTradingSummary', 'webull.detectAccount']);
  });

  it('con la compuerta abierta (solo prueba del control) la transmisión sí llega: el cierre depende de la compuerta, no del casing', async () => {
    const { app, calls } = fakeStack({ isolated: false, gateOpen: true });
    expect((await request(app).post('/api/v2/ORDERS/csp').send({})).status).toBe(200);
    expect(calls).toEqual(['alpaca.createCspOrder']);
  });

  it('barras dobles y segmentos codificados o relativos no alcanzan ningún handler heredado ni evaden el cierre', async () => {
    for (const isolated of [true, false]) {
      const { app, calls } = fakeStack({ isolated });
      for (const p of ['/api/v2//orders/csp', '/api/v2/orders//csp', '/api/v2/orders/%63sp', '/api/v2/orders/%43SP', '/api/v2/orders/csp%2Fx', '/api/v2/trading%2Freconcile/a', '/api/v2/%74rading/reconcile/a', '/api/v2/orders/./csp', '/api/v2/orders/x/../csp', '/api/v2/brokers/alpaca/%6Frders']) {
        await request(app).post(p).send({});
        await request(app).get(p);
      }
      // ningún controlador heredado fue alcanzado: solo se admite, como mucho, el despachador aislado (que exige sesión v2 y tiene su propio control)
      expect(calls.filter((c) => c !== 'isolated'), `isolated=${isolated}`).toEqual([]);
    }
  });
});
