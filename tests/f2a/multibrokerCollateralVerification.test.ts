import { describe, it, expect, vi } from 'vitest';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderExecutionService, CollateralNotVerifiedError } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import type { BrokerOrderIntent } from '@sixseven/contracts';

let mockDbAccount: any = null;
vi.mock('../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js', () => ({
  DualDatabaseManager: {
    getInstance: () => ({
      getBrokerAccountById: async (id: string) => (mockDbAccount?.id === id ? mockDbAccount : null),
      saveOrderIntent: async () => ({ durable: true, stores: ['POSTGRES_SUPABASE'] }),
    }),
  },
}));

describe('Verificación de colateral y saldo con los 3 brokers (ALPACA, WEBULL, IBKR)', () => {
  const brokers = [
    { name: 'ALPACA', code: 'ALPACA', id: 'acc-alpaca-1' },
    { name: 'WEBULL', code: 'WEBULL', id: 'acc-webull-1' },
    { name: 'IBKR', code: 'IBKR', id: 'acc-ibkr-1' },
  ] as const;

  for (const b of brokers) {
    it(`aprueba transmisión cuando la cuenta de ${b.name} tiene cashSource BROKER`, async () => {
      const repo = new InMemoryF2ARepository();
      await repo.save({
        id: b.id,
        userId: 'user-1',
        broker: b.code as any,
        accountNumber: `ACT-${b.code}-123`,
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'BROKER',
      });

      const intent: BrokerOrderIntent = {
        id: `intent-${b.code}`,
        clientOrderId: `ord-${b.code}-test-01`,
        accountId: b.id,
        ownerRef: 'user-1',
        broker: b.code as any,
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 100,
        strikeCents: 22423,
        limitPriceCents: 22423,
        orderType: 'LIMIT',
        requiredCollateralCents: 2242300,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = {
        preflightOrder: vi.fn(async () => ({ passed: true, requiredCollateralCents: 2242300, estimatedCommissionUSD: 0 })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-123' })),
      };
      const adapters = new Map([[b.code, mockAdapter as any]]);
      const exec = new OrderExecutionService(repo, repo, repo, adapters as any);

      const res = await exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' });
      expect(res.submission.status).toBe('ACCEPTED');
      expect(res.intent.status).toBe('ACCEPTED');
      expect(mockAdapter.submitOrder).toHaveBeenCalledOnce();
    });

    it(`rechaza transmisión con CollateralNotVerifiedError cuando la cuenta de ${b.name} tiene cashSource DEFAULT`, async () => {
      mockDbAccount = null;
      const repo = new InMemoryF2ARepository();
      await repo.save({
        id: b.id,
        userId: 'user-1',
        broker: b.code as any,
        accountNumber: `ACT-${b.code}-123`,
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'DEFAULT',
      });

      const intent: BrokerOrderIntent = {
        id: `intent-fail-${b.code}`,
        clientOrderId: `ord-fail-${b.code}-test-01`,
        accountId: b.id,
        ownerRef: 'user-1',
        broker: b.code as any,
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 100,
        strikeCents: 22423,
        limitPriceCents: 22423,
        orderType: 'LIMIT',
        requiredCollateralCents: 2242300,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = {
        preflightOrder: vi.fn(),
        submitOrder: vi.fn(),
      };
      const adapters = new Map([[b.code, mockAdapter as any]]);
      const exec = new OrderExecutionService(repo, repo, repo, adapters as any);

      await expect(exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }))
        .rejects.toThrow(CollateralNotVerifiedError);
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it(`rehidrata y aprueba si en memoria era DEFAULT pero en BD está verificado como BROKER (${b.name})`, async () => {
      mockDbAccount = {
        id: b.id,
        broker: `${b.code}_PAPER`,
        accountNumber: `ACT-${b.code}-123`,
        totalCashUSD: 50000,
        cashSource: 'BROKER',
      };

      const repo = new InMemoryF2ARepository();
      await repo.save({
        id: b.id,
        userId: 'user-1',
        broker: b.code as any,
        accountNumber: `ACT-${b.code}-123`,
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'DEFAULT', // simulando reinicio o estado previo no actualizado
      });

      const intent: BrokerOrderIntent = {
        id: `intent-hydrate-${b.code}`,
        clientOrderId: `ord-hydrate-${b.code}-test-01`,
        accountId: b.id,
        ownerRef: 'user-1',
        broker: b.code as any,
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 100,
        strikeCents: 22423,
        limitPriceCents: 22423,
        orderType: 'LIMIT',
        requiredCollateralCents: 2242300,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = {
        preflightOrder: vi.fn(async () => ({ passed: true, requiredCollateralCents: 2242300, estimatedCommissionUSD: 0 })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-hydrate-123' })),
      };
      const adapters = new Map([[b.code, mockAdapter as any]]);
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        adapters as any,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (id) => (mockDbAccount?.id === id ? mockDbAccount : null)
      );

      const res = await exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' });
      expect(res.submission.status).toBe('ACCEPTED');
      expect(res.intent.status).toBe('ACCEPTED');
      expect(mockAdapter.submitOrder).toHaveBeenCalledOnce();
      // Verifica que el repositorio en memoria fue promovido a BROKER
      const updatedAccount = await repo.findAccountById(b.id);
      expect(updatedAccount?.cashSource).toBe('BROKER');
    });
  }

  describe('Aislamiento de almacén y validaciones normativas de titularidad y reservas', () => {
    it('Aislamiento: consulta exclusivamente el almacén y titular de la sesión sin cruzar datos', async () => {
      const accountLookupSpy = vi.fn(async (id: string, opts?: { datastore?: string; ownerId?: string }) => {
        if (opts?.datastore === 'MONGODB') {
          return {
            id,
            broker: 'ALPACA_PAPER',
            accountNumber: 'ACT-MONGO-1',
            totalCashUSD: 50000,
            cashSource: 'BROKER',
            userId: 'user-mongo',
            isActive: true,
          };
        }
        return {
          id,
          broker: 'ALPACA_PAPER',
          accountNumber: 'ACT-SUPABASE-1',
          totalCashUSD: 100000,
          cashSource: 'BROKER',
          userId: 'user-supabase',
          isActive: true,
        };
      });

      const repo = new InMemoryF2ARepository();
      const intent: BrokerOrderIntent = {
        id: 'intent-isolation-1',
        clientOrderId: 'ord-isolation-01',
        accountId: 'acc-multi-1',
        ownerRef: 'user-mongo',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 10,
        strikeCents: 20000,
        limitPriceCents: 20000,
        orderType: 'LIMIT',
        requiredCollateralCents: 200000, // $2,000
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = {
        preflightOrder: vi.fn(async () => ({ passed: true, requiredCollateralCents: 200000, estimatedCommissionUSD: 0 })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-ds-1' })),
      };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        (id, opts) => accountLookupSpy(id, opts)
      );

      const res = await exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }, { datastore: 'MONGODB' as any });
      expect(res.submission.status).toBe('ACCEPTED');
      expect(accountLookupSpy).toHaveBeenCalledWith('acc-multi-1', { datastore: 'MONGODB', ownerId: 'user-mongo' });

      // Verificamos que se hidrató la cuenta de Mongo ($50,000), no la de Supabase ($100,000)
      const savedAcc = await repo.findAccountById('acc-multi-1');
      expect(savedAcc?.totalCashCents).toBe(5000000);
      expect(savedAcc?.accountNumber).toBe('ACT-MONGO-1');
      expect(savedAcc?.userId).toBe('user-mongo');
    });

    it('Rechaza transmisión si el titular de la cuenta no coincide con el de la orden', async () => {
      const dbAccount = {
        id: 'acc-other-user',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-ALPACA-OTHER',
        totalCashUSD: 50000,
        cashSource: 'BROKER',
        userId: 'user-alice', // pertenece a Alice
      };

      const repo = new InMemoryF2ARepository();
      const intent: BrokerOrderIntent = {
        id: 'intent-intruder',
        clientOrderId: 'ord-intruder-01',
        accountId: 'acc-other-user',
        ownerRef: 'user-bob', // orden de Bob
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = {
        preflightOrder: vi.fn(),
        submitOrder: vi.fn(),
      };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => dbAccount
      );

      await expect(exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }))
        .rejects.toThrow('La cuenta de broker no pertenece al titular de la orden');
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('Acepta transmisión si el titular coincide por email (ownerEmail) aunque userId sea UUID', async () => {
      const dbAccount = {
        id: 'acc-uuid-user',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-ALPACA-UUID',
        totalCashUSD: 50000,
        cashSource: 'BROKER',
        userId: 'b1508192-982f-4c4c-845e-d4b8663921a5', // UUID de Supabase
        ownerEmail: 'indigo@equipo7.com',
      };

      const repo = new InMemoryF2ARepository();
      const intent: BrokerOrderIntent = {
        id: 'intent-email-owner',
        clientOrderId: 'ord-email-01',
        accountId: 'acc-uuid-user',
        ownerRef: 'indigo@equipo7.com',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = {
        preflightOrder: vi.fn(async () => ({ passed: true, requiredCollateralCents: 10000, estimatedCommissionUSD: 0 })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-email-1' })),
      };

      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => dbAccount
      );

      const res = await exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' });
      expect(res.submission.status).toBe('ACCEPTED');
    });

    it('Rechaza si la cuenta persistida está marcada como inactiva (isActive: false)', async () => {
      const dbAccount = {
        id: 'acc-inactive',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-ALPACA-INACTIVE',
        totalCashUSD: 50000,
        cashSource: 'BROKER',
        userId: 'user-active-test',
        isActive: false,
      };

      const repo = new InMemoryF2ARepository();
      const intent: BrokerOrderIntent = {
        id: 'intent-inactive',
        clientOrderId: 'ord-inactive-01',
        accountId: 'acc-inactive',
        ownerRef: 'user-active-test',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => dbAccount
      );

      await expect(exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }))
        .rejects.toThrow('La cuenta de broker no está activa para operaciones');
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('Conserva colateral comprometido por órdenes anteriores y rechaza si excede el saldo verificado', async () => {
      // Saldo verificado: $10,000 (1,000,000 cents)
      const dbAccount = {
        id: 'acc-commitments-1',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-COMMIT-1',
        totalCashUSD: 10000,
        cashSource: 'BROKER',
        userId: 'user-commit',
      };

      const repo = new InMemoryF2ARepository();

      // Orden anterior en estado CREATED que compromete $6,000 (600,000 cents)
      const priorIntent: BrokerOrderIntent = {
        id: 'intent-prior-1',
        clientOrderId: 'ord-prior-01',
        accountId: 'acc-commitments-1',
        ownerRef: 'user-commit',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'MSFT',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 600000,
        limitPriceCents: 600000,
        orderType: 'LIMIT',
        requiredCollateralCents: 600000, // $6,000 comprometidos
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(priorIntent);

      // Nueva orden que solicita $5,000 de colateral: 6,000 + 5,000 = 11,000 > 10,000 verificado
      const newIntentFail: BrokerOrderIntent = {
        id: 'intent-new-fail',
        clientOrderId: 'ord-new-fail-01',
        accountId: 'acc-commitments-1',
        ownerRef: 'user-commit',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'NVDA',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 500000,
        limitPriceCents: 500000,
        orderType: 'LIMIT',
        requiredCollateralCents: 500000, // $5,000 requeridos
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(newIntentFail);

      const mockAdapter = {
        preflightOrder: vi.fn(async (c) => ({ passed: true, requiredCollateralCents: c, estimatedCommissionUSD: 0 })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-new-1' })),
      };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => dbAccount
      );

      // Debe ser rechazada por saldo insuficiente considerando el colateral previo
      await expect(exec.submitOrder(newIntentFail.id, { apiKey: 'k', secretKey: 's' }))
        .rejects.toThrow('Saldo verificado insuficiente para cubrir el colateral requerido ($5000.00) más los compromisos activos ($6000.00). Total verificado: $10000.00.');

      // Si marcamos la orden fallida como REJECTED y probamos una orden por $3,000: 6,000 + 3,000 = 9,000 <= 10,000 -> Debe pasar
      await repo.updateStatus(newIntentFail.id, 'REJECTED');

      const newIntentOk: BrokerOrderIntent = {
        id: 'intent-new-ok',
        clientOrderId: 'ord-new-ok-01',
        accountId: 'acc-commitments-1',
        ownerRef: 'user-commit',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AMD',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 300000,
        limitPriceCents: 300000,
        orderType: 'LIMIT',
        requiredCollateralCents: 300000, // $3,000 requeridos
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(newIntentOk);

      const resOk = await exec.submitOrder(newIntentOk.id, { apiKey: 'k', secretKey: 's' });
      expect(resOk.submission.status).toBe('ACCEPTED');
    });

    it('Falla cerrado (CollateralNotVerifiedError) si falla la consulta de reservas/órdenes previas', async () => {
      const dbAccount = {
        id: 'acc-fail-listing',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-FAIL-1',
        totalCashUSD: 50000,
        cashSource: 'BROKER',
        userId: 'user-fail-listing',
      };

      const repo = new InMemoryF2ARepository();
      // Simulamos que listByAccount lanza error de base de datos
      vi.spyOn(repo, 'listByAccount').mockRejectedValueOnce(new Error('Connection timeout on orders table'));

      const intent: BrokerOrderIntent = {
        id: 'intent-fail-listing',
        clientOrderId: 'ord-fail-listing-01',
        accountId: 'acc-fail-listing',
        ownerRef: 'user-fail-listing',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => dbAccount
      );

      await expect(exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }))
        .rejects.toThrow('No se pudo verificar el colateral de órdenes previas de la cuenta');
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('No contabiliza doblemente el colateral si el saldo reservado persistido ya lo incluye (WARNING 02)', async () => {
      // Escenario de la revisión:
      // Saldo verificado: $80 USD (8,000 cents).
      // Reservas anteriores: $40 USD (4,000 cents).
      // Reserva de la intención actual: $30 USD (3,000 cents).
      // Saldo reservado ya persistido: $70 USD (7,000 cents, que ya incluye la intención actual).
      // Saldo libre real esperado tras reserva: $10 USD (1,000 cents).
      // Con el error anterior se sumaban 7,000 + 3,000 = 10,000 cents, provocando un falso rechazo porque 10,000 > 8,000.
      const repo = new InMemoryF2ARepository();

      // Orden previa activa ($40 USD de colateral)
      const priorIntent: BrokerOrderIntent = {
        id: 'prior-intent-1',
        clientOrderId: 'ord-prior-01',
        accountId: 'acc-no-double-count',
        ownerRef: 'user-shared',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 4000,
        limitPriceCents: 4000,
        orderType: 'LIMIT',
        requiredCollateralCents: 4000,
        requiredShares: 0,
        status: 'SUBMITTED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(priorIntent);

      // Intención actual ($30 USD de colateral)
      const currentIntent: BrokerOrderIntent = {
        id: 'current-intent-1',
        clientOrderId: 'ord-current-01',
        accountId: 'acc-no-double-count',
        ownerRef: 'user-shared',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 3000,
        limitPriceCents: 3000,
        orderType: 'LIMIT',
        requiredCollateralCents: 3000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(currentIntent);

      const dbAccount = {
        id: 'acc-no-double-count',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-NDC-1',
        totalCashUSD: 80, // $80 USD
        reservedCollateralUSD: 70, // $70 USD ya persistidos (incluyendo currentIntent)
        cashSource: 'BROKER',
        userId: 'user-shared',
        isActive: true,
      };

      const mockAdapter = {
        preflightOrder: vi.fn(async () => ({ passed: true })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-ndc-1' })),
      };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => dbAccount
      );

      // No debe rechazar por fondos insuficientes, pues 8000 >= 7000 (y no 10000)
      const res = await exec.submitOrder(currentIntent.id, { apiKey: 'k', secretKey: 's' });
      expect(res.submission.status).toBe('ACCEPTED');
      expect(mockAdapter.submitOrder).toHaveBeenCalledOnce();

      // Verificar que el saldo guardado en la cuenta refleja exactamente 7000 cents de colateral y 1000 cents libres
      const savedAcc = await repo.findAccountById('acc-no-double-count');
      expect(savedAcc?.reservedCollateralCents).toBe(7000);
      expect(savedAcc?.availableFreeCashCents).toBe(1000);
    });

    it('Aislamiento en memoria por almacén: una cuenta cargada en Supabase no se reutiliza en MongoDB (CRITICAL 01)', async () => {
      const repo = new InMemoryF2ARepository();

      // Guardamos en memoria una cuenta previamente cargada para Supabase con saldo BROKER
      await repo.save({
        id: 'acc-isolated-ds',
        userId: 'user-shared',
        broker: 'ALPACA',
        accountNumber: 'ACT-DS-1',
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'BROKER',
        datastore: 'POSTGRES_SUPABASE',
      });

      const intent: BrokerOrderIntent = {
        id: 'intent-ds-check',
        clientOrderId: 'ord-ds-check-01',
        accountId: 'acc-isolated-ds',
        ownerRef: 'user-shared',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockLookup = vi.fn(async (id: string, opts?: any) => {
        // En MongoDB no existe esa cuenta
        if (opts?.datastore === 'MONGODB') return null;
        return null;
      });

      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockLookup
      );

      // Al enviar con datastore MONGODB, NO debe reutilizar la cuenta de POSTGRES_SUPABASE
      await expect(
        exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }, { datastore: 'MONGODB' })
      ).rejects.toThrow('La cuenta de broker no pertenece al almacén de la sesión actual.');

      // Debe haber intentado consultar el almacén MONGODB en el lookup
      expect(mockLookup).toHaveBeenCalledWith('acc-isolated-ds', { datastore: 'MONGODB', ownerId: 'user-shared' });
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('Aislamiento en memoria por titular: una cuenta cargada para usuario A no se reutiliza para usuario B (CRITICAL 01)', async () => {
      const repo = new InMemoryF2ARepository();

      // Guardamos en memoria una cuenta para user-A
      await repo.save({
        id: 'acc-owner-check',
        userId: 'user-A',
        broker: 'ALPACA',
        accountNumber: 'ACT-OWN-1',
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'BROKER',
      });

      // Orden enviada por user-B
      const intent: BrokerOrderIntent = {
        id: 'intent-owner-check',
        clientOrderId: 'ord-owner-check-01',
        accountId: 'acc-owner-check',
        ownerRef: 'user-B',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockLookup = vi.fn(async (id: string, opts?: any) => {
        // En base de datos la cuenta pertenece a user-A, no a user-B
        return {
          id: 'acc-owner-check',
          broker: 'ALPACA_PAPER',
          accountNumber: 'ACT-OWN-1',
          totalCashUSD: 50000,
          cashSource: 'BROKER',
          userId: 'user-A',
          isActive: true,
        };
      });

      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockLookup
      );

      await expect(
        exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' })
      ).rejects.toThrow('La cuenta de broker no pertenece al titular de la orden.');

      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('Aislamiento por estado activo: una cuenta inactiva en memoria o persistida no puede transmitir (CRITICAL 01)', async () => {
      const repo = new InMemoryF2ARepository();

      await repo.save({
        id: 'acc-inactive-check',
        userId: 'user-active-test',
        broker: 'ALPACA',
        accountNumber: 'ACT-INACT-1',
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: false, // inactiva
        cashSource: 'BROKER',
      });

      const intent: BrokerOrderIntent = {
        id: 'intent-inactive-check',
        clientOrderId: 'ord-inactive-check-01',
        accountId: 'acc-inactive-check',
        ownerRef: 'user-active-test',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]])
      );

      await expect(
        exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' })
      ).rejects.toThrow('La cuenta de broker no está activa para operaciones.');

      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('Procedencia de almacén ausente/desconocida (CRITICAL 01 R4): si la cuenta en memoria no tiene datastore y la sesión tiene almacén, revalida y rechaza si lookup no lo confirma', async () => {
      const repo = new InMemoryF2ARepository();

      // Cuenta en memoria con saldo BROKER pero sin datastore (metadato ausente/desconocido)
      await repo.save({
        id: 'acc-unknown-ds',
        userId: 'user-shared-r4',
        broker: 'ALPACA',
        accountNumber: 'ACT-UNK-1',
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'BROKER',
        // datastore: undefined (ausente)
      });

      const intent: BrokerOrderIntent = {
        id: 'intent-unk-ds',
        clientOrderId: 'ord-unk-ds-01',
        accountId: 'acc-unknown-ds',
        ownerRef: 'user-shared-r4',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockLookup = vi.fn(async (id: string, opts?: any) => null);
      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockLookup
      );

      // Al enviar con datastore POSTGRES_SUPABASE, la cuenta con procedencia ausente NO se acepta a ciegas
      await expect(
        exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }, { datastore: 'POSTGRES_SUPABASE' })
      ).rejects.toThrow(/no pudo revalidarse contra el almacén de la sesión: su saldo no está verificado con el broker.*Sincronizar Saldo en Vivo/);

      expect(mockLookup).toHaveBeenCalledWith('acc-unknown-ds', { datastore: 'POSTGRES_SUPABASE', ownerId: 'user-shared-r4' });
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });

    it('Procedencia de almacén ausente/desconocida (CRITICAL 01 R4): si lookup en persistencia resuelve el almacén, hidrata procedencia y acepta transmisión', async () => {
      const repo = new InMemoryF2ARepository();

      // Cuenta en memoria sin datastore
      await repo.save({
        id: 'acc-hydrate-ds',
        userId: 'user-hydrate-r4',
        broker: 'ALPACA',
        accountNumber: 'ACT-HYD-1',
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'BROKER',
      });

      const intent: BrokerOrderIntent = {
        id: 'intent-hydrate-ds',
        clientOrderId: 'ord-hyd-ds-01',
        accountId: 'acc-hydrate-ds',
        ownerRef: 'user-hydrate-r4',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockLookup = vi.fn(async (id: string, opts?: any) => ({
        id: 'acc-hydrate-ds',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-HYD-1',
        totalCashUSD: 50000,
        cashSource: 'BROKER',
        userId: 'user-hydrate-r4',
        isActive: true,
        datastore: 'POSTGRES_SUPABASE',
      }));
      const mockAdapter = {
        preflightOrder: vi.fn(async () => ({ passed: true, requiredCollateralCents: 10000, estimatedCommissionUSD: 0 })),
        submitOrder: vi.fn(async () => ({ status: 'ACCEPTED' as const, brokerOrderId: 'bk-hyd-1' })),
      };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockLookup
      );

      const res = await exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' }, { datastore: 'POSTGRES_SUPABASE' });
      expect(res.submission.status).toBe('ACCEPTED');
      expect(mockLookup).toHaveBeenCalledWith('acc-hydrate-ds', { datastore: 'POSTGRES_SUPABASE', ownerId: 'user-hydrate-r4' });

      // Verificamos que la cuenta en memoria ahora tiene el datastore registrado
      const updatedAccount = await repo.findAccountById('acc-hydrate-ds');
      expect((updatedAccount as any).datastore).toBe('POSTGRES_SUPABASE');
    });

    it('Titularidad ausente/no comprobable (CRITICAL 01 R4): si la cuenta en memoria no tiene metadatos de titular para el usuario autenticado, revalida y rechaza si lookup no coincide', async () => {
      const repo = new InMemoryF2ARepository();

      // Cuenta en memoria sin ownerEmail ni userId coincidente
      await repo.save({
        id: 'acc-unprovable-owner',
        userId: 'some-internal-id',
        broker: 'ALPACA',
        accountNumber: 'ACT-UNP-1',
        environment: 'PAPER',
        totalCashCents: 5000000,
        reservedCollateralCents: 0,
        availableFreeCashCents: 5000000,
        isActive: true,
        cashSource: 'BROKER',
      });

      const intent: BrokerOrderIntent = {
        id: 'intent-unp-owner',
        clientOrderId: 'ord-unp-01',
        accountId: 'acc-unprovable-owner',
        ownerRef: 'trader@empresa.com',
        broker: 'ALPACA',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 10000,
        limitPriceCents: 10000,
        orderType: 'LIMIT',
        requiredCollateralCents: 10000,
        requiredShares: 0,
        status: 'CREATED',
        filledQuantity: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await repo.create(intent);

      const mockLookup = vi.fn(async (id: string, opts?: any) => ({
        id: 'acc-unprovable-owner',
        broker: 'ALPACA_PAPER',
        accountNumber: 'ACT-UNP-1',
        totalCashUSD: 50000,
        cashSource: 'BROKER',
        userId: 'other-user',
        ownerEmail: 'other@empresa.com',
        isActive: true,
      }));
      const mockAdapter = { preflightOrder: vi.fn(), submitOrder: vi.fn() };
      const exec = new OrderExecutionService(
        repo,
        repo,
        repo,
        new Map([['ALPACA', mockAdapter as any]]),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockLookup
      );

      await expect(
        exec.submitOrder(intent.id, { apiKey: 'k', secretKey: 's' })
      ).rejects.toThrow('La cuenta de broker no pertenece al titular de la orden.');

      expect(mockLookup).toHaveBeenCalledWith('acc-unprovable-owner', { datastore: undefined, ownerId: 'trader@empresa.com' });
      expect(mockAdapter.submitOrder).not.toHaveBeenCalled();
    });
  });
});
