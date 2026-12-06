import { describe, expect, it, vi } from 'vitest';
import type { BrokerAdapterPort, BrokerOrderIntent, BrokerReadPort } from '@sixseven/contracts';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService, CoveredSharesNotVerifiedError } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { BrokerReadService, BrokerReadUnavailableError } from '../../projects/rest-api/options_api/src/services/brokers/brokerReadService.js';
import { createTransmissionGate } from '../../projects/rest-api/options_api/src/routes/v2/transmissionGate.js';

// DOBLES (L0–L1): lectores y adaptadores simulados. Ninguna lectura ni transmisión reales; no certifica ningún broker.
const ACC = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const creds = { apiKey: 'K', secretKey: 'S', paper: true as const };

const reader = (over: Partial<BrokerReadPort> = {}): BrokerReadPort => ({
  brokerId: 'ALPACA',
  getPositions: vi.fn(async () => ({ provenance: 'BROKER_RESPONSE' as const, positions: [{ symbol: 'AAPL', quantity: 250 }] })),
  listOrders: vi.fn(async () => ({ provenance: 'BROKER_RESPONSE' as const, orders: [{ brokerOrderId: 'BRK-OURS', status: 'accepted' }, { brokerOrderId: 'BRK-EXT', status: 'filled', filledQuantity: 1 }] })),
  ...over,
});

async function setup(shareReader?: { getShares: (...a: any[]) => Promise<number | null> }) {
  const repo = new InMemoryF2ARepository();
  await repo.save({ id: ACC, userId: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-1', environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' });
  const now = '2026-11-17T12:00:00.000Z';
  const base = { accountId: ACC, ownerRef: 'a@x.com', broker: 'ALPACA', symbol: 'AAPL', optionSymbol: 'AAPL301220C00230000', contractsCount: 2, strikeCents: 23000, limitPriceCents: 200, orderType: 'LIMIT', requiredCollateralCents: 0, requiredShares: 200, status: 'CREATED', brokerOrderId: null, filledQuantity: 0, filledAvgPriceCents: null, lastErrorMessage: null, createdAt: now, updatedAt: now } as const;
  await repo.create({ ...base, id: 'cc-1', clientOrderId: 'order-cc-1', strategyType: 'COVERED_CALL', orderAction: 'SELL_TO_OPEN' } as BrokerOrderIntent);
  await repo.create({ ...base, id: 'btc-1', clientOrderId: 'order-btc-1', strategyType: 'COVERED_CALL', orderAction: 'BUY_TO_CLOSE', requiredShares: 0 } as BrokerOrderIntent);
  const port = {
    brokerId: 'ALPACA', preflightOrder: vi.fn(async () => ({ passed: true })),
    submitOrder: vi.fn(async (i: any) => ({ status: 'ACCEPTED' as const, clientOrderId: i.clientOrderId, brokerOrderId: 'BRK-OURS', provenance: 'BROKER_RESPONSE' as const })),
    getOrderStatus: vi.fn(), getAccount: vi.fn(), cancelOrder: vi.fn(),
  } as unknown as BrokerAdapterPort;
  const exec = new OrderExecutionService(repo, repo, repo, new Map<any, BrokerAdapterPort>([['ALPACA', port]]), undefined, undefined, undefined, shareReader);
  return { repo, exec, port };
}

describe('4.11 lectura de órdenes externas y posiciones (solo lectura)', () => {
  it('una orden no originada en SIXSEVEN se presenta como EXTERNA y no altera el libro ni las intenciones', async () => {
    const { repo } = await setup();
    await repo.updateStatus('cc-1', 'ACCEPTED', { brokerOrderId: 'BRK-OURS' });
    const before = JSON.stringify([await repo.listLedgerEntries(ACC), await repo.getAccountCash(ACC), await repo.listByAccount(ACC)]);
    const orders = await new BrokerReadService(new Map([['ALPACA', reader()]]), repo).listOrdersWithOrigin('ALPACA', ACC, creds);
    expect(orders).toEqual([
      { brokerOrderId: 'BRK-OURS', status: 'accepted', origin: 'SIXSEVEN' },
      { brokerOrderId: 'BRK-EXT', status: 'filled', filledQuantity: 1, origin: 'EXTERNAL' },
    ]);
    expect(JSON.stringify([await repo.listLedgerEntries(ACC), await repo.getAccountCash(ACC), await repo.listByAccount(ACC)])).toBe(before);
  });

  it('sin lector, o con lectura que no es del broker, no hay datos (nunca se fabrican)', async () => {
    const { repo } = await setup();
    await expect(new BrokerReadService(new Map(), repo).listOrdersWithOrigin('ALPACA', ACC, creds)).rejects.toBeInstanceOf(BrokerReadUnavailableError);
    const doubled = reader({ listOrders: vi.fn(async () => ({ provenance: 'TEST_DOUBLE' as const, orders: [] })) });
    await expect(new BrokerReadService(new Map([['ALPACA', doubled]]), repo).listOrdersWithOrigin('ALPACA', ACC, creds)).rejects.toBeInstanceOf(BrokerReadUnavailableError);
  });

  it('getShares suma la posición del subyacente y devuelve null ante lectura ausente, fallida o no confiable', async () => {
    const { repo } = await setup();
    const svc = (r?: BrokerReadPort) => new BrokerReadService(new Map(r ? [['ALPACA', r]] : []), repo);
    expect(await svc(reader()).getShares('ALPACA', 'aapl', creds)).toBe(250);
    expect(await svc(reader()).getShares('ALPACA', 'MSFT', creds)).toBe(0);
    expect(await svc().getShares('ALPACA', 'AAPL', creds)).toBeNull();
    expect(await svc(reader({ getPositions: vi.fn(async () => { throw new Error('boom'); }) })).getShares('ALPACA', 'AAPL', creds)).toBeNull();
    expect(await svc(reader({ getPositions: vi.fn(async () => ({ provenance: 'LOCAL' as const, positions: [{ symbol: 'AAPL', quantity: 999 }] })) })).getShares('ALPACA', 'AAPL', creds)).toBeNull();
  });
});

