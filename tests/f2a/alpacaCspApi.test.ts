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
import { AlpacaBrokerController } from '../../projects/rest-api/options_api/src/controllers/f2a/alpacaBrokerController.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { AlpacaPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/alpaca/alpacaPaperAdapter.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';
import type { BrokerAdapterPort } from '@sixseven/contracts';

describe('R09: API Órdenes CSP y Adaptador Alpaca PAPER (Autor: Gonzalez Zapete Sophia)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let executionService: OrderExecutionService;
  let intentService: OrderIntentService;
  let alpacaController: AlpacaBrokerController;
  let mockFetch: any;

  const testAccount: BrokerAccountRecord = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'user-sophi1491-gonzalez',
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

    intentService = new OrderIntentService(repo, repo, repo);
    executionService = new OrderExecutionService(repo, repo, repo, adapters);
    const cashService = new CashService(repo, repo);

    alpacaController = new AlpacaBrokerController(executionService, intentService);
    const orderIntentController = new OrderIntentController(intentService, executionService);
    const cashController = new CashController(cashService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      alpacaController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  describe('API Órdenes Cash-Secured Put (/api/v2/orders/csp)', () => {
    it('crea intención de orden CSP, reserva colateral en ledger y retorna status 201', async () => {
      const res = await request(app)
        .post('/api/v2/orders/csp')
        .send({
          clientOrderId: 'csp-alpaca-test-001',
          accountId: testAccount.id,
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AAPL',
          optionSymbol: 'AAPL261120P00210000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 21000, // $210.00 -> colateral: $21,000.00 (2,100,000 cents)
          limitPriceCents: 350, // $3.50
          orderType: 'LIMIT',
        });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      const intent = res.body.data;
      expect(intent.id).toBeDefined();
      expect(intent.status).toBe('CREATED');
      expect(intent.strategyType).toBe('CASH_SECURED_PUT');
      expect(intent.requiredCollateralCents).toBe(2100000);

      // Verificar que el colateral fue reservado en la cuenta
      const cashAfter = await repo.getAccountCash(testAccount.id);
      expect(cashAfter?.reservedCollateralCents).toBe(2100000);
      expect(cashAfter?.availableFreeCashCents).toBe(400000); // 25,000 - 21,000 = $4,000.00
    });

    it('rechaza orden CSP con HTTP 422 si el colateral excede los fondos disponibles', async () => {
      const res = await request(app)
        .post('/api/v2/orders/csp')
        .send({
          clientOrderId: 'csp-alpaca-insufficient-001',
          accountId: testAccount.id,
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'TSLA',
          optionSymbol: 'TSLA261120P00300000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 30000, // $300.00 -> colateral: $30,000.00 > $25,000 disponibles
          limitPriceCents: 500,
          orderType: 'LIMIT',
        });

      expect(res.status).toBe(422);
      expect(res.body.status).toBe('error');
      expect(res.body.error.code).toBe('INSUFFICIENT_COLLATERAL');
    });

    it('recupera orden CSP por ID correctamente', async () => {
      const createRes = await request(app)
        .post('/api/v2/orders/csp')
        .send({
          clientOrderId: 'csp-alpaca-lookup-001',
          accountId: testAccount.id,
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AAPL',
          optionSymbol: 'AAPL261120P00210000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 21000,
          limitPriceCents: 350,
          orderType: 'LIMIT',
        });

      const intentId = createRes.body.data.id;
      const getRes = await request(app).get(`/api/v2/orders/csp/${intentId}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.data.id).toBe(intentId);
      expect(getRes.body.data.symbol).toBe('AAPL');
    });
  });

  describe('API Broker Alpaca PAPER (/api/v2/brokers/alpaca)', () => {
    it('consulta estado de cuenta paper en Alpaca', async () => {
      const res = await request(app).get('/api/v2/brokers/alpaca/account');
      expect(res.status).toBe(200);
      expect(res.body.data.broker).toBe('ALPACA');
      expect(res.body.data.environment).toBe('PAPER');
      expect(res.body.data.optionsTradingLevel).toBe(2);
    });

    it('envía orden a Alpaca PAPER, ejecuta preflight y reconcilia fill con crédito de prima', async () => {
      // 1. Crear orden CSP
      const createRes = await request(app)
        .post('/api/v2/orders/csp')
        .send({
          clientOrderId: 'csp-alpaca-exec-001',
          accountId: testAccount.id,
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AAPL',
          optionSymbol: 'AAPL261120P00210000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 21000,
          limitPriceCents: 350,
          orderType: 'LIMIT',
        });
      const intentId = createRes.body.data.id;

      // Mock Alpaca API: Preflight GET /v2/account y Submit POST /v2/orders
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            id: 'synthetic-alpaca-account',
            account_number: 'PA-SYNTHETIC',
            status: 'ACTIVE',
            options_trading_level: '2',
            cash: '25000.00',
            buying_power: '50000.00',
            currency: 'USD',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            id: 'alpaca-order-uuid-999',
            client_order_id: 'csp-alpaca-exec-001',
            status: 'accepted',
            filled_qty: '0',
            filled_avg_price: null,
            created_at: new Date().toISOString(),
          }),
        });

      // 2. Enviar a Alpaca
      const submitRes = await request(app)
        .post('/api/v2/brokers/alpaca/orders')
        .send({
          intentId,
          apiKey: 'PKTESTKEY123',
          secretKey: 'SKTESTSECRET456',
        });

      expect(submitRes.status).toBe(200);
      expect(submitRes.body.data.submission.status).toBe('ACCEPTED');
      expect(submitRes.body.data.submission.brokerOrderId).toBe('alpaca-order-uuid-999');

      // 3. Mock Alpaca API: Reconcile GET /v2/orders/alpaca-order-uuid-999
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'alpaca-order-uuid-999',
          client_order_id: 'csp-alpaca-exec-001',
          status: 'filled',
          filled_qty: '1',
          filled_avg_price: '3.50', // $3.50 -> $350.00 gross premium (35,000 cents)
          filled_at: new Date().toISOString(),
        }),
      });

      // 4. Reconciliar
      const reconcileRes = await request(app)
        .post(`/api/v2/brokers/alpaca/orders/${intentId}/reconcile`)
        .send({
          apiKey: 'PKTESTKEY123',
          secretKey: 'SKTESTSECRET456',
        });

      expect(reconcileRes.status).toBe(200);
      expect(reconcileRes.body.data.intent.status).toBe('FILLED');
      expect(reconcileRes.body.data.intent.filledAvgPriceCents).toBe(350);

      // 5. Verificar que el balance de efectivo se incrementó por la prima acreditada
      const cashFinal = await repo.getAccountCash(testAccount.id);
      expect(cashFinal?.totalCashCents).toBe(2535000); // $25,000 + $350 = $25,350.00
    });

    it('activa circuit breaker bloqueando nuevas órdenes si existe una orden en UNKNOWN', async () => {
      // Registrar orden manual en estado UNKNOWN para la cuenta
      const unknownIntent = await repo.create({
        id: '99999999-9c0b-4ef8-bb6d-6bb9bd380a99',
        clientOrderId: 'csp-alpaca-unknown-001',
        accountId: testAccount.id,
        ownerRef: testAccount.userId,
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'SPY',
        optionSymbol: 'SPY261120P00500000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 50000,
        limitPriceCents: 400,
        orderType: 'LIMIT',
        requiredCollateralCents: 5000000,
        requiredShares: 0,
        status: 'UNKNOWN',
        brokerOrderId: null,
        filledQuantity: 0,
        filledAvgPriceCents: null,
        lastErrorMessage: 'Gateway timeout',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      // Crear nueva orden
      const newIntentRes = await request(app)
        .post('/api/v2/orders/csp')
        .send({
          clientOrderId: 'csp-alpaca-after-unknown-001',
          accountId: testAccount.id,
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AAPL',
          optionSymbol: 'AAPL261120P00210000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 21000,
          limitPriceCents: 350,
          orderType: 'LIMIT',
        });
      const newIntentId = newIntentRes.body.data.id;

      // Intentar enviar a Alpaca: debe fallar con 423
      const submitRes = await request(app)
        .post('/api/v2/brokers/alpaca/orders')
        .send({
          intentId: newIntentId,
          apiKey: 'PKTESTKEY123',
          secretKey: 'SKTESTSECRET456',
        });

      expect(submitRes.status).toBe(423);
      expect(submitRes.body.error.code).toBe('ACCOUNT_LOCKED_UNKNOWN_ORDER');
    });
  });
});
