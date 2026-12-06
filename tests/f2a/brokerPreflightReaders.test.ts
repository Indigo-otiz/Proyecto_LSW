// Local (sin PR): lectores de preflight de IBKR (TWS) y Webull con dobles. Ningún broker real, ninguna transmisión.
import { describe, expect, it, vi } from 'vitest';
import type { BrokerOrderIntent } from '@sixseven/contracts';
import { computeAlpacaCapacity } from '../../projects/rest-api/options_api/src/services/brokers/alpacaCapacity.js';
import { OptionsOrderPreflight } from '../../projects/rest-api/options_api/src/services/f2a/optionsOrderPreflight.js';
import { AlpacaAnalysisEvidenceService } from '../../projects/rest-api/options_api/src/services/brokers/alpacaAnalysisEvidence.js';
import { createIbkrPreflightReader, createWebullPreflightReader, ibkrToReads, webullToReads } from '../../projects/rest-api/options_api/src/services/f2a/brokerPreflightReaders.js';
import { getLocalOptionsBrokers } from '../../projects/rest-api/options_api/src/config/envLoader.js';

const NOW = '2026-12-05T18:00:00.000Z';
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const intent = (over: Partial<BrokerOrderIntent> = {}): BrokerOrderIntent => ({
  id: '11111111-1111-4111-8111-111111111111', clientOrderId: 'local-reader-0001', accountId: ACC, ownerRef: 'a@x.com', broker: 'IBKR',
  strategyType: 'CASH_SECURED_PUT', symbol: 'NVDA', optionSymbol: 'NVDA270115P00120000', orderAction: 'SELL_TO_OPEN', contractsCount: 1,
  strikeCents: 12000, limitPriceCents: 400, orderType: 'LIMIT', requiredCollateralCents: 1_200_000, requiredShares: 0, status: 'CREATED',
  brokerOrderId: null, filledQuantity: 0, filledAvgPriceCents: null, lastErrorMessage: null, createdAt: NOW, updatedAt: NOW, ...over,
});
// Forma real devuelta por el worker de TWS (cuenta de práctica).
const ibkrAccount = { accountId: 'DUR306919', currency: 'USD', NetLiquidation: '986839.04', TotalCashValue: '478288.21', BuyingPower: '3295383.25', GrossPositionValue: '508418.81' };
const stk = (symbol: string, position: number) => ({ position, averageCost: 1, marketPrice: 1, marketValue: 1, unrealizedPNL: 0, secType: 'STK', symbol, localSymbol: symbol, lastTradeDateOrContractMonth: '', right: '0', strike: 0 });
const opt = (symbol: string, position: number, right: string, strike: number, expiry = '20270115') => ({ ...stk(symbol, position), secType: 'OPT', right, strike, lastTradeDateOrContractMonth: expiry, multiplier: '100', currency: 'USD' });
const ibkrRaw = (positions: unknown[], orders: unknown[] = []) => ({ account: ibkrAccount, positions: { items: positions }, orders: { items: orders } });

