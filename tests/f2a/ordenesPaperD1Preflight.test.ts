// v2-ordenes-paper-desde-modos · D1 · [BRK-07], [BRK-08], [BRK-10], [BRK-11]. Preflight de SOLO LECTURA con lectores y
// adaptadores DOBLES: ningún broker real, ninguna base remota y ninguna transmisión. P-1 se prueba abierta SOLO en la
// instancia de la prueba para demostrar que BRK-11 y el preflight bloquean por sí mismos; en la composición real P-1 está
// cerrada y la lista de brokers habilitados vacía.
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort, BrokerOrderIntent } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../projects/rest-api/options_api/src/routes/f2a/orderIntentRoutes.js';
import { createTransmissionGate } from '../../projects/rest-api/options_api/src/routes/v2/transmissionGate.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import {
  OPTIONS_ENABLED_BROKERS, OPTIONS_MIN_LEVEL, OptionsOrderPreflight, createAlpacaPreflightReader, type OptionsPreflightReader,
} from '../../projects/rest-api/options_api/src/services/f2a/optionsOrderPreflight.js';
import { readFileSync } from 'node:fs';
import { isOrderTransmissionEnabled } from '../../projects/rest-api/options_api/src/config/envLoader.js';

const NOW = '2026-11-25T18:00:00.000Z';
const KEY = 'synthetic-session-signing-key-d1';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const bearer = { Authorization: `Bearer ${issueAccessToken('a@x.com', KEY)}` };

const intent = (over: Partial<BrokerOrderIntent> = {}): BrokerOrderIntent => ({
  id: '11111111-1111-4111-8111-111111111111', clientOrderId: 'd1-preflight-0001', accountId: ACC, ownerRef: 'a@x.com', broker: 'ALPACA',
  strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00200000', orderAction: 'SELL_TO_OPEN', contractsCount: 1,
  strikeCents: 20000, limitPriceCents: 250, orderType: 'LIMIT', requiredCollateralCents: 2_000_000, requiredShares: 0, status: 'CREATED',
  brokerOrderId: null, filledQuantity: 0, filledAvgPriceCents: null, lastErrorMessage: null, createdAt: NOW, updatedAt: NOW, ...over,
});
const contractOf = (occ: string, over: Record<string, unknown> = {}) => {
  const m = /^([A-Z]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(occ)!;
  return { symbol: occ, status: 'active', tradable: true, type: m[5] === 'C' ? 'call' : 'put', expiration_date: `20${m[2]}-${m[3]}-${m[4]}`,
    strike_price: String(Number(m[6]) / 1000), underlying_symbol: m[1], ...over };
};
const reader = (opts: { account?: Record<string, unknown>; positions?: unknown[]; orders?: unknown[]; contract?: any; read?: 'fail' } = {}): OptionsPreflightReader & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async readAccountSnapshot() {
      calls.push('snapshot');
      if (opts.read === 'fail') return { ok: false };
      return { ok: true, observedAt: NOW, reads: {
        account: { account_number: 'PA-ACC-1', currency: 'USD', cash: '50000', options_buying_power: '50000', options_trading_level: 3, options_approved_level: 3, ...opts.account },
        positions: opts.positions ?? [], orders: opts.orders ?? [] } };
    },
    async readContract(_c, occ) {
      calls.push('contract');
      if (opts.contract === null) return { ok: false, notFound: true };
      return { ok: true, contract: opts.contract ?? contractOf(occ) };
    },
  };
};
const creds = { apiKey: 'K', secretKey: 'S', paper: true } as any;
const check = (r: OptionsPreflightReader, over: Partial<BrokerOrderIntent> = {}) => new OptionsOrderPreflight({ ALPACA: r }, () => NOW).check(intent(over), creds, 'PA-ACC-1');

