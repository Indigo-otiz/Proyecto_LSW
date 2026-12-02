import { describe, it, expect } from 'vitest';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import type { BrokerOrderIntent, BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';

describe('InMemoryF2ARepository', () => {
  const account: BrokerAccountRecord = {
    id: '11111111-1111-1111-1111-111111111111',
    userId: '22222222-2222-2222-2222-222222222222',
    broker: 'ALPACA',
    accountNumber: 'PA12345678',
    environment: 'PAPER',
    totalCashCents: 1000000, // $10,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 1000000,
    isActive: true,
  };

  it('saves and finds account by id and account number', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save(account);

    const found = await repo.findAccountById(account.id);
    expect(found).not.toBeNull();
    expect(found?.broker).toBe('ALPACA');
    expect(found?.availableFreeCashCents).toBe(1000000);

    const byNum = await repo.findByAccountNumber('ALPACA', 'PA12345678');
    expect(byNum?.id).toBe(account.id);
  });

  it('reserves cash when available and updates available free cash', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save(account);

    const success = await repo.reserveCash(account.id, 950000); // Reserve $9,500
    expect(success).toBe(true);

    const cash = await repo.getAccountCash(account.id);
    expect(cash?.reservedCollateralCents).toBe(950000);
    expect(cash?.availableFreeCashCents).toBe(50000); // $500 free

    // Trying to reserve another $1,000 should fail because only $500 is free
    const fail = await repo.reserveCash(account.id, 100000);
    expect(fail).toBe(false);
  });

  it('releases reserved cash correctly', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save(account);
    await repo.reserveCash(account.id, 950000);

    await repo.releaseCash(account.id, 950000);
    const cash = await repo.getAccountCash(account.id);
    expect(cash?.reservedCollateralCents).toBe(0);
    expect(cash?.availableFreeCashCents).toBe(1000000);
  });

  it('creates order intent and prevents duplicate clientOrderId', async () => {
    const repo = new InMemoryF2ARepository();
    const intent: BrokerOrderIntent = {
      id: '33333333-3333-3333-3333-333333333333',
      clientOrderId: 'csp-order-001-a',
      accountId: account.id,
      ownerRef: 'user-1',
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'AAPL',
      optionSymbol: 'AAPL261120P00095000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 9500,
      limitPriceCents: 250,
      orderType: 'LIMIT',
      requiredCollateralCents: 950000,
      requiredShares: 0,
      status: 'CREATED',
      brokerOrderId: null,
      filledQuantity: 0,
      filledAvgPriceCents: null,
      lastErrorMessage: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const saved = await repo.create(intent);
    expect(saved.id).toBe(intent.id);

    // Duplicate clientOrderId throws
    await expect(repo.create(intent)).rejects.toThrow('Duplicate clientOrderId');

    const byClientId = await repo.findByClientOrderId('csp-order-001-a');
    expect(byClientId?.symbol).toBe('AAPL');
  });
});
