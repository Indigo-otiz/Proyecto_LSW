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
import { TradingReconciliationController } from '../../projects/rest-api/options_api/src/controllers/f2a/tradingReconciliationController.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { IbkrGatewayBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrGatewayAdapter.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';
import type { BrokerAdapterPort } from '@sixseven/contracts';

describe('R11: API IBKR Gateway y Conciliación Global de Trading (Autor: Ortiz Vega Índigo Andre)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let executionService: OrderExecutionService;
  let intentService: OrderIntentService;
  let tradingController: TradingReconciliationController;
  let mockFetch: any;

  const testAccount: BrokerAccountRecord = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'user-indigo-ortiz',
    broker: 'IBKR',
    accountNumber: 'DU1234567',
    environment: 'PAPER',
    totalCashCents: 3000000, // $30,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 3000000,
    isActive: true,
    cashSource: 'BROKER', // doble: saldo ya verificado con el broker; sin esto no se aprueba colateral para transmitir
  };

  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(testAccount);

    mockFetch = vi.fn();
    const ibkrAdapter = new IbkrGatewayBrokerAdapter({ fetchFn: mockFetch, defaultBaseUrl: 'https://localhost:5000' });
    const adapters = new Map<any, BrokerAdapterPort>([['IBKR', ibkrAdapter]]);

    intentService = new OrderIntentService(repo, repo, repo);
    executionService = new OrderExecutionService(repo, repo, repo, adapters);
    const cashService = new CashService(repo, repo);

    tradingController = new TradingReconciliationController(executionService, intentService);
    const orderIntentController = new OrderIntentController(intentService, executionService);
    const cashController = new CashController(cashService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      tradingController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  describe('API Broker IBKR Gateway (/api/v2/brokers/ibkr)', () => {
    it('verifica conectividad y estado del socket Gateway', async () => {
      const res = await request(app).get('/api/v2/brokers/ibkr/status');
      expect(res.status).toBe(200);
      expect(res.body.data.broker).toBe('IBKR');
      expect(res.body.data.status).toBe('NOT_VERIFIED');
    });

    it('envía orden a IBKR PAPER Gateway y reconcilia fill con prima', async () => {
      // 1. Crear orden
      const intentResult = await intentService.createIntent(
        {
          clientOrderId: 'ibkr-order-test-001',
          accountId: testAccount.id,
          broker: 'IBKR',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AMD',
          optionSymbol: 'AMD261120P00150000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 15000, // $150.00 -> $15,000.00 colateral
          limitPriceCents: 420, // $4.20 -> $420.00 prima
          orderType: 'LIMIT',
        },
        testAccount.userId
      );
      const intentId = intentResult.intent.id;

      // Mock IBKR API: Preflight y Submit
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            accountId: 'DU1234567',
            accountNumber: 'DU1234567',
            status: 'ACTIVE',
            totalCash: '30000.00',
            buyingPower: '60000.00',
            optionsLevel: 2,
            currency: 'USD',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'ibkr-gateway-ord-777',
            order_status: 'Submitted',
          }),
        });

      // 2. Enviar a IBKR
      const submitRes = await request(app)
        .post('/api/v2/brokers/ibkr/orders')
        .send({
          intentId,
          apiKey: 'test-ibkr-key',
          secretKey: 'test-ibkr-secret',
        });

      expect(submitRes.status).toBe(200);
      expect(submitRes.body.data.submission.status).toBe('ACCEPTED');
      expect(submitRes.body.data.submission.brokerOrderId).toBe('ibkr-gateway-ord-777');

      // 3. Mock IBKR API: Status reconciliación
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          order_id: 'ibkr-gateway-ord-777',
          status: 'filled',
          filled_quantity: 1,
          avg_fill_price: '4.20',
        }),
      });

      // 4. Reconciliar orden puntual
      const recRes = await request(app)
        .post(`/api/v2/brokers/ibkr/orders/${intentId}/reconcile`)
        .send({
          apiKey: 'test-ibkr-key',
          secretKey: 'test-ibkr-secret',
        });

      expect(recRes.status).toBe(200);
      expect(recRes.body.data.intent.status).toBe('FILLED');
      expect(recRes.body.data.intent.filledAvgPriceCents).toBe(420);

      // 5. Verificar incremento de saldo por prima
      const cash = await repo.getAccountCash(testAccount.id);
      expect(cash?.totalCashCents).toBe(3042000); // 30,000 + 420
    }, 15000);

    it('clasifica fallo de Gateway como UNKNOWN y activa circuit-breaker', async () => {
      const intentResult = await intentService.createIntent(
        {
          clientOrderId: 'ibkr-order-err-001',
          accountId: testAccount.id,
          broker: 'IBKR',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AMD',
          optionSymbol: 'AMD261120P00150000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 15000,
          limitPriceCents: 420,
          orderType: 'LIMIT',
        },
        testAccount.userId
      );
      const intentId = intentResult.intent.id;

      // Mock IBKR API: Preflight ok, pero Submit falla por error de Gateway 502
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            accountId: 'DU1234567',
            accountNumber: 'DU1234567',
            status: 'ACTIVE',
            totalCash: '30000.00',
            buyingPower: '60000.00',
            optionsLevel: 2,
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 502,
          text: async () => 'Gateway timeout connecting to TWS',
        });

      const submitRes = await request(app)
        .post('/api/v2/brokers/ibkr/orders')
        .send({
          intentId,
          apiKey: 'test-ibkr-key',
          secretKey: 'test-ibkr-secret',
        });

      expect(submitRes.status).toBe(502);
      expect(submitRes.body.error.code).toBe('IBKR_SUBMISSION_UNKNOWN');

      // Intentar enviar una segunda orden debe ser bloqueado con 423
      const secondIntentResult = await intentService.createIntent(
        {
          clientOrderId: 'ibkr-order-second-001',
          accountId: testAccount.id,
          broker: 'IBKR',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AMD',
          optionSymbol: 'AMD261120P00150000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 15000,
          limitPriceCents: 420,
          orderType: 'LIMIT',
        },
        testAccount.userId
      );

      const secondSubmitRes = await request(app)
        .post('/api/v2/brokers/ibkr/orders')
        .send({
          intentId: secondIntentResult.intent.id,
          apiKey: 'test-ibkr-key',
          secretKey: 'test-ibkr-secret',
        });

      expect(secondSubmitRes.status).toBe(423);
      expect(secondSubmitRes.body.error.code).toBe('ACCOUNT_LOCKED_UNKNOWN_ORDER');
    });
  });

  describe('API Conciliación Global de Trading (/api/v2/trading)', () => {
    it('obtiene el resumen global de trading y métricas acumuladas', async () => {
      const res = await request(app).get(`/api/v2/trading/summary/${testAccount.id}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      const d = res.body.data;
      expect(d.accountId).toBe(testAccount.id);
      expect(typeof d.totalOrdersCount).toBe('number');
      expect(typeof d.activeOrdersCount).toBe('number');
      expect(typeof d.filledOrdersCount).toBe('number');
      expect(typeof d.isCircuitBreakerTripped).toBe('boolean');
    });

    it('ejecuta reconciliación global en lote de todas las órdenes pendientes', async () => {
      // Crear orden y pasarla a ACCEPTED
      const intentResult = await intentService.createIntent(
        {
          clientOrderId: 'ibkr-batch-rec-001',
          accountId: testAccount.id,
          broker: 'IBKR',
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AMD',
          optionSymbol: 'AMD261120P00150000',
          orderAction: 'SELL_TO_OPEN',
          contractsCount: 1,
          strikeCents: 15000,
          limitPriceCents: 420,
          orderType: 'LIMIT',
        },
        testAccount.userId
      );
      await repo.updateStatus(intentResult.intent.id, 'ACCEPTED', {
        brokerOrderId: 'ibkr-batch-ord-111',
      });

      // Mock IBKR status query
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          order_id: 'ibkr-batch-ord-111',
          status: 'filled',
          filled_quantity: 1,
          avg_fill_price: '4.20',
        }),
      });

      const batchRes = await request(app)
        .post(`/api/v2/trading/reconcile/${testAccount.id}`)
        .send({
          apiKey: 'test-key',
          secretKey: 'test-secret',
        });

      expect(batchRes.status).toBe(200);
      expect(batchRes.body.data.accountId).toBe(testAccount.id);
      expect(batchRes.body.data.reconciledCount).toBeGreaterThanOrEqual(1);
    });

    it('detecta cuenta y saldo en vivo en IBKR Gateway con éxito', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          accountId: 'DU8888888',
          accountNumber: 'DU8888888',
          totalCash: 45000,
          buyingPower: 90000,
          optionsLevel: 3,
          status: 'ACTIVE',
        }),
      });

      const res = await request(app)
        .post('/api/v2/brokers/ibkr/detect-account')
        .send({
          channel: 'GATEWAY',
          gatewayUrl: 'https://localhost:5000',
          apiKey: 'test-gateway-key',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.accountNumber).toBe('DU8888888');
      expect(res.body.data.totalCashUSD).toBe(45000);
      expect(res.body.data.buyingPowerUSD).toBe(90000);
    });

    it('falla con 422 si IBKR Gateway rechaza la conexión o responde con error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => 'Unauthorized / Session expired',
      });

      const res = await request(app)
        .post('/api/v2/brokers/ibkr/detect-account')
        .send({
          channel: 'GATEWAY',
          gatewayUrl: 'https://localhost:5000',
          apiKey: 'invalid-key',
        });

      expect(res.status).toBe(422);
      expect(res.body.status).toBe('error');
      expect(res.body.error.message).toContain('IBKR getAccount error');
    });

    it('detecta cuenta y saldo con el contrato de IBKR Client Portal Gateway real (/iserver/accounts + summary)', async () => {
      // 1. /iserver/account devuelve 405 Method Not Allowed en el gateway real
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 405,
        text: async () => 'Method Not Allowed',
      });
      // 2. /iserver/accounts devuelve la lista de cuentas activas
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          accounts: ['DUR324639'],
          selectedAccount: 'DUR324639',
          isPaper: true,
        }),
      });
      // 3. /portfolio/DUR324639/summary devuelve el desglose de saldo y poder de compra
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          totalcashvalue: { amount: 948183.19, currency: 'USD' },
          buyingpower: { amount: 3927247.25, currency: 'USD' },
          'tradingtype-s': { value: 'STKNOPT' },
        }),
      });

      const res = await request(app)
        .post('/api/v2/brokers/ibkr/detect-account')
        .send({
          channel: 'GATEWAY',
          gatewayUrl: 'http://localhost:5000',
          apiKey: 'test-gateway-key',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.accountNumber).toBe('DUR324639');
      expect(res.body.data.totalCashUSD).toBe(948183.19);
      expect(res.body.data.buyingPowerUSD).toBe(3927247.25);
    });

    it('rechaza con fallo cerrado si el vencimiento coincide solo en año/mes o viene sin fecha', async () => {
      const { IbkrGatewayBrokerAdapter } = await import('../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrGatewayAdapter.js');
      const testFetch = vi.fn();
      // 1. /iserver/account/order retorna 404 para pasar a la ruta Client Portal
      testFetch.mockResolvedValueOnce({ ok: false, status: 404 });
      // 2. underlying search returns conid 265598
      testFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [{ conid: 265598, symbol: 'AAPL', secType: 'STK' }],
      });
      // 3. secdef/info returns contracts but with DIFFERENT day in the same month (e.g. 2026-11-06 vs 2026-11-20)
      testFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          { conid: 999111, strike: 210, right: 'P', maturityDate: '20261106' }, // día diferente
          { conid: 999222, strike: 210, right: 'P' }, // sin maturityDate
        ],
      });
      testFetch.mockResolvedValueOnce({ ok: false, status: 404 });
      testFetch.mockResolvedValueOnce({ ok: false, status: 404 });

      const adapter = new IbkrGatewayBrokerAdapter({ fetchFn: testFetch });
      const intent: any = {
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120P00210000', // Vence el 2026-11-20
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        orderType: 'LIMIT',
        clientOrderId: 'ibkr-strict-mat-1',
      };

      const result = await adapter.submitOrder(intent, { apiKey: 'k', secretKey: 's', baseUrl: 'http://localhost:5000' });
      expect(result.status).toBe('REJECTED');
      expect(result.reasonCode).toBe('CONTRACT_NOT_VERIFIED');
      expect(result.provenance).toBe('LOCAL');
      expect(result.errorMessage).toMatch(/no se pudo verificar conid para el contrato de opción/);
    });
  });
});