describe('D1 · preflight de opciones (solo lectura, dobles)', () => {
  it('BRK-07-A colateral insuficiente: efectivo neto del put corto existente (15 000 < 20 000)', async () => {
    const r = reader({ account: { cash: '35000', options_buying_power: '35000' },
      positions: [{ asset_class: 'us_option', symbol: 'AAPL301220P00200000', side: 'short', qty: '-1' }] });
    const out = await check(r);
    expect(out).toMatchObject({ passed: false, code: 'INSUFFICIENT_VERIFIED_CASH' });
    expect(out.capacity).toMatchObject({ kind: 'CASH', required: 2_000_000, verified: 1_500_000, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: NOW });
  });
  it('BRK-07-B orden abierta en la cuenta: capacidad no verificable', async () => {
    const out = await check(reader({ orders: [{ id: 'o1' }] }));
    expect(out).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
  });
  it('BRK-07-C acciones sin qty_available: SHARES_NOT_VERIFIED y no se usan las 300 totales', async () => {
    const out = await check(reader({ positions: [{ asset_class: 'us_equity', symbol: 'AAPL', side: 'long', qty: '300' }] }),
      { strategyType: 'COVERED_CALL', optionSymbol: 'AAPL301220C00200000', requiredCollateralCents: 0, requiredShares: 100 });
    expect(out).toMatchObject({ passed: false, code: 'SHARES_NOT_VERIFIED' });
    expect(out.capacity?.verified).toBeNull();
  });
  it('CC con acciones libres insuficientes: INSUFFICIENT_VERIFIED_SHARES; suficientes: pasa con fuente y fecha', async () => {
    const pos = (avail: string) => [{ asset_class: 'us_equity', symbol: 'AAPL', side: 'long', qty: '300', qty_available: avail, avg_entry_price: '150' }];
    const cc = { strategyType: 'COVERED_CALL' as const, optionSymbol: 'AAPL301220C00200000', requiredCollateralCents: 0, requiredShares: 200, contractsCount: 2 };
    expect(await check(reader({ positions: pos('150') }), cc)).toMatchObject({ passed: false, code: 'INSUFFICIENT_VERIFIED_SHARES' });
    const ok = await check(reader({ positions: pos('250') }), cc);
    expect(ok.passed).toBe(true);
    expect(ok.capacity).toEqual({ kind: 'SHARES', required: 200, verified: 250, unit: 'SHARES', source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: NOW });
  });
  it('BRK-07-D Webull o IBKR sin lectura normalizada: CAPACITY_NOT_VERIFIABLE sin leer nada', async () => {
    const r = reader();
    for (const broker of ['WEBULL', 'IBKR'] as const) {
      const out = await new OptionsOrderPreflight({ ALPACA: r }, () => NOW).check(intent({ broker }), creds, 'PA-ACC-1');
      expect(out).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
    }
    expect(r.calls).toEqual([]);
  });
  it('BRK-08-A nivel no informado: OPTIONS_LEVEL_NOT_VERIFIED (no se usa options_approved_level como respaldo)', async () => {
    const out = await check(reader({ account: { options_trading_level: undefined, options_approved_level: 3 } }));
    expect(out).toMatchObject({ passed: false, code: 'OPTIONS_LEVEL_NOT_VERIFIED' });
    expect(out.optionsLevel).toEqual({ required: 1, reported: null, field: 'options_trading_level' });
  });
  it('BRK-08 nivel 0 (opciones deshabilitadas): rechazo; nivel 1 basta para CC y CSP según la documentación de Alpaca', async () => {
    expect(await check(reader({ account: { options_trading_level: 0 } }))).toMatchObject({ passed: false, code: 'OPTIONS_LEVEL_NOT_VERIFIED' });
    expect((await check(reader({ account: { options_trading_level: 1 } }))).passed).toBe(true);
    expect(OPTIONS_MIN_LEVEL).toEqual({ ALPACA: { COVERED_CALL: 1, CASH_SECURED_PUT: 1 } });
  });
  it('BRK-08-B sin mínimo declarado para el broker y la estrategia: OPTIONS_LEVEL_NOT_VERIFIED', async () => {
    const out = await new OptionsOrderPreflight({ ALPACA: reader() }, () => NOW, {}).check(intent(), creds, 'PA-ACC-1');
    expect(out).toMatchObject({ passed: false, code: 'OPTIONS_LEVEL_NOT_VERIFIED' });
  });
  it('BRK-10-A contrato no negociable, inactivo, inexistente o incoherente: CONTRACT_NOT_TRADABLE', async () => {
    for (const contract of [null, contractOf('AAPL301220P00200000', { tradable: false }), contractOf('AAPL301220P00200000', { status: 'inactive' }),
      contractOf('AAPL301220P00200000', { strike_price: '205' })]) {
      expect(await check(reader({ contract }))).toMatchObject({ passed: false, code: 'CONTRACT_NOT_TRADABLE' });
    }
  });
  it('BRK-09 la lectura del broker es de otra cuenta, en otra divisa o sin cuenta esperada: CAPACITY_NOT_VERIFIABLE', async () => {
    const p = new OptionsOrderPreflight({ ALPACA: reader() }, () => NOW);
    for (const expected of ['PA-OTRA', undefined]) expect(await p.check(intent(), creds, expected)).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
    expect(await check(reader({ account: { currency: 'EUR' } }))).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
  });
  it('lectura del broker fallida: CAPACITY_NOT_VERIFIABLE (fallo cerrado)', async () => {
    expect(await check(reader({ read: 'fail' }))).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
  });
  it('el lector Alpaca solo hace GET al host PAPER (cuenta, posiciones, órdenes abiertas y el contrato)', async () => {
    const seen: Array<{ url: string; method: string }> = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url, method: String(init?.method) });
      const body = url.endsWith('/account') ? { cash: '1' } : url.includes('/options/contracts/') ? contractOf('AAPL301220P00200000') : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const r = createAlpacaPreflightReader(fetchFn, () => NOW);
    await r.readAccountSnapshot(creds);
    await r.readContract(creds, 'AAPL301220P00200000');
    expect(seen.every((s) => s.method === 'GET' && s.url.startsWith('https://paper-api.alpaca.markets/v2/'))).toBe(true);
    expect(seen.map((s) => s.url.replace('https://paper-api.alpaca.markets/v2/', '')).sort())
      .toEqual(['account', 'options/contracts/AAPL301220P00200000', 'orders?status=open&limit=500&nested=true', 'positions']);
  });
});