describe('IBKR · normalización a la capacidad', () => {
  it('acciones largas y sin órdenes: efectivo (no poder de compra) y acciones libres verificadas', () => {
    const reads = ibkrToReads(ibkrRaw([stk('AAPL', 810), stk('GOOGL', 500)]))!;
    const cap = computeAlpacaCapacity(reads, 'AAPL');
    expect(cap.obligationsKnown).toBe(true);
    expect(cap.cashCents).toBe(47_828_821); // TotalCashValue, no los 3.29 M de BuyingPower por margen
    expect(cap.freeShares).toBe(810);
  });
  it('un put corto reserva su colateral y un call descubierto bloquea', () => {
    const put = computeAlpacaCapacity(ibkrToReads(ibkrRaw([stk('AAPL', 100), opt('NVDA', -2, 'P', 100)]))!, 'AAPL');
    expect(put.obligationsKnown).toBe(true);
    expect(put.reserveCents).toBe(2 * 100 * 100 * 100); // strike 100 × 100 × 2 contratos, en centavos
    const naked = computeAlpacaCapacity(ibkrToReads(ibkrRaw([opt('NVDA', -1, 'C', 150)]))!, 'NVDA');
    expect(naked.obligationsKnown).toBe(false);
  });
  it('una orden activa o de estado desconocido bloquea; las terminales se ignoran', () => {
    const open = computeAlpacaCapacity(ibkrToReads(ibkrRaw([stk('AAPL', 1)], [{ status: 'Submitted', symbol: 'AAPL' }]))!, 'AAPL');
    expect(open.obligationsKnown).toBe(false);
    const odd = computeAlpacaCapacity(ibkrToReads(ibkrRaw([], [{ status: 'EstadoNuevo', symbol: 'AAPL' }]))!, 'AAPL');
    expect(odd.obligationsKnown).toBe(false);
    const done = computeAlpacaCapacity(ibkrToReads(ibkrRaw([stk('AAPL', 1)], [{ status: 'Filled' }, { status: 'Cancelled' }]))!, 'AAPL');
    expect(done.obligationsKnown).toBe(true);
  });
  it('un instrumento no reconocido (futuros, opción sin vencimiento) bloquea; respuestas incompletas no se normalizan', () => {
    expect(computeAlpacaCapacity(ibkrToReads(ibkrRaw([{ ...stk('ES', 1), secType: 'FUT' }]))!, 'AAPL').obligationsKnown).toBe(false);
    expect(computeAlpacaCapacity(ibkrToReads(ibkrRaw([opt('NVDA', -1, 'P', 100, '')]))!, 'NVDA').obligationsKnown).toBe(false);
    expect(ibkrToReads({ account: { ...ibkrAccount, TotalCashValue: undefined }, positions: { items: [] }, orders: { items: [] } })).toBeNull();
    expect(ibkrToReads({ account: ibkrAccount, positions: {}, orders: { items: [] } })).toBeNull();
  });
});

describe('IBKR · lector y preflight', () => {
  const adapter = (over: Partial<Record<'account' | 'positions' | 'orders' | 'contract', unknown>> = {}) => ({
    readRaw: vi.fn(async (_c: unknown, action: string) => {
      const base: Record<string, unknown> = { account: ibkrAccount, positions: { items: [stk('AAPL', 10)] }, orders: { items: [] },
        contract: { conId: 1, strike: 120, underlying: 'NVDA', right: 'P' } };
      const v = over[action as keyof typeof over] ?? base[action];
      if (v instanceof Error) throw v;
      return v;
    }),
  });
  const creds = { apiKey: 'DUR306919', secretKey: 'TWS', paper: true, baseUrl: '127.0.0.1:7497', ibkrChannel: 'TWS' } as any;
  const run = (r: ReturnType<typeof createIbkrPreflightReader>, over: Partial<BrokerOrderIntent> = {}, c = creds) =>
    new OptionsOrderPreflight({ IBKR: r }, () => NOW).check(intent(over), c, 'DUR306919');

  it('CSP con efectivo suficiente y contrato calificado pasa; el nivel se declara NO verificado', async () => {
    const out = await run(createIbkrPreflightReader(adapter(), () => NOW));
    expect(out.passed).toBe(true);
    expect(out.checks.find((c) => c.id === 'OPTIONS_LEVEL')!.detail).toContain('NO verificado');
    expect(out.capacity).toMatchObject({ kind: 'CASH', required: 1_200_000, verified: 47_828_821, source: 'IBKR_CASH_BALANCE' });
  });
  it('efectivo insuficiente, contrato inexistente y canal Gateway fallan cerrado', async () => {
    const poor = await run(createIbkrPreflightReader(adapter({ account: { ...ibkrAccount, TotalCashValue: '100.00' } }), () => NOW));
    expect(poor).toMatchObject({ passed: false, code: 'INSUFFICIENT_VERIFIED_CASH' });
    const err404 = Object.assign(new Error('x'), { status: 404 });
    const noContract = await run(createIbkrPreflightReader(adapter({ contract: err404 }), () => NOW));
    expect(noContract).toMatchObject({ passed: false, code: 'CONTRACT_NOT_TRADABLE' });
    const gateway = await run(createIbkrPreflightReader(adapter(), () => NOW), {}, { ...creds, ibkrChannel: 'GATEWAY' });
    expect(gateway).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
  });
  it('la cuenta leída debe ser la vinculada y TWS caído no se interpreta como capacidad', async () => {
    const other = await new OptionsOrderPreflight({ IBKR: createIbkrPreflightReader(adapter(), () => NOW) }, () => NOW).check(intent(), creds, 'DUR000000');
    expect(other).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
    const down = await run(createIbkrPreflightReader(adapter({ account: new Error('TWS caído') }), () => NOW));
    expect(down).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
  });
  it('Covered Call usa las acciones libres leídas, no el total ni el poder de compra', async () => {
    const cc = (n: number) => run(createIbkrPreflightReader(adapter({ positions: { items: [stk('AAPL', n)] }, contract: { conId: 2, strike: 400, underlying: 'AAPL', right: 'C' } }), () => NOW),
      { strategyType: 'COVERED_CALL', symbol: 'AAPL', optionSymbol: 'AAPL270115C00400000', strikeCents: 40000, requiredCollateralCents: 0, requiredShares: 100 });
    expect((await cc(100)).passed).toBe(true);
    expect(await cc(99)).toMatchObject({ passed: false, code: 'INSUFFICIENT_VERIFIED_SHARES' });
  });
});

