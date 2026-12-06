import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderExecutionService } from '../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { AlpacaPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/alpaca/alpacaPaperAdapter.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';
import type { BrokerAdapterPort } from '@sixseven/contracts';
import { pipelineTestOptionsPolicy } from './support/optionsPolicyDouble.js';

describe('F2A Alpaca PAPER Journal & Order Execution Service', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let executionService: OrderExecutionService;
  let mockFetch: any;

  const testAccount: BrokerAccountRecord = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
    broker: 'ALPACA',
    accountNumber: 'PA99887766',
    environment: 'PAPER',
    totalCashCents: 2500000, // $25,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 2500000,
    isActive: true,
    cashSource: 'BROKER', // doble: saldo ya verificado con el broker; sin esto no se aprueba colateral para transmitir
  };

  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(testAccount);

    mockFetch = vi.fn();
    const alpacaAdapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch });
    const adapters = new Map<any, BrokerAdapterPort>([['ALPACA', alpacaAdapter]]);

    const intentService = new OrderIntentService(repo, repo, repo);
    executionService = new OrderExecutionService(repo, repo, repo, adapters);
    const cashService = new CashService(repo, repo);

    const orderIntentController = new OrderIntentController(intentService, executionService, undefined, undefined, pipelineTestOptionsPolicy());
    const cashController = new CashController(cashService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  it('completes end-to-end CSP flow: create intent -> submit -> reconcile fill -> credit premium', async () => {
    // 1. Create Order Intent for Cash-Secured Put
    const createRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'csp-e2e-order-001',
        accountId: testAccount.id,
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'AAPL',
        optionSymbol: 'AAPL301220P00220000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 22000, // $220.00
        limitPriceCents: 350, // $3.50
        orderType: 'LIMIT',
      });

    expect(createRes.status).toBe(201);
    const intentId = createRes.body.data.id;
    expect(createRes.body.data.status).toBe('CREATED');
    expect(createRes.body.data.requiredCollateralCents).toBe(2200000); // $22,000.00

    // Cash check: Collateral is reserved ($22,000), total cash is still $25,000, free cash is $3,000
    const cashBefore = await repo.getAccountCash(testAccount.id);
    expect(cashBefore?.totalCashCents).toBe(2500000);
    expect(cashBefore?.reservedCollateralCents).toBe(2200000);
    expect(cashBefore?.availableFreeCashCents).toBe(300000);

    // 2. Submit Order: Mock Alpaca account (preflight) + order submission (201)
    mockFetch
      // Preflight account check
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'alpaca-acc-123',
          account_number: 'PA37W890',
          status: 'ACTIVE',
          currency: 'USD',
          cash: '25000.00',
          buying_power: '50000.00',
          options_trading_level: 2,
          trading_blocked: false,
          account_blocked: false,
          transfers_blocked: false,
        }),
      })
      // Order submit
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          id: 'alpaca-broker-order-777',
          client_order_id: 'csp-e2e-order-001',
          status: 'accepted',
        }),
      });

    const submitRes = await request(app)
      .post(`/api/v2/orders/intents/${intentId}/submit`)
      .send({
        credentials: {
          apiKey: 'PKTESTKEY',
          secretKey: 'SKTESTSECRET',
          paper: true,
        },
      });

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.intent.status).toBe('ACCEPTED');
    expect(submitRes.body.data.intent.brokerOrderId).toBe('alpaca-broker-order-777');
    expect(submitRes.body.data.preflight.passed).toBe(true);

    // 3. Reconcile Order: Mock Alpaca reporting order filled @ $3.50
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-broker-order-777',
        client_order_id: 'csp-e2e-order-001',
        status: 'filled',
        filled_qty: '1',
        filled_avg_price: '3.50',
      }),
    });

    const reconcileRes = await request(app)
      .post(`/api/v2/orders/intents/${intentId}/reconcile`)
      .send({
        credentials: {
          apiKey: 'PKTESTKEY',
          secretKey: 'SKTESTSECRET',
          paper: true,
        },
      });

    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.body.data.intent.status).toBe('FILLED');
    expect(reconcileRes.body.data.intent.filledAvgPriceCents).toBe(350);

    // Verify Cash impact: Premium credited (1 contract * 100 shares * $3.50 = $350.00 = 35000 cents)
    const cashAfter = await repo.getAccountCash(testAccount.id);
    expect(cashAfter?.totalCashCents).toBe(2535000); // $25,000 + $350 = $25,350
    expect(cashAfter?.reservedCollateralCents).toBe(2200000); // Collateral still reserved for active short put
    expect(cashAfter?.availableFreeCashCents).toBe(335000); // $3,350 free

    const ledger = await repo.listLedgerEntries(testAccount.id);
    const premiumEntry = ledger.find((e) => e.movementType === 'CREDIT_PREMIUM');
    expect(premiumEntry).toBeDefined();
    expect(premiumEntry?.amountCents).toBe(35000);
    expect(premiumEntry?.referenceType).toBe('BROKER_FILL');

    // 4. Test Idempotency: Reconcile again must NOT double credit premium
    const duplicateReconcileRes = await request(app)
      .post(`/api/v2/orders/intents/${intentId}/reconcile`)
      .send({ credentials: { apiKey: 'PKTESTKEY', secretKey: 'SKTESTSECRET', paper: true } });

    expect(duplicateReconcileRes.status).toBe(200);
    expect(duplicateReconcileRes.body.data.intent.status).toBe('FILLED');

    const cashAfterDuplicate = await repo.getAccountCash(testAccount.id);
    expect(cashAfterDuplicate?.totalCashCents).toBe(2535000); // EXACTLY the same! No double premium!
    const ledgerAfterDuplicate = await repo.listLedgerEntries(testAccount.id);
    const premiumEntries = ledgerAfterDuplicate.filter((e) => e.movementType === 'CREDIT_PREMIUM');
    expect(premiumEntries.length).toBe(1); // Still exactly one entry!
  });

  it('handles network failure during submit with UNKNOWN status and account circuit breaker', async () => {
    // 1. Create Intent
    const createRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'csp-timeout-order-001',
        accountId: testAccount.id,
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'AAPL',
        optionSymbol: 'AAPL301220P00220000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 22000,
        limitPriceCents: 350,
        orderType: 'LIMIT',
      });

    const intentId = createRes.body.data.id;

    // 2. Mock preflight passing, but submit network call times out
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'alpaca-acc-123',
          account_number: 'PA37W890',
          status: 'ACTIVE',
          currency: 'USD',
          cash: '25000.00',
          buying_power: '50000.00',
          options_trading_level: 2,
          trading_blocked: false,
          account_blocked: false,
          transfers_blocked: false,
        }),
      })
      .mockRejectedValueOnce(new Error('Network timeout during POST /orders'));

    const submitRes = await request(app)
      .post(`/api/v2/orders/intents/${intentId}/submit`)
      .send({ credentials: { apiKey: 'PKTESTKEY', secretKey: 'SKTESTSECRET', paper: true } });

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.intent.status).toBe('UNKNOWN');
    expect(submitRes.body.data.intent.lastErrorMessage).toContain('Network timeout');

    // 3. Circuit breaker: Attempting to submit another order for this account is blocked
    const createSecondRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'csp-second-order-002',
        accountId: testAccount.id,
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'F',
        optionSymbol: 'F301220P00020000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 2000, // $20.00 -> $2,000 required collateral <= $3,000 remaining free cash
        limitPriceCents: 50,
        orderType: 'LIMIT',
      });

    expect(createSecondRes.status).toBe(201);
    const secondIntentId = createSecondRes.body.data.id;
    const submitSecondRes = await request(app)
      .post(`/api/v2/orders/intents/${secondIntentId}/submit`)
      .send({ credentials: { apiKey: 'PKTESTKEY', secretKey: 'SKTESTSECRET', paper: true } });

    // Blocked with 423 Locked / AccountLockedUnknownOrder
    expect(submitSecondRes.status).toBe(423);
    expect(submitSecondRes.body.error.code).toBe('ACCOUNT_LOCKED_UNKNOWN_ORDER');
  });

  it('releases reserved collateral when order is rejected by broker during preflight or submission', async () => {
    // 1. Create Intent
    const createRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'csp-reject-order-001',
        accountId: testAccount.id,
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'AAPL',
        optionSymbol: 'AAPL301220P00220000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 22000,
        limitPriceCents: 350,
        orderType: 'LIMIT',
      });

    const intentId = createRes.body.data.id;
    expect(createRes.body.data.status).toBe('CREATED');

    // Verify collateral was reserved initially
    const cashBefore = await repo.getAccountCash(testAccount.id);
    expect(cashBefore?.reservedCollateralCents).toBe(2200000);

    // 2. Preflight reports account has only level 1 options
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-acc-123',
        account_number: 'PA37W890',
        status: 'ACTIVE',
        currency: 'USD',
        cash: '25000.00',
        buying_power: '50000.00',
        options_trading_level: 1, // Insufficient!
        trading_blocked: false,
        account_blocked: false,
        transfers_blocked: false,
      }),
    });

    const submitRes = await request(app)
      .post(`/api/v2/orders/intents/${intentId}/submit`)
      .send({ credentials: { apiKey: 'PKTESTKEY', secretKey: 'SKTESTSECRET', paper: true } });

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.intent.status).toBe('REJECTED');
    expect(submitRes.body.data.preflight.passed).toBe(false);

    // Verify collateral was released back to free cash!
    const cashAfter = await repo.getAccountCash(testAccount.id);
    expect(cashAfter?.reservedCollateralCents).toBe(0);
    expect(cashAfter?.availableFreeCashCents).toBe(2500000);

    const ledger = await repo.listLedgerEntries(testAccount.id);
    const releaseEntry = ledger.find((e) => e.movementType === 'RELEASE_COLLATERAL');
    expect(releaseEntry).toBeDefined();
    expect(releaseEntry?.amountCents).toBe(2200000);
  });
});