describe('3.6 Covered Call exige acciones leídas del broker', () => {
  it('CC sin lector de posiciones: no se aprueba ni se contacta al broker', async () => {
    const { exec, port } = await setup();
    await expect(exec.submitOrder('cc-1', creds)).rejects.toBeInstanceOf(CoveredSharesNotVerifiedError);
    expect(port.preflightOrder).not.toHaveBeenCalled();
    expect(port.submitOrder).not.toHaveBeenCalled();
  });

  it('CC con lectura ausente (null): no se aprueba', async () => {
    const { exec, port } = await setup({ getShares: async () => null });
    await expect(exec.submitOrder('cc-1', creds)).rejects.toThrow(/posiciones del broker/);
    expect(port.submitOrder).not.toHaveBeenCalled();
  });

  it('CC con acciones insuficientes (150 < 200): no se aprueba', async () => {
    const { exec, port } = await setup({ getShares: async () => 150 });
    await expect(exec.submitOrder('cc-1', creds)).rejects.toThrow(/insuficientes/);
    expect(port.submitOrder).not.toHaveBeenCalled();
  });

  it('CC con acciones suficientes leídas del broker: sigue a preflight y envío; BUY_TO_CLOSE no exige acciones', async () => {
    const getShares = vi.fn(async () => 200);
    const { exec, port } = await setup({ getShares });
    expect((await exec.submitOrder('cc-1', creds)).intent.status).toBe('ACCEPTED');
    expect(getShares).toHaveBeenCalledWith('ALPACA', 'AAPL', creds);
    const { exec: exec2, port: port2 } = await setup({ getShares: async () => null });
    expect((await exec2.submitOrder('btc-1', creds)).intent.status).toBe('ACCEPTED'); // el cierre no vende acciones nuevas
    expect(port2.submitOrder).toHaveBeenCalledTimes(1);
  });

  it('al crear un CC de apertura se registran 100 acciones por contrato; un CSP no las requiere', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: ACC, userId: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-1', environment: 'PAPER', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true, cashSource: 'BROKER' });
    const svc = new OrderIntentService(repo, repo, repo);
    const input = { clientOrderId: 'order-cc-new', accountId: ACC, broker: 'ALPACA', strategyType: 'COVERED_CALL', symbol: 'AAPL', optionSymbol: 'AAPL301220C00230000', orderAction: 'SELL_TO_OPEN', contractsCount: 3, strikeCents: 23000, limitPriceCents: 200, orderType: 'LIMIT' } as const;
    expect((await svc.createIntent(input as any, 'a@x.com')).intent.requiredShares).toBe(300);
    expect((await svc.createIntent({ ...input, clientOrderId: 'order-csp-new', strategyType: 'CASH_SECURED_PUT', optionSymbol: 'AAPL301220P00220000', strikeCents: 22000, contractsCount: 1 } as any, 'a@x.com')).intent.requiredShares).toBe(0);
  });
});

describe('3.4 inventario de rutas que pueden transmitir: la compuerta P-1 las cubre todas', () => {
  const gate = createTransmissionGate(() => false);
  const blocked = (method: string, path: string) => {
    let status = 0;
    gate({ method, path } as any, { status: (c: number) => { status = c; return { json: () => undefined }; } } as any, () => { status = 200; });
    return status === 403;
  };
  it('submit, reconcile, cancel, cc/csp, /brokers/*/orders y /trading/reconcile quedan bloqueadas; crear, revisar y confirmar no transmiten', () => {
    for (const p of ['/orders/intents/x/submit', '/orders/intents/x/reconcile', '/orders/intents/x/cancel', '/orders/cc', '/orders/csp/preview', '/brokers/alpaca/orders', '/brokers/webull/orders/x/cancel', '/brokers/ibkr/orders', '/trading/reconcile']) {
      expect(blocked('POST', p), p).toBe(true);
    }
    for (const p of ['/orders/intents', '/orders/intents/x/confirm', '/auth/accounts/x/verify']) expect(blocked('POST', p), p).toBe(false);
    expect(blocked('GET', '/orders/intents/x/submit')).toBe(false); // las lecturas no transmiten
  });
});
