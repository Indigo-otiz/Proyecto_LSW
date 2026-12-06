// v2-ordenes-paper-desde-modos · D1 · [BRK-05], [BRK-06], [BRK-09]. Intención válida con la transmisión bloqueada.
// Sin red ni broker: repositorio en memoria y adaptador doble que registra cualquier llamada.
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';
import { assertOptionIntentRules, newYorkSessionDate, parseOcc, OptionIntentRuleError } from '../../projects/rest-api/options_api/src/services/f2a/optionOrderRules.js';

const PAPER: BrokerAccountRecord = {
  id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', userId: 'u-1', broker: 'ALPACA', accountNumber: 'PA11112222',
  environment: 'PAPER', totalCashCents: 10_000_000, reservedCollateralCents: 0, availableFreeCashCents: 10_000_000, isActive: true,
};
const LIVE = { ...PAPER, id: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33', accountNumber: 'LV33334444', environment: 'LIVE' } as unknown as BrokerAccountRecord;

const csp = (over: Record<string, unknown> = {}) => ({
  clientOrderId: `d1-${Math.random().toString(36).slice(2, 10)}`, accountId: PAPER.id, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT',
  symbol: 'AAPL', optionSymbol: 'AAPL301220P00200000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 20000,
  limitPriceCents: 250, orderType: 'LIMIT', ...over,
});

describe('D1 · intención de opción válida (transmisión bloqueada)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(PAPER);
    await repo.save(LIVE);
    const v2Router = createV2Router({ orderIntentController: new OrderIntentController(new OrderIntentService(repo, repo, repo)), cashController: new CashController(new CashService(repo, repo)) });
    app = createApp(parseConfiguration({}), { healthService: createHealthService(), v2Router, logger: { log: () => {} } });
  });
  const create = (body: Record<string, unknown>) => request(app).post('/api/v2/orders/intents').send(body);
  const intentsOf = async () => repo.listByAccount(PAPER.id);

  it('BRK-05-A CSP sin contrato: 400 INVALID_OPTION_CONTRACT, sin intención ni reserva; nunca se trata como acciones', async () => {
    const before = await repo.getAccountCash(PAPER.id);
    for (const optionSymbol of ['', undefined]) {
      const res = await create(csp({ optionSymbol }));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_OPTION_CONTRACT');
    }
    expect(await intentsOf()).toEqual([]);
    expect(await repo.getAccountCash(PAPER.id)).toEqual(before); // ninguna reserva de colateral
  });

  it('BRK-05-B tipo, subyacente o strike incoherentes: 400 INVALID_OPTION_CONTRACT', async () => {
    const cases = [
      { strategyType: 'COVERED_CALL', optionSymbol: 'AAPL301220P00200000' }, // CC con un put
      { optionSymbol: 'AAPL301220C00200000' }, // CSP con un call
      { optionSymbol: 'MSFT301220P00200000' }, // otro subyacente
      { strikeCents: 19500 }, // strike distinto del contrato
      { optionSymbol: 'AAPL301399P00200000' }, // fecha imposible
    ];
    for (const over of cases) {
      const res = await create(csp(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_OPTION_CONTRACT');
    }
    expect(await intentsOf()).toEqual([]);
  });

  it('BRK-05-C contrato vencido respecto de la sesión de Nueva York: 400 OPTION_CONTRACT_EXPIRED', async () => {
    const res = await create(csp({ optionSymbol: 'AAPL200117P00200000' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('OPTION_CONTRACT_EXPIRED');
    expect(await intentsOf()).toEqual([]);
  });

  it('BRK-06-A campos ausentes: 400 VALIDATION_ERROR con la ruta del campo; nada se completa por omisión', async () => {
    for (const field of ['strategyType', 'symbol', 'orderAction', 'contractsCount', 'broker']) {
      const body = csp();
      delete (body as Record<string, unknown>)[field];
      const res = await create(body);
      expect(res.status, field).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.map((i: { path: string[] }) => i.path.join('.'))).toContain(field);
    }
    expect(await intentsOf()).toEqual([]);
  });

  it('BRK-06-B venta a la apertura a mercado o sin precio: 400 LIMIT_PRICE_REQUIRED', async () => {
    for (const over of [{ orderType: 'MARKET' }, { limitPriceCents: null }, { limitPriceCents: 0 }]) {
      const res = await create(csp(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(res.body.error.code).toBe('LIMIT_PRICE_REQUIRED');
    }
    expect(await intentsOf()).toEqual([]);
  });

  it('BRK-09-A cuenta LIVE: 404 indistinguible de una cuenta inexistente', async () => {
    const live = await create(csp({ accountId: LIVE.id }));
    const missing = await create(csp({ accountId: '99999999-9999-4999-a999-999999999999' }));
    expect([live.status, missing.status]).toEqual([404, 404]);
    expect(live.body.error.code).toBe(missing.body.error.code);
    expect(await repo.listByAccount(LIVE.id)).toEqual([]);
  });

  it('una intención válida se crea (201) y sigue sin transmitirse: estado CREATED', async () => {
    const res = await create(csp());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'CREATED', optionSymbol: 'AAPL301220P00200000', strikeCents: 20000, limitPriceCents: 250 });
  });
});

describe('D1 · reglas puras del contrato', () => {
  it('parseOcc interpreta raíz, vencimiento, tipo y strike, y rechaza lo inválido', () => {
    expect(parseOcc('AAPL261231P00335000')).toEqual({ root: 'AAPL', expiration: '2026-12-31', type: 'PUT', strikeCents: 33500 });
    expect(parseOcc('spy270115c00512500')).toEqual({ root: 'SPY', expiration: '2027-01-15', type: 'CALL', strikeCents: 51250 });
    for (const bad of ['', 'AAPL', 'AAPL261231X00335000', 'AAPL261331P00335000', 'AAPL261231P00000000', 'AAPL261231P00335001']) expect(parseOcc(bad)).toBeNull();
  });
  it('la fecha de sesión es la de Nueva York, no la UTC', () => {
    expect(newYorkSessionDate('2026-11-26T03:00:00.000Z')).toBe('2026-11-25'); // 22:00 en Nueva York
    expect(newYorkSessionDate('2026-11-26T15:00:00.000Z')).toBe('2026-11-26');
  });
  it('un contrato que vence hoy sigue vigente durante la sesión; ayer ya no', () => {
    const base = { clientOrderId: 'x'.repeat(10), accountId: PAPER.id, broker: 'ALPACA' as const, strategyType: 'CASH_SECURED_PUT' as const, symbol: 'AAPL',
      orderAction: 'SELL_TO_OPEN' as const, contractsCount: 1, strikeCents: 20000, limitPriceCents: 100, orderType: 'LIMIT' as const };
    expect(() => assertOptionIntentRules({ ...base, optionSymbol: 'AAPL261125P00200000' }, '2026-11-25T18:00:00.000Z')).not.toThrow();
    expect(() => assertOptionIntentRules({ ...base, optionSymbol: 'AAPL261124P00200000' }, '2026-11-25T18:00:00.000Z')).toThrow(OptionIntentRuleError);
  });
  it('las órdenes de acciones (SPOT_STOCK) no exigen contrato de opción', () => {
    expect(() => assertOptionIntentRules({ clientOrderId: 'y'.repeat(10), accountId: PAPER.id, broker: 'ALPACA', strategyType: 'SPOT_STOCK', symbol: 'AAPL',
      optionSymbol: '', orderAction: 'BUY', contractsCount: 10, strikeCents: 0, limitPriceCents: 20000, orderType: 'LIMIT' }, '2026-11-25T18:00:00.000Z')).not.toThrow();
  });
});
