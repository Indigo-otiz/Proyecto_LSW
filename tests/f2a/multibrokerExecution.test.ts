import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  formatOccSymbol,
  parseOccSymbol,
  BrokerOrderIntentSchema,
} from '@sixseven/contracts';
import {
  MultibrokerExecutionService,
  type ExecuteStrategyOrderParams,
} from '../../projects/rest-api/options_api/src/services/brokers/multibrokerExecutionService.js';
import { MultibrokerExecutionController } from '../../projects/rest-api/options_api/src/controllers/multibrokerExecutionController.js';
import { createMultibrokerExecutionRouter } from '../../projects/rest-api/options_api/src/routes/v2/multibrokerExecutionRoutes.js';

describe('v2-c09a-multibroker-execution-backend', () => {
  describe('Requirement [BRK-02]: Normalización de Símbolo OCC y Acción de Orden', () => {
    it('Scenario BRK-02-A: genera símbolo OCC exacto para AAPL Call 250 exp 2026-11-20', () => {
      const occ = formatOccSymbol({
        underlyingSymbol: 'AAPL',
        expirationDate: '2026-11-20',
        optionType: 'CALL',
        strikePrice: 250,
      });

      expect(occ).toBe('AAPL261120C00250000');
    });

    it('genera símbolo OCC exacto para Cash-Secured Put con strike decimal', () => {
      const occ = formatOccSymbol({
        underlyingSymbol: 'MSFT',
        expirationDate: '2026-12-18',
        optionType: 'PUT',
        strikePrice: 412.5,
      });

      expect(occ).toBe('MSFT261218P00412500');
    });

    it('parseOccSymbol descompone correctamente el símbolo OCC a sus campos discretos', () => {
      const parsed = parseOccSymbol('AAPL261120C00250000');
      expect(parsed).not.toBeNull();
      expect(parsed?.underlyingSymbol).toBe('AAPL');
      expect(parsed?.expirationDate).toBe('2026-11-20');
      expect(parsed?.optionType).toBe('CALL');
      expect(parsed?.strikePrice).toBe(250);
    });

    it('lanza error si el ticker es inválido o excede 6 caracteres', () => {
      expect(() =>
        formatOccSymbol({
          underlyingSymbol: 'VERYLONGSYMBOL',
          expirationDate: '2026-11-20',
          optionType: 'CALL',
          strikePrice: 100,
        })
      ).toThrow();
    });
  });

  describe('Requirement [BRK-01]: Preflight de Colateral para CC y CSP', () => {
    let service: MultibrokerExecutionService;

    beforeEach(() => {
      service = new MultibrokerExecutionService();
    });

    it('Scenario BRK-01-A: aprueba CSP si la cuenta dispone del 100% de efectivo para colateral', () => {
      const params: ExecuteStrategyOrderParams = {
        accountId: '11111111-1111-4111-8111-111111111111',
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        underlyingSymbol: 'AAPL',
        strikePrice: 200, // $200 * 100 = $20,000 colateral = 2,000,000 centavos
        expirationDate: '2026-11-20',
        optionType: 'PUT',
        contractsCount: 1,
        availableCashCents: 2500000, // $25,000
        credentials: { apiKey: 'test', secretKey: 'test' },
      };

      const result = service.validatePreflight(params);
      expect(result.passed).toBe(true);
    });

    it('rechaza CSP si el efectivo disponible es menor al colateral requerido', () => {
      const params: ExecuteStrategyOrderParams = {
        accountId: '11111111-1111-4111-8111-111111111111',
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        underlyingSymbol: 'AAPL',
        strikePrice: 200, // Requiere $20,000 (2,000,000 centavos)
        expirationDate: '2026-11-20',
        optionType: 'PUT',
        contractsCount: 1,
        availableCashCents: 1500000, // Solo tiene $15,000
        credentials: { apiKey: 'test', secretKey: 'test' },
      };

      const result = service.validatePreflight(params);
      expect(result.passed).toBe(false);
      expect(result.reasonCode).toBe('INSUFFICIENT_FUNDS');
    });

    it('Scenario BRK-01-B: rechaza Covered Call si la cuenta posee menos de 100 acciones por contrato', () => {
      const params: ExecuteStrategyOrderParams = {
        accountId: '11111111-1111-4111-8111-111111111111',
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        underlyingSymbol: 'AAPL',
        strikePrice: 230,
        expirationDate: '2026-11-20',
        optionType: 'CALL',
        contractsCount: 1, // Requiere 100 acciones
        ownedSharesCount: 50, // Solo posee 50
        credentials: { apiKey: 'test', secretKey: 'test' },
      };

      const result = service.validatePreflight(params);
      expect(result.passed).toBe(false);
      expect(result.reasonCode).toBe('INSUFFICIENT_SHARES_COVERAGE');
    });

    it('aprueba Covered Call si la cuenta posee 100 o más acciones por contrato', () => {
      const params: ExecuteStrategyOrderParams = {
        accountId: '11111111-1111-4111-8111-111111111111',
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        underlyingSymbol: 'AAPL',
        strikePrice: 230,
        expirationDate: '2026-11-20',
        optionType: 'CALL',
        contractsCount: 2, // Requiere 200 acciones
        ownedSharesCount: 200,
        credentials: { apiKey: 'test', secretKey: 'test' },
      };

      const result = service.validatePreflight(params);
      expect(result.passed).toBe(true);
    });
  });

  describe('Requirement [BRK-03]: Registro y Persistencia en f2a_order_intents', () => {
    it('Scenario BRK-03-A: ejecuta orden con broker Alpaca y persiste intent con status ACCEPTED y brokerOrderId', async () => {
      const mockAlpacaAdapter = {
        brokerId: 'ALPACA' as const,
        getAccount: vi.fn(),
        preflightOrder: vi.fn(),
        getOrderStatus: vi.fn(),
        submitOrder: vi.fn().mockResolvedValue({
          status: 'ACCEPTED',
          clientOrderId: 'test-client-id',
          brokerOrderId: 'alpaca-order-999',
        }),
      };

      const savedIntents: any[] = [];
      const service = new MultibrokerExecutionService({
        alpacaAdapter: mockAlpacaAdapter as any,
        persistenceSaver: async (intent) => {
          savedIntents.push(intent);
        },
      });

      const params: ExecuteStrategyOrderParams = {
        userId: 'usr-123',
        accountId: '22222222-2222-4222-8222-222222222222',
        broker: 'ALPACA',
        strategyType: 'CASH_SECURED_PUT',
        underlyingSymbol: 'AAPL',
        strikePrice: 210,
        expirationDate: '2026-11-20',
        optionType: 'PUT',
        contractsCount: 1,
        availableCashCents: 3000000,
        credentials: { apiKey: 'key', secretKey: 'secret' },
      };

      const { intent, submission } = await service.executeOrder(params);

      expect(submission.status).toBe('ACCEPTED');
      expect(intent.status).toBe('ACCEPTED');
      expect(intent.brokerOrderId).toBe('alpaca-order-999');
      expect(intent.optionSymbol).toBe('AAPL261120P00210000');
      expect(savedIntents).toHaveLength(1);
      expect(savedIntents[0].id).toBe(intent.id);

      // Valida estricto con Zod
      expect(BrokerOrderIntentSchema.safeParse(intent).success).toBe(true);
    });

    it('registra status REJECTED cuando el broker rechaza la orden', async () => {
      const mockWebullAdapter = {
        brokerId: 'WEBULL' as const,
        getAccount: vi.fn(),
        preflightOrder: vi.fn(),
        getOrderStatus: vi.fn(),
        submitOrder: vi.fn().mockResolvedValue({
          status: 'REJECTED',
          clientOrderId: 'test-client-id',
          errorMessage: 'Market closed for options trading',
        }),
      };

      const service = new MultibrokerExecutionService({
        webullAdapter: mockWebullAdapter as any,
      });

      const { intent, submission } = await service.executeOrder({
        accountId: '22222222-2222-4222-8222-222222222222',
        broker: 'WEBULL',
        strategyType: 'COVERED_CALL',
        underlyingSymbol: 'TSLA',
        strikePrice: 250,
        expirationDate: '2026-11-20',
        optionType: 'CALL',
        contractsCount: 1,
        ownedSharesCount: 100,
        credentials: { apiKey: 'key', secretKey: 'secret' },
      });

      expect(submission.status).toBe('REJECTED');
      expect(intent.status).toBe('REJECTED');
      expect(intent.lastErrorMessage).toBe('Market closed for options trading');
    });
  });

  describe('Controlador y Rutas REST de Ejecución Multibroker', () => {
    let app: express.Express;
    let service: MultibrokerExecutionService;

    beforeEach(() => {
      const mockAlpacaAdapter = {
        brokerId: 'ALPACA' as const,
        getAccount: vi.fn(),
        preflightOrder: vi.fn(),
        getOrderStatus: vi.fn(),
        submitOrder: vi.fn().mockResolvedValue({
          status: 'ACCEPTED',
          clientOrderId: 'test-id',
          brokerOrderId: 'alp-12345',
        }),
      };

      service = new MultibrokerExecutionService({
        alpacaAdapter: mockAlpacaAdapter as any,
      });
      const controller = new MultibrokerExecutionController(service);

      app = express();
      app.use(express.json());
      app.use('/api/v2/execution', createMultibrokerExecutionRouter(controller));
    });

    it('POST /api/v2/execution/preflight responde 200 APPROVED si cumple colateral', async () => {
      const res = await request(app)
        .post('/api/v2/execution/preflight')
        .send({
          accountId: '11111111-1111-4111-8111-111111111111',
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          underlyingSymbol: 'AAPL',
          strikePrice: 200,
          expirationDate: '2026-11-20',
          optionType: 'PUT',
          contractsCount: 1,
          availableCashCents: 2500000,
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('APPROVED');
    });

    it('POST /api/v2/execution/preflight responde 422 REJECTED si no tiene colateral', async () => {
      const res = await request(app)
        .post('/api/v2/execution/preflight')
        .send({
          accountId: '11111111-1111-4111-8111-111111111111',
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          underlyingSymbol: 'AAPL',
          strikePrice: 200,
          expirationDate: '2026-11-20',
          optionType: 'PUT',
          contractsCount: 1,
          availableCashCents: 500000, // Menor al colateral
        });

      expect(res.status).toBe(422);
      expect(res.body.status).toBe('REJECTED');
      expect(res.body.reasonCode).toBe('INSUFFICIENT_FUNDS');
    });

    it('POST /api/v2/execution/execute transmite la orden al broker y retorna 200 con intent', async () => {
      const res = await request(app)
        .post('/api/v2/execution/execute')
        .send({
          accountId: '11111111-1111-4111-8111-111111111111',
          broker: 'ALPACA',
          strategyType: 'CASH_SECURED_PUT',
          underlyingSymbol: 'AAPL',
          strikePrice: 200,
          expirationDate: '2026-11-20',
          optionType: 'PUT',
          contractsCount: 1,
          availableCashCents: 2500000,
          credentials: { apiKey: 'test', secretKey: 'test' },
        });

      expect(res.status).toBe(200);
      expect(res.body.intent.status).toBe('ACCEPTED');
      expect(res.body.intent.optionSymbol).toBe('AAPL261120P00200000');
      expect(res.body.submission.brokerOrderId).toBe('alp-12345');
    });
  });

  describe('Requirement [ITWS-01..04]: Integración Dual IBKR (TWS Python Worker y Gateway)', () => {
    it('ITWS-01 & ITWS-02: IbkrTwsBrokerAdapter consulta cuenta y mapea balance y poder de compra exactos', async () => {
      const mockTransport = {
        read: vi.fn().mockResolvedValue({
          accountId: 'DU306919',
          currency: 'USD',
          TotalCashValue: '125000.50',
          BuyingPower: '250000.00',
          NetLiquidation: '130000.00',
        }),
      };

      const { IbkrTwsBrokerAdapter } = await import(
        '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js'
      );

      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport });
      const snapshot = await adapter.getAccount({ apiKey: 'DU306919', secretKey: '' });

      expect(mockTransport.read).toHaveBeenCalledWith('account', undefined);
      expect(snapshot.accountId).toBe('DU306919');
      expect(snapshot.currency).toBe('USD');
      expect(snapshot.cashCents).toBe(12500050);
      expect(snapshot.buyingPowerCents).toBe(25000000);
      expect(snapshot.optionsTradingLevel).toBe(0); // el worker no informa el nivel: ya no se fabrica un 4
      expect(snapshot.tradingBlocked).toBe(false);
    });

    it('ITWS-03: IbkrTwsBrokerAdapter mapea símbolo OCC a orden de opción TWS nativa y obtiene permId', async () => {
      const mockTransport = {
        read: vi.fn().mockImplementation((action: string, params: any) => {
          if (action === 'placeOrder') {
            return Promise.resolve({
              orderId: 101,
              permId: 987654321,
              status: 'Submitted',
            });
          }
          return Promise.resolve({});
        }),
      };

      const { IbkrTwsBrokerAdapter } = await import(
        '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js'
      );

      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport });
      const intent: any = {
        clientOrderId: 'CLI-ORD-001',
        optionSymbol: 'AAPL261120C00250000',
        contractsCount: 2,
        limitPriceCents: 450,
      };

      const submission = await adapter.submitOrder(intent, { apiKey: 'DU306919', secretKey: '' });

      expect(mockTransport.read).toHaveBeenCalledWith('placeOrder', {
        instrument: 'OPTION',
        symbol: 'AAPL',
        expiry: '20261120',
        strike: '250',
        right: 'C',
        quantity: '2',
        limitPrice: '4.50',
      });
      expect(submission.status).toBe('ACCEPTED');
      expect(submission.brokerOrderId).toBe('987654321');
    });

    it('ITWS-04 (H-07): el canal IBKR es explícito; sin canal no se adivina por puerto o URL', async () => {
      const { IbkrUnifiedBrokerAdapter, IbkrChannelRequiredError } = await import(
        '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js'
      );
      const unified = new IbkrUnifiedBrokerAdapter();
      expect(unified.resolveTarget({ apiKey: 'k', secretKey: 's', ibkrChannel: 'GATEWAY' })).toBe(unified.gatewayAdapter);
      expect(unified.resolveTarget({ apiKey: 'DU1', secretKey: '', ibkrChannel: 'TWS' })).toBe(unified.twsAdapter);
      // El puerto 5000 o la palabra "gateway" ya no deciden el canal.
      expect(() => unified.resolveTarget({ apiKey: 'k', secretKey: 's', baseUrl: 'http://127.0.0.1:5000/v1/api' })).toThrow(IbkrChannelRequiredError);
      // Un canal explícito prevalece aunque la URL parezca de otro.
      expect(unified.resolveTarget({ apiKey: 'k', secretKey: 's', baseUrl: 'http://127.0.0.1:5000/v1/api', ibkrChannel: 'TWS' })).toBe(unified.twsAdapter);
    });

    it('MultibrokerExecutionService procesa orden sobre IBKR vía TWS unificado', async () => {
      const mockTransport = {
        read: vi.fn().mockImplementation((action: string) => {
          if (action === 'account') {
            return Promise.resolve({
              TotalCashValue: '200000.00',
              BuyingPower: '400000.00',
              accountId: 'DU306919',
            });
          }
          if (action === 'placeOrder') {
            return Promise.resolve({
              permId: 11223344,
              orderId: 55,
              status: 'Submitted',
            });
          }
          return Promise.resolve({});
        }),
      };

      const { IbkrTwsBrokerAdapter } = await import(
        '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js'
      );
      const { IbkrUnifiedBrokerAdapter } = await import(
        '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js'
      );

      const twsAdapter = new IbkrTwsBrokerAdapter({ transport: mockTransport });
      const unifiedIbkr = new IbkrUnifiedBrokerAdapter({ twsAdapter });
      const service = new MultibrokerExecutionService({ ibkrAdapter: unifiedIbkr });

      const result = await service.executeOrder({
        accountId: '22222222-2222-4222-8222-222222222222',
        broker: 'IBKR',
        strategyType: 'CASH_SECURED_PUT',
        underlyingSymbol: 'TSLA',
        strikePrice: 200,
        expirationDate: '2026-11-20',
        optionType: 'PUT',
        contractsCount: 1,
        availableCashCents: 3000000,
        limitPrice: 2.5,
        credentials: { apiKey: 'DU306919', secretKey: '', baseUrl: '127.0.0.1:7497', ibkrChannel: 'TWS' as const },
      });

      expect(result.submission.status).toBe('ACCEPTED');
      expect(result.submission.brokerOrderId).toBe('11223344');
      expect(result.intent.status).toBe('ACCEPTED');
      expect(result.intent.optionSymbol).toBe('TSLA261120P00200000');
    });
  });
});