describe('Webull · normalización, lector y preflight', () => {
  const wAccount = { accountNumber: 'DEL7LZE3', currency: 'USD', cashCents: 100_000_000 };
  it('solo las acciones se reconocen; opciones o instrumentos desconocidos bloquean; las órdenes activas bloquean', () => {
    const ok = webullToReads({ account: wAccount, positions: [{ symbol: 'AAPL', instrument_type: 'EQUITY', position: '5' }], orders: [{ status: 'FILLED' }, { status: 'CANCELLED' }] })!;
    expect(computeAlpacaCapacity(ok, 'AAPL')).toMatchObject({ obligationsKnown: true, cashCents: 100_000_000, freeShares: 5 });
    const option = webullToReads({ account: wAccount, positions: [{ symbol: 'AAPL', instrument_type: 'OPTION', position: '-1' }], orders: [] })!;
    expect(computeAlpacaCapacity(option, 'AAPL').obligationsKnown).toBe(false);
    const working = webullToReads({ account: wAccount, positions: [], orders: [{ status: 'WORKING', symbol: 'AAPL' }] })!;
    expect(computeAlpacaCapacity(working, 'AAPL').obligationsKnown).toBe(false);
    expect(webullToReads({ account: { ...wAccount, cashCents: -1 }, positions: [], orders: [] })).toBeNull();
  });
  it('el preflight de CSP pasa con efectivo suficiente y difiere el contrato a la previsualización oficial', async () => {
    const adapter = { getAccount: vi.fn(async () => ({ ...wAccount, accountId: 'x', status: 'ACTIVE', buyingPowerCents: 1, optionsTradingLevel: 0, tradingBlocked: false, transfersBlocked: false })),
      readRawPositions: vi.fn(async () => []), readRawOrders: vi.fn(async () => []) };
    const out = await new OptionsOrderPreflight({ WEBULL: createWebullPreflightReader(adapter as any, () => NOW) }, () => NOW)
      .check(intent({ broker: 'WEBULL' }), { apiKey: 'k', secretKey: 's', paper: true } as any, 'DEL7LZE3');
    expect(out.passed).toBe(true);
    expect(out.checks.find((c) => c.id === 'CONTRACT')!.detail).toContain('previsualización oficial');
    const bad = await new OptionsOrderPreflight({ WEBULL: createWebullPreflightReader(adapter as any, () => NOW) }, () => NOW)
      .check(intent({ broker: 'WEBULL', optionSymbol: 'NO-ES-OCC' }), { apiKey: 'k', secretKey: 's', paper: true } as any, 'DEL7LZE3');
    expect(bad).toMatchObject({ passed: false, code: 'CONTRACT_NOT_TRADABLE' });
  });
  it('un error del broker (p. ej. IP no permitida) deja la capacidad como no verificable', async () => {
    const adapter = { getAccount: vi.fn(async () => { throw new Error('Webull getAccount error (401): IP_NOT_ALLOWED'); }), readRawPositions: vi.fn(), readRawOrders: vi.fn() };
    const out = await new OptionsOrderPreflight({ WEBULL: createWebullPreflightReader(adapter as any, () => NOW) }, () => NOW)
      .check(intent({ broker: 'WEBULL' }), { apiKey: 'k', secretKey: 's', paper: true } as any, 'DEL7LZE3');
    expect(out).toMatchObject({ passed: false, code: 'CAPACITY_NOT_VERIFIABLE' });
  });
});