describe('D1 · /confirm y /submit con la política de opciones', () => {
  async function build(opts: { reader?: OptionsPreflightReader; enabled?: Set<'ALPACA'>; gateOpen?: boolean; scoped?: boolean; broker?: 'ALPACA' | 'WEBULL' } = {}) {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: ACC, userId: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-A', environment: 'PAPER', totalCashCents: 5_000_000,
      reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER', ownerEmail: 'a@x.com' } as any);
    const port = {
      brokerId: 'ALPACA', preflightOrder: vi.fn(async () => ({ passed: true })),
      submitOrder: vi.fn(async (i: any) => ({ status: 'ACCEPTED' as const, clientOrderId: i.clientOrderId, brokerOrderId: 'B-1', provenance: 'BROKER_RESPONSE' as const })),
      getOrderStatus: vi.fn(), getAccount: vi.fn(), cancelOrder: vi.fn(),
    } as unknown as BrokerAdapterPort;
    const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', port]]));
    const resolveCredentials = vi.fn(async (p: { email: string; accountId: string }) =>
      p.email === 'a@x.com' && p.accountId === ACC ? { ok: true as const, accountNumber: 'PA-ACC-1', credentials: { apiKey: 'K', secretKey: 'S' } } : { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const });
    const r = opts.reader ?? reader();
    const controller = new OrderIntentController(new OrderIntentService(repo, repo, repo), exec, undefined, { signingKey: KEY, resolveCredentials },
      { preflight: new OptionsOrderPreflight({ ALPACA: r }, () => NOW), ...(opts.enabled ? { enabledBrokers: opts.enabled } : {}),
        ...(opts.scoped ? { enabledBrokers: new Set(['ALPACA' as const]), scopedToAlpacaPaperOptions: true } : {}) });
    const app = express();
    app.use(express.json());
    app.use(createTransmissionGate(() => opts.gateOpen ?? false, opts.scoped ? { scopedIntentRoutes: true } : {}));
    app.use('/orders', createOrderIntentRouter(controller));
    const created = await request(app).post('/orders/intents').set(bearer).send({ clientOrderId: `d1-http-${Math.random().toString(36).slice(2, 9)}`,
      accountId: ACC, broker: opts.broker ?? 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00200000', orderAction: 'SELL_TO_OPEN',
      contractsCount: 1, strikeCents: 20000, limitPriceCents: 250, orderType: 'LIMIT' });
    return { app, port, id: created.body.data.id as string, created };
  }

  it('/confirm con preflight superado: token de 300 s y resumen completo con capacidad, fuente y fecha', async () => {
    const { app, id } = await build();
    const res = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.expiresInSeconds).toBe(300);
    expect(res.body.data.summary).toMatchObject({ optionSymbol: 'AAPL301220P00200000', contractsCount: 1, multiplier: 100, limitPriceCents: 250, requiredCollateralCents: 2_000_000 });
    expect(res.body.data.preflight).toMatchObject({ passed: true, capacity: { kind: 'CASH', verified: 5_000_000, observedAt: NOW } });
  });

  it('preflight fallido en /confirm: 422 con causa concreta y sin token', async () => {
    const { app, id } = await build({ reader: reader({ orders: [{ id: 'open' }] }) });
    const res = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({});
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CAPACITY_NOT_VERIFIABLE');
    expect(res.body.data?.confirmationToken).toBeUndefined();
  });

  it('BRK-11-A con P-1 cerrada (composición real): 403 TRANSMISSION_DISABLED; el broker no se contacta', async () => {
    const { app, id, port } = await build();
    const token = (await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({})).body.data.confirmationToken;
    const res = await request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({ confirmationToken: token });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('TRANSMISSION_DISABLED');
    expect(port.submitOrder).not.toHaveBeenCalled();
  });

  it('BRK-11-A aun con P-1 abierta en la prueba: broker fuera de la lista vacía ⇒ 403 BROKER_NOT_ENABLED_FOR_OPTIONS sin llamar al broker', async () => {
    const { app, id, port } = await build({ gateOpen: true });
    const token = (await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({})).body.data.confirmationToken;
    const res = await request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({ confirmationToken: token });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BROKER_NOT_ENABLED_FOR_OPTIONS');
    expect(port.preflightOrder).not.toHaveBeenCalled();
    expect(port.submitOrder).not.toHaveBeenCalled();
  });

  it('con P-1 abierta y el broker en una lista de PRUEBA, el preflight se repite al transmitir y bloquea si cambió la cuenta', async () => {
    let open = false;
    const base = reader();
    const changing: OptionsPreflightReader = { readContract: base.readContract, async readAccountSnapshot(c) {
      const s = await base.readAccountSnapshot(c);
      return open && s.ok ? { ...s, reads: { ...s.reads, orders: [{ id: 'new-open-order' }] } } : s;
    } };
    const { app, id, port } = await build({ reader: changing, enabled: new Set(['ALPACA']), gateOpen: true });
    const token = (await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({})).body.data.confirmationToken;
    open = true;
    const res = await request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({ confirmationToken: token });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CAPACITY_NOT_VERIFIABLE');
    expect(port.submitOrder).not.toHaveBeenCalled();
  });

  describe('habilitación local ACOTADA: P-1 cerrada, solo CC/CSP de ALPACA PAPER por intención', () => {
    const sendOnce = async (app: express.Express, id: string) => {
      const token = (await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({})).body.data.confirmationToken;
      return request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({ confirmationToken: token });
    };
    it('transmite UNA vez la CSP de Alpaca con sesión, confirmación y preflight; la compuerta global sigue cerrada', async () => {
      const { app, id, port } = await build({ scoped: true });
      const res = await sendOnce(app, id);
      expect(res.status).toBe(200);
      expect(port.submitOrder).toHaveBeenCalledTimes(1);
      expect((port.submitOrder as any).mock.calls[0][1]).toMatchObject({ paper: true });
    });
    it('sin confirmación explícita no transmite aunque el alcance esté habilitado', async () => {
      const { app, id, port } = await build({ scoped: true });
      const res = await request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({});
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
      expect(port.submitOrder).not.toHaveBeenCalled();
    });
    it('no hay doble envío: la segunda solicitud con la misma intención no llega al broker', async () => {
      const { app, id, port } = await build({ scoped: true });
      const token = (await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({})).body.data.confirmationToken;
      expect((await request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({ confirmationToken: token })).status).toBe(200);
      const again = await request(app).post(`/orders/intents/${id}/submit`).set(bearer).send({ confirmationToken: token });
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect(port.submitOrder).toHaveBeenCalledTimes(1);
    });
    it('una intención que no es CC/CSP de Alpaca queda fuera del alcance: 403 TRANSMISSION_DISABLED y sin llamada al broker', async () => {
      const { app, port, created } = await build({ scoped: true, broker: 'WEBULL' });
      expect(created.status).toBe(201);
      const res = await request(app).post(`/orders/intents/${created.body.data.id}/submit`).set(bearer).send({ confirmationToken: 'x' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('TRANSMISSION_DISABLED');
      expect(port.submitOrder).not.toHaveBeenCalled();
    });
    it('las rutas heredadas que transmiten siguen cerradas por P-1 (CRIT-N2)', async () => {
      const { app, port } = await build({ scoped: true });
      for (const path of ['/orders/csp/execute', '/orders/cc/execute', '/brokers/alpaca/orders', '/trading/reconcile']) {
        const res = await request(app).post(path).set(bearer).send({});
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('TRANSMISSION_DISABLED');
      }
      expect(port.submitOrder).not.toHaveBeenCalled();
    });
    it('sin el alcance acotado (composición por omisión) la misma solicitud sigue bloqueada', async () => {
      const { app, id, port } = await build();
      const res = await sendOnce(app, id);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('TRANSMISSION_DISABLED');
      expect(port.submitOrder).not.toHaveBeenCalled();
    });
  });

  it('sin preflight inyectado: una CSP no se confirma (fallo cerrado)', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: ACC, userId: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-A', environment: 'PAPER', totalCashCents: 5_000_000,
      reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true } as any);
    const controller = new OrderIntentController(new OrderIntentService(repo, repo, repo), undefined, undefined,
      { signingKey: KEY, resolveCredentials: async () => ({ ok: true as const, credentials: { apiKey: 'K', secretKey: 'S' } }) });
    const app = express(); app.use(express.json()); app.use('/orders', createOrderIntentRouter(controller));
    const id = (await request(app).post('/orders/intents').set(bearer).send({ clientOrderId: 'd1-no-preflight-1', accountId: ACC, broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT', symbol: 'AAPL', optionSymbol: 'AAPL301220P00200000', orderAction: 'SELL_TO_OPEN', contractsCount: 1,
      strikeCents: 20000, limitPriceCents: 250, orderType: 'LIMIT' })).body.data.id;
    const res = await request(app).post(`/orders/intents/${id}/confirm`).set(bearer).send({});
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CAPACITY_NOT_VERIFIABLE');
  });
});

