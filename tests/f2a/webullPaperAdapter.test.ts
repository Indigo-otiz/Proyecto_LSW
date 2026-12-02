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
import { WebullBrokerController } from '../../projects/rest-api/options_api/src/controllers/f2a/webullBrokerController.js';
import { WebullPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullPaperAdapter.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';
import type { BrokerAdapterPort } from '@sixseven/contracts';

describe('R10: Webull OpenAPI Paper Broker Adapter & Covered Call (Autor: Herrera Carvajal Ángel Rafael)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let executionService: OrderExecutionService;
  let mockFetch: any;

  const testAccount: BrokerAccountRecord = {
    id: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380b22',
    userId: 'c1eebc99-9c0b-4ef8-bb6d-6bb9bd380c33',
    broker: 'WEBULL',
    accountNumber: 'WB1009819148',
    environment: 'PAPER',
    totalCashCents: 2500000, // $25,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 2500000,
    isActive: true,
  };

  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(testAccount);

    mockFetch = vi.fn();
    const webullAdapter = new WebullPaperBrokerAdapter({
      fetchFn: mockFetch,
      defaultAppId: '1009819148593139712',
    });
    const adapters = new Map<any, BrokerAdapterPort>([['WEBULL', webullAdapter]]);

    const intentService = new OrderIntentService(repo, repo, repo);
    // Covered Call de apertura: las acciones se leen del broker (3.6); aquí un lector doble con acciones suficientes.
    executionService = new OrderExecutionService(repo, repo, repo, adapters, undefined, undefined, undefined, { getShares: async () => 1000 });
    const cashService = new CashService(repo, repo);

    const orderIntentController = new OrderIntentController(intentService, executionService);
    const cashController = new CashController(cashService);
    const webullController = new WebullBrokerController(executionService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      webullController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  it('firma las peticiones OpenAPI canónicamente con AK/SK y cabeceras x-app-key y x-signature', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ([{ account_id: 'wb-act-10098', account_number: 'WB1009819148', options_level: 2, status: 'ACTIVE' }]),
    });
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ total_asset_currency: 'USD', account_currency_assets: [{ currency: 'USD', cash_balance: '25000.00', buying_power: '25000.00' }] }),
    });

    const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
    const account = await adapter.getAccount({
      apiKey: '1009819148593139712',
      secretKey: 'testSecretKey',
      paper: true,
    });

    expect(account.accountId).toBe('wb-act-10098');
    expect(account.optionsTradingLevel).toBe(2);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const callArgs = mockFetch.mock.calls[0];
    const headers = callArgs[1].headers;
    expect(headers['x-app-key']).toBe('1009819148593139712');
    expect(headers['x-timestamp']).toBeDefined();
    expect(headers['x-signature']).toBeDefined();
    expect(headers['x-signature'].length).toBe(28); // canonical HMAC-SHA1 Base64
    expect(headers['x-signature-algorithm']).toBe('HMAC-SHA1');
    expect(String(callArgs[0])).toContain('/trading/accounts/list');
  });

  it('rechaza en preflight si el nivel de opciones en Webull es menor a 2', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ([{ account_id: 'wb-act-low', account_number: 'WB1009819148', options_level: 1, status: 'ACTIVE' }]),
    });
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ total_asset_currency: 'USD', account_currency_assets: [{ currency: 'USD', cash_balance: '25000.00', buying_power: '25000.00' }] }),
    });

    const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
    const preflight = await adapter.preflightOrder(
      {
        id: '99999999-9999-4999-8999-999999999999',
        clientOrderId: 'wb-intent-preflight-1',
        accountId: testAccount.id,
        ownerRef: 'student-leafarsize',
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120C00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        requiredCollateralCents: 0,
        limitPriceCents: 350,
        orderType: 'LIMIT',
        status: 'CREATED',
        createdAt: new Date().toISOString(),
      },
      { apiKey: '1009819148593139712', secretKey: 'secret', paper: true }
    );

    expect(preflight.passed).toBe(false);
    expect(preflight.reasonCode).toBe('OPTIONS_LEVEL_INSUFFICIENT');
  });

  it('envía orden Covered Call a Webull OpenAPI y activa circuit breaker ante UNKNOWN', async () => {
    // 1. Crear intención de orden en base de datos
    const createRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'wb-order-cc-test-1',
        accountId: testAccount.id,
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120C00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        limitPriceCents: 350,
        orderType: 'LIMIT',
      });

    expect(createRes.status).toBe(201);
    const intentId = createRes.body.data.id;

    // 2. Mock de preflight (list, assets, preview) OK pero submitOrder timeout (error 500 / network)
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ([{ account_id: 'wb-act-10098', account_number: 'WB1009819148', options_level: 2, status: 'ACTIVE' }]),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ total_asset_currency: 'USD', account_currency_assets: [{ currency: 'USD', cash_balance: '25000.00', buying_power: '25000.00' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ estimated_cost: '350', fee: '0.05' }),
      })
      .mockRejectedValueOnce(new Error('ETIMEDOUT: Connection to Webull OpenAPI failed'));

    // 3. Transmitir orden a /api/v2/brokers/webull/orders
    const submitRes = await request(app)
      .post('/api/v2/brokers/webull/orders')
      .send({
        intentId,
        apiKey: '1009819148593139712',
        secretKey: 'app-secret',
      });

    expect(submitRes.status).toBe(502);
    expect(submitRes.body.error.code).toBe('WEBULL_SUBMISSION_UNKNOWN');

    // 4. Comprobar que el intent queda en UNKNOWN
    const intentInDb = await repo.findIntentById(intentId);
    expect(intentInDb?.status).toBe('UNKNOWN');

    // 5. Intentar crear o transmitir una segunda orden: el Circuit Breaker debe bloquear con HTTP 423
    const createSecondRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'wb-order-cc-test-2',
        accountId: testAccount.id,
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120C00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        limitPriceCents: 350,
        orderType: 'LIMIT',
      });

    const secondIntentId = createSecondRes.body.data.id;

    const secondSubmitRes = await request(app)
      .post('/api/v2/brokers/webull/orders')
      .send({
        intentId: secondIntentId,
        apiKey: '1009819148593139712',
        secretKey: 'app-secret',
      });

    expect(secondSubmitRes.status).toBe(423);
    expect(secondSubmitRes.body.error.code).toBe('ACCOUNT_LOCKED_UNKNOWN_ORDER');
  });

  it('concilia fill en Webull y acredita prima exactamente una sola vez en el ledger', async () => {
    // 1. Crear intención
    const createRes = await request(app)
      .post('/api/v2/orders/intents')
      .send({
        clientOrderId: 'wb-order-cc-reconcile-1',
        accountId: testAccount.id,
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120C00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        limitPriceCents: 400, // $4.00 * 100 = $400.00 (40000 cents)
        orderType: 'LIMIT',
      });
    const intentId = createRes.body.data.id;

    // 2. Mock exitoso de envío (list, assets, preview, submit)
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ([{ account_id: 'wb-act-10098', account_number: 'WB1009819148', options_level: 2, status: 'ACTIVE' }]),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ total_asset_currency: 'USD', account_currency_assets: [{ currency: 'USD', cash_balance: '25000.00', buying_power: '25000.00' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ estimated_cost: '400', fee: '0.05' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          order_id: 'wb-ord-778899',
          client_order_id: 'wb-order-cc-reconcile-1',
          status: 'ACCEPTED',
        }),
      });

    await request(app)
      .post('/api/v2/brokers/webull/orders')
      .send({ intentId, apiKey: 'SYNTHETIC_APP_KEY', secretKey: 'SYNTHETIC_APP_SECRET' });

    // 3. Mock de reconciliación reportando orden FILLED
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'wb-ord-778899',
        client_order_id: 'wb-order-cc-reconcile-1',
        status: 'FILLED',
        filled_qty: 1,
        filled_avg_price: '4.00',
      }),
    });

    // 4. Ejecutar conciliación
    const recRes = await request(app)
      .post(`/api/v2/brokers/webull/orders/${intentId}/reconcile`)
      .send({ apiKey: 'SYNTHETIC_APP_KEY', secretKey: 'SYNTHETIC_APP_SECRET' });

    expect(recRes.status).toBe(200);
    expect(recRes.body.data.reconciliation.status).toBe('FILLED');

    // 5. Verificar que el saldo de caja se incrementó en $400.00 (40000 cents)
    const cashSnapshot = await repo.getAccountCash(testAccount.id);
    expect(cashSnapshot?.totalCashCents).toBe(2540000); // 25,000 + 400

    // 6. Segunda llamada de reconciliación es idempotente: no duplica el crédito
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'wb-ord-778899',
        client_order_id: 'wb-order-cc-reconcile-1',
        status: 'FILLED',
        filled_qty: 1,
        filled_avg_price: '4.00',
      }),
    });

    const recRes2 = await request(app)
      .post(`/api/v2/brokers/webull/orders/${intentId}/reconcile`)
      .send({ apiKey: 'SYNTHETIC_APP_KEY', secretKey: 'SYNTHETIC_APP_SECRET' });

    expect(recRes2.status).toBe(200);
    const cashSnapshot2 = await repo.getAccountCash(testAccount.id);
    expect(cashSnapshot2?.totalCashCents).toBe(2540000); // permanece en 2540000 (sin doble crédito)
  });

  it('falla cerrado en preflight cuando el preview oficial de Webull rechaza la orden', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ([{ account_id: 'wb-act-10098', account_number: 'WB1009819148', options_level: 2, status: 'ACTIVE' }]),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ total_asset_currency: 'USD', account_currency_assets: [{ currency: 'USD', cash_balance: '25000.00', buying_power: '25000.00' }] }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error_code: 'INSUFFICIENT_SHARES_FOR_CC', message: 'No hay suficientes acciones para cubrir la opción' }),
      });

    const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
    const preflight = await adapter.preflightOrder(
      {
        id: '99999999-9999-4999-8999-999999999999',
        clientOrderId: 'wb-intent-fail-preview-1',
        accountId: testAccount.id,
        ownerRef: 'student-leafarsize',
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120C00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        requiredCollateralCents: 0,
        limitPriceCents: 350,
        orderType: 'LIMIT',
        status: 'CREATED',
        createdAt: new Date().toISOString(),
      },
      { apiKey: 'anyRealApiKey12345', secretKey: 'anySecretKey67890', paper: true }
    );

    expect(preflight.passed).toBe(false);
    expect(preflight.reasonCode).toBe('INSUFFICIENT_SHARES_FOR_CC');
    expect(preflight.details).toContain('No hay suficientes acciones');
  });

  it('falla cerrado en preflight cuando el endpoint de preview de Webull arroja un error de red', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ([{ account_id: 'wb-act-10098', account_number: 'WB1009819148', options_level: 2, status: 'ACTIVE' }]),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ total_asset_currency: 'USD', account_currency_assets: [{ currency: 'USD', cash_balance: '25000.00', buying_power: '25000.00' }] }),
      })
      .mockRejectedValueOnce(new Error('ECONNRESET: connection reset by Webull peer'));

    const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
    const preflight = await adapter.preflightOrder(
      {
        id: '99999999-9999-4999-8999-999999999999',
        clientOrderId: 'wb-intent-fail-preview-2',
        accountId: testAccount.id,
        ownerRef: 'student-leafarsize',
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120C00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        requiredCollateralCents: 0,
        limitPriceCents: 350,
        orderType: 'LIMIT',
        status: 'CREATED',
        createdAt: new Date().toISOString(),
      },
      { apiKey: 'anyRealApiKey12345', secretKey: 'anySecretKey67890', paper: true }
    );

    expect(preflight.passed).toBe(false);
    expect(preflight.reasonCode).toBe('WEBULL_PREVIEW_FAILED');
    expect(preflight.details).toContain('ECONNRESET');
  });
});