describe('LOCAL_OPTIONS_BROKERS', () => {
  it('se lee solo del entorno del proceso, ignora valores no válidos y por omisión está vacía', () => {
    const prev = process.env['LOCAL_OPTIONS_BROKERS'];
    try {
      delete process.env['LOCAL_OPTIONS_BROKERS'];
      expect(getLocalOptionsBrokers().size).toBe(0);
      process.env['LOCAL_OPTIONS_BROKERS'] = ' alpaca, WEBULL ,ibkr,xx';
      expect([...getLocalOptionsBrokers()].sort()).toEqual(['ALPACA', 'IBKR', 'WEBULL']);
    } finally { if (prev === undefined) delete process.env['LOCAL_OPTIONS_BROKERS']; else process.env['LOCAL_OPTIONS_BROKERS'] = prev; }
  });
});

describe('lectura de análisis (Estrategia propia) para IBKR/Webull — solo lectura', () => {
  const at = '2026-12-05T10:00:00.000Z';
  const own = { ok: true as const, accountId: 'acc-ibkr', accountNumber: 'DU306919', broker: 'IBKR_GATEWAY', credentials: { apiKey: 'localhost', secretKey: 'x' } };
  const query = { email: 'a@b.test', accountId: 'acc-ibkr', datastore: 'POSTGRES_SUPABASE' as const, symbol: 'IWM' };
  const raw = (positions: any[] = [], orders: any[] = []) => ({
    account: { accountId: 'DU306919', currency: 'USD', TotalCashValue: '478288.21' },
    positions: { items: positions }, orders: { items: orders },
  });
  const service = (r: ReturnType<typeof raw>) => new AlpacaAnalysisEvidenceService(async () => own, fetch, () => at,
    { IBKR: async () => ibkrToReads(r) });

  it('IBKR sin posiciones ni órdenes: efectivo verificado, 0 acciones, fuente IBKR', async () => {
    const r = await service(raw()).read(query);
    expect(r.evidence.availableCash.value).toBe(478288.21);
    expect(r.evidence.availableCash.source).toBe('MIN_IBKR_CASH_AND_OPTIONS_BUYING_POWER');
    expect(r.commitments.status).toBe('COMPLETE');
    expect(r.source).toBe('IBKR_BROKER_RESPONSE');
  });
  it('IBKR con acciones: usa el costo promedio por acción del broker', async () => {
    const r = await service(raw([{ symbol: 'IWM', secType: 'STK', position: 200, averageCost: 210.5 }])).read(query);
    expect(r.evidence.availableShares.value).toBe(200);
    expect(r.evidence.averageCostPerShare.value).toBe(210.5);
  });
  it('IBKR con una orden abierta: no se acredita nada (conservador)', async () => {
    const r = await service(raw([], [{ symbol: 'IWM', status: 'Submitted' }])).read(query);
    expect(r.commitments.status).toBe('UNAVAILABLE');
    expect(r.evidence.availableCash.value).toBeNull();
  });
  it('si el lector no pudo leer con certeza: 503 BROKER_READ_UNAVAILABLE, nunca saldos supuestos', async () => {
    const s = new AlpacaAnalysisEvidenceService(async () => own, fetch, () => at, { IBKR: async () => null });
    await expect(s.read(query)).rejects.toMatchObject({ status: 503, code: 'BROKER_READ_UNAVAILABLE' });
  });
  it('sin lector configurado para ese broker: 422', async () => {
    const s = new AlpacaAnalysisEvidenceService(async () => own, fetch, () => at, {});
    await expect(s.read(query)).rejects.toMatchObject({ status: 422, code: 'ANALYSIS_BROKER_NOT_SUPPORTED' });
  });
});