describe('D1 · garantías de la composición', () => {
  it('la lista de brokers habilitados para opciones es vacía y no puede ampliarse en ejecución', () => {
    expect([...OPTIONS_ENABLED_BROKERS]).toEqual([]);
    expect(() => (OPTIONS_ENABLED_BROKERS as Set<string>).add('ALPACA')).toThrow(/inmutable/);
    expect(() => (OPTIONS_ENABLED_BROKERS as Set<string>).clear()).toThrow(/inmutable/);
    expect(OPTIONS_ENABLED_BROKERS.has('ALPACA')).toBe(false);
  });
  it('la composición solo asigna la lista de brokers por variables de PROCESO: el alcance acotado (P-1 cerrada, solo ALPACA) o LOCAL_OPTIONS_BROKERS (vacía por omisión)', () => {
    const src = readFileSync(new URL('../../projects/rest-api/options_api/src/bootstrapV2.ts', import.meta.url), 'utf8');
    expect(src).toContain('const scopedPaperOptions = options.transmissionGate === undefined && !isOrderTransmissionEnabled() && isAlpacaPaperOptionsScopeEnabled();');
    expect(src).toContain("localOptionsBrokers.size > 0 ? localOptionsBrokers : new Set<SupportedBroker>(['ALPACA'])");
    expect(src).toContain('...(scopedPaperOptions ? { scopedToAlpacaPaperOptions: true } : {})');
    expect(src).toContain('const localOptionsBrokers = getLocalOptionsBrokers();');
    expect(src.match(/enabledBrokers\s*:/g)).toHaveLength(1); // una única asignación de lista en la composición (alcance acotado o LOCAL_OPTIONS_BROKERS)
    expect(src).not.toMatch(/OPTIONS_ENABLED_BROKERS\s*=/);
  });
  it('el alcance acotado solo se activa por la variable de PROCESO y con el valor exacto', async () => {
    const { isAlpacaPaperOptionsScopeEnabled } = await import('../../projects/rest-api/options_api/src/config/envLoader.js');
    const prior = process.env['LOCAL_PAPER_OPTIONS_SCOPE'];
    try {
      delete process.env['LOCAL_PAPER_OPTIONS_SCOPE'];
      expect(isAlpacaPaperOptionsScopeEnabled()).toBe(false);
      for (const v of ['true', '1', 'ALPACA', 'alpaca_paper', 'ALPACA_LIVE']) { process.env['LOCAL_PAPER_OPTIONS_SCOPE'] = v; expect(isAlpacaPaperOptionsScopeEnabled()).toBe(false); }
      process.env['LOCAL_PAPER_OPTIONS_SCOPE'] = 'ALPACA_PAPER';
      expect(isAlpacaPaperOptionsScopeEnabled()).toBe(true);
    } finally { if (prior === undefined) delete process.env['LOCAL_PAPER_OPTIONS_SCOPE']; else process.env['LOCAL_PAPER_OPTIONS_SCOPE'] = prior; }
  });
  it('en las pruebas la transmisión del proceso está deshabilitada', () => {
    expect(isOrderTransmissionEnabled()).toBe(false);
  });
});
