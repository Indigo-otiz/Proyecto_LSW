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

describe('API v2 - Order Intents & Cash API', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  const testAccount: BrokerAccountRecord = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
    broker: 'ALPACA',
    accountNumber: 'PA99887766',
    environment: 'PAPER',
    totalCashCents: 1000000, // $10,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 1000000,
    isActive: true,
  };

  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(testAccount);

    const service = new OrderIntentService(repo, repo, repo);
    const cashService = new CashService(repo, repo);
    const orderIntentController = new OrderIntentController(service);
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

  it('GET /api/v2/health returns healthy status for v2', async () => {
    const res = await request(app).get('/api/v2/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('HEALTHY');
    expect(res.body.apiVersion).toBe('v2');
  });

  it('POST /api/v2/orders/intents creates a valid CSP order intent and reserves collateral', async () => {
    const payload = {
      clientOrderId: 'csp-test-client-order-001',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'AAPL',
      optionSymbol: 'AAPL301220P00095000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 9500, // $95.00
      limitPriceCents: 250, // $2.50
      orderType: 'LIMIT',
    };

    const res = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.clientOrderId).toBe(payload.clientOrderId);
    expect(res.body.data.status).toBe('CREATED');
    expect(res.body.data.requiredCollateralCents).toBe(950000); // $9,500

    // Cash check
    const cashRes = await request(app).get(`/api/v2/accounts/${testAccount.id}/cash`);
    expect(cashRes.status).toBe(200);
    expect(cashRes.body.data.totalCashCents).toBe(1000000);
    expect(cashRes.body.data.reservedCollateralCents).toBe(950000);
    expect(cashRes.body.data.availableFreeCashCents).toBe(50000); // $500 free
  });

  it('POST /api/v2/orders/intents returns 200 OK for identical idempotent retry', async () => {
    const payload = {
      clientOrderId: 'csp-test-idempotent-002',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'MSFT',
      optionSymbol: 'MSFT301220P00040000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 4000,
      limitPriceCents: 150,
      orderType: 'LIMIT',
    };

    const first = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(first.status).toBe(201);

    const second = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
  });

  it('POST /api/v2/orders/intents returns 409 Conflict if clientOrderId is reused with different parameters', async () => {
    const payload = {
      clientOrderId: 'csp-test-conflict-003',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'AAPL',
      optionSymbol: 'AAPL301220P00095000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 9500,
      limitPriceCents: 250,
      orderType: 'LIMIT',
    };

    await request(app).post('/api/v2/orders/intents').send(payload);

    // Reuse clientOrderId with 2 contracts instead of 1 (an invalid strike would now be rejected first by [BRK-05])
    const conflicting = { ...payload, contractsCount: 2 };
    const res = await request(app).post('/api/v2/orders/intents').send(conflicting);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CLIENT_ORDER_ID_REUSED');
  });

  it('POST /api/v2/orders/intents returns 422 Unprocessable Entity when funds are insufficient for CSP', async () => {
    const payload = {
      clientOrderId: 'csp-insufficient-funds-004',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'TSLA',
      optionSymbol: 'TSLA301220P00250000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 25000, // $250.00 * 100 = $25,000 required (account only has $10,000)
      limitPriceCents: 500,
      orderType: 'LIMIT',
    };

    const res = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(res.body.error.deficitCents).toBe(1500000); // Deficit $15,000
  });

  it('POST /api/v2/orders/intents returns 404 Not Found for non-existent accountId', async () => {
    const payload = {
      clientOrderId: 'csp-account-not-found-005',
      accountId: '99999999-9999-4999-a999-999999999999',
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'AAPL',
      optionSymbol: 'AAPL301220P00095000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 9500,
      limitPriceCents: 250,
      orderType: 'LIMIT',
    };

    const res = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_FOUND');
  });

  it('GET /api/v2/orders/intents/:clientOrderId retrieves order intent', async () => {
    const payload = {
      clientOrderId: 'csp-retrieve-test-006',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'CASH_SECURED_PUT',
      symbol: 'AAPL',
      optionSymbol: 'AAPL301220P00050000',
      orderAction: 'SELL_TO_OPEN',
      contractsCount: 1,
      strikeCents: 5000,
      limitPriceCents: 100,
      orderType: 'LIMIT',
    };

    await request(app).post('/api/v2/orders/intents').send(payload);

    const res = await request(app).get(`/api/v2/orders/intents/${payload.clientOrderId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.clientOrderId).toBe(payload.clientOrderId);
    expect(res.body.data.symbol).toBe('AAPL');

    const notFound = await request(app).get('/api/v2/orders/intents/non-existent-order');
    expect(notFound.status).toBe(404);
  });

  it('POST /api/v2/orders/intents creates valid SPOT_STOCK BUY and reserves exact cash collateral', async () => {
    const payload = {
      clientOrderId: 'spot-buy-test-001',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'SPOT_STOCK',
      symbol: 'AAPL',
      orderAction: 'BUY',
      contractsCount: 10,
      strikeCents: 15000,
      limitPriceCents: 15000,
      orderType: 'LIMIT',
    };

    const res = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.strategyType).toBe('SPOT_STOCK');
    expect(res.body.data.requiredCollateralCents).toBe(150000); // 10 * $150 = $1500.00
    expect(res.body.data.requiredShares).toBe(0);

    const cashRes = await request(app).get(`/api/v2/accounts/${testAccount.id}/cash`);
    expect(cashRes.body.data.reservedCollateralCents).toBe(150000);
    expect(cashRes.body.data.availableFreeCashCents).toBe(850000);
  });

  it('POST /api/v2/orders/intents rejects SPOT_STOCK BUY when reserveCash() fails', async () => {
    // Simulamos fallo atómico de reserveCash devolviendo false
    repo.reserveCash = async () => false;

    const payload = {
      clientOrderId: 'spot-buy-reserve-fail-002',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'SPOT_STOCK',
      symbol: 'AAPL',
      orderAction: 'BUY',
      contractsCount: 5,
      strikeCents: 10000,
      limitPriceCents: 10000,
      orderType: 'LIMIT',
    };

    const res = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(res.body.error.message).toContain('No fue posible reservar el efectivo necesario');

    // Comprobamos que la intención no se creó
    const getRes = await request(app).get(`/api/v2/orders/intents/${payload.clientOrderId}`);
    expect(getRes.status).toBe(404);
  });

  it('POST /api/v2/orders/intents creates valid SPOT_STOCK SELL with 0 collateral and requiredShares equal to contracts', async () => {
    const payload = {
      clientOrderId: 'spot-sell-test-003',
      accountId: testAccount.id,
      broker: 'ALPACA',
      strategyType: 'SPOT_STOCK',
      symbol: 'AAPL',
      orderAction: 'SELL',
      contractsCount: 25,
      strikeCents: 15000,
      limitPriceCents: 15000,
      orderType: 'LIMIT',
    };

    const res = await request(app).post('/api/v2/orders/intents').send(payload);
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.strategyType).toBe('SPOT_STOCK');
    expect(res.body.data.requiredCollateralCents).toBe(0);
    expect(res.body.data.requiredShares).toBe(25); // Exactamente 25 acciones, NO 2500
  });
});
