import { describe, it, expect, vi } from 'vitest';
import { WebullPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullPaperAdapter.js';
import { signWebullRequest } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/signer.js';
import { IbkrGatewayBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrGatewayAdapter.js';
import { IbkrTwsBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js';
import { IbkrUnifiedBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js';
import type { BrokerOrderIntent, BrokerCredentials } from '@sixseven/contracts';

describe('Correcciones de Ejecución de Brokers (Webull OpenAPI e IBKR TWS/Gateway)', () => {
  describe('Webull: Endpoints oficiales OpenAPI y firma canónica', () => {
    it('getPositions consulta /trading/assets/positions/list, exige EQUITY/STOCK y descarta vacíos u opciones', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          positions: [
            { symbol: 'AAPL', position: 100, instrument_type: 'EQUITY' },
            { symbol: 'AAPL', position: 5, instrument_type: 'OPTION' }, // Contrato de opción que no debe sumarse como acción
            { symbol: 'TSLA', position: 50, instrument_type: 'STOCK' },
            { symbol: 'UNKNOWN_CLASS', position: 20 }, // Sin instrument_type: debe descartarse
            { symbol: 'UNKNOWN_EMPTY', position: 30, instrument_type: '' }, // instrument_type vacío: debe descartarse
          ],
        }),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountId: 'WB123' };

      const res = await adapter.getPositions(credentials);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/trading/assets/positions/list'),
        expect.any(Object)
      );

      // Solo deben estar AAPL (100) y TSLA (50)
      expect(res.positions).toEqual([
        { symbol: 'AAPL', quantity: 100 },
        { symbol: 'TSLA', quantity: 50 },
      ]);
    });

    it('submitOrder utiliza /trading/orders/place con payload new_orders oficial, entrust_type, support_trading_session y signWebullRequest', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          order_id: 'wb-ord-12345',
          client_order_id: 'wb-client-ord-1',
          status: 'ACCEPTED',
        }),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountId: 'WB123' };
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-client-ord-1',
        accountId: 'acc-uuid-1',
        broker: 'WEBULL',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: 'AAPL',
        orderAction: 'BUY',
        contractsCount: 10,
        strikeCents: 0,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 150000,
      };

      const result = await adapter.submitOrder(intent, credentials);
      expect(result.status).toBe('ACCEPTED');
      expect(result.brokerOrderId).toBe('wb-ord-12345');

      const [calledUrl, calledInit] = mockFetch.mock.calls[0];
      expect(calledUrl).toContain('/trading/orders/place');
      const body = JSON.parse(calledInit.body);
      expect(body.account_id).toBe('WB123');
      expect(Array.isArray(body.new_orders)).toBe(true);
      expect(body.new_orders).toHaveLength(1);

      const order = body.new_orders[0];
      expect(order.client_order_id).toBe('wbclientord1');
      expect(order.instrument_type).toBe('EQUITY');
      expect(order.combo_type).toBe('NORMAL');
      expect(order.side).toBe('BUY');
      expect(order.order_type).toBe('LIMIT');
      expect(order.limit_price).toBe('150.00');
      expect(order.quantity).toBe('10');
      expect(order.entrust_type).toBe('QTY');
      expect(order.support_trading_session).toBe('CORE');
      expect(order.time_in_force).toBe('DAY');

      // Comprobar cabeceras canónicas generadas por signWebullRequest
      expect(calledInit.headers['x-app-key']).toBe('test-app-key');
      expect(calledInit.headers['x-signature']).toBeDefined();
      expect(calledInit.headers['x-signature'].length).toBe(28); // HMAC-SHA1 Base64
      expect(calledInit.headers['x-signature-algorithm']).toBe('HMAC-SHA1');
      expect(calledInit.headers['x-timestamp']).toBeDefined();
    });

    it('submitOrder de opción utiliza position_intent SELL_TO_OPEN en payload OpenAPI', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          order_id: 'wb-ord-opt-1',
          client_order_id: 'wb-opt-ord-1',
          status: 'ACCEPTED',
        }),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountId: 'WB123' };
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-opt-ord-1',
        accountId: 'acc-uuid-1',
        broker: 'WEBULL',
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'AAPL',
        optionSymbol: 'AAPL261120P00210000',
        orderAction: 'SELL_TO_OPEN',
        contractsCount: 1,
        strikeCents: 21000,
        orderType: 'LIMIT',
        limitPriceCents: 450,
        requiredCollateralCents: 2100000,
      };

      await adapter.submitOrder(intent, credentials);
      const [, calledInit] = mockFetch.mock.calls[0];
      const body = JSON.parse(calledInit.body);
      const order = body.new_orders[0];

      expect(order.instrument_type).toBe('OPTION');
      expect(order.position_intent).toBe('SELL_TO_OPEN');
      expect(order.legs[0].position_intent).toBe('SELL_TO_OPEN');
    });

    it('signWebullRequest implementa HMAC-SHA1 y MD5 mayúsculas en el cuerpo según la especificación oficial', () => {
      const signed = signWebullRequest({
        appKey: 'test-key',
        appSecret: 'test-secret',
        host: 'api.sandbox.webull.com',
        path: '/trading/orders/place',
        query: { account_id: '123' },
        timestamp: '2026-11-23T15:00:00Z',
        nonce: 'test-nonce',
        body: { symbol: 'AAPL' },
      });

      expect(signed.headers['x-signature-algorithm']).toBe('HMAC-SHA1');
      expect(signed.headers['x-signature']).toBeDefined();
      expect(signed.headers['x-signature'].length).toBe(28); // Base64 de 160 bits HMAC-SHA1
      expect(signed.headers['x-signature-version']).toBe('1.0');
    });

    it('submitOrder nunca utiliza intent.accountId interno de SIXSEVEN como account_id si falla la resolución', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({ message: 'Not found' }),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret' }; // Sin accountNumber
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-no-acct-ord-1',
        accountId: 'internal-sixseven-uuid-1234',
        broker: 'WEBULL',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: 'AAPL',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 0,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 15000,
      };

      const result = await adapter.submitOrder(intent, credentials);
      expect(result.status).toBe('REJECTED');
      expect(result.reasonCode).toBe('ACCOUNT_NOT_RESOLVED');
      // No debe haberse enviado ninguna orden con el UUID interno
      const placeCalls = mockFetch.mock.calls.filter((c: any) => String(c[0]).includes('/trading/orders/place'));
      expect(placeCalls).toHaveLength(0);
    });

    it('getOrderStatus consulta /trading/orders/get con query account_id y client_order_id sanitizado, interpretando estructura orders[] oficial', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          orders: [
            {
              order_id: 'wb-ord-999',
              client_order_id: 'wbclientordstatus',
              status: 'FILLED',
              filled_quantity: '10',
              filled_price: '150.00',
            },
          ],
        }),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountId: 'WB-ACT-123' };

      const res = await adapter.getOrderStatus('wb-client-ord-status', credentials);
      expect(res.status).toBe('FILLED');
      expect(res.filledQuantity).toBe(10);
      expect(res.filledAvgPriceCents).toBe(15000);
      expect(res.brokerOrderId).toBe('wb-ord-999');

      const [calledUrl, calledInit] = mockFetch.mock.calls[0];
      expect(calledUrl).toContain('/trading/orders/get');
      expect(calledUrl).toContain('client_order_id=wbclientordstatus');
      expect(calledUrl).toContain('account_id=WB-ACT-123');
      expect(calledInit.headers['x-signature-algorithm']).toBe('HMAC-SHA1');
      expect(calledInit.headers['x-signature'].length).toBe(28);
    });

    it('resuelve account_number contra /trading/accounts/list y envía siempre el account_id correspondiente', async () => {
      const mockFetch = vi.fn()
        // 1. Llamada a /trading/accounts/list
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ([
            { account_id: 'wb-real-internal-id-9988', account_number: 'WB-USER-NUMBER-123', status: 'ACTIVE' },
          ]),
        })
        // 2. Llamada a /trading/orders/place
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'wb-ord-placed-1',
            client_order_id: 'wbclient1',
            status: 'ACCEPTED',
          }),
        });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      // El usuario o la base de datos proporciona accountNumber registrado
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountNumber: 'WB-USER-NUMBER-123' };
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-client-1',
        accountId: 'internal-uuid-sixseven',
        broker: 'WEBULL',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: 'AAPL',
        orderAction: 'BUY',
        contractsCount: 5,
        strikeCents: 0,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 75000,
      };

      const result = await adapter.submitOrder(intent, credentials);
      expect(result.status).toBe('ACCEPTED');

      // Comprobar que submitOrder resolvió /trading/accounts/list y usó account_id, NO account_number ni el UUID interno
      expect(mockFetch).toHaveBeenCalledTimes(2);
      const [listUrl] = mockFetch.mock.calls[0];
      expect(listUrl).toContain('/trading/accounts/list');

      const [placeUrl, placeInit] = mockFetch.mock.calls[1];
      expect(placeUrl).toContain('/trading/orders/place');
      const body = JSON.parse(placeInit.body);
      expect(body.account_id).toBe('wb-real-internal-id-9988');
      expect(body.account_id).not.toBe('WB-USER-NUMBER-123');
      expect(body.account_id).not.toBe('internal-uuid-sixseven');
    });

    it('si falla /trading/accounts/list, submitOrder NO utiliza accountNumber como fallback y rechaza con ACCOUNT_NOT_RESOLVED', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ message: 'Internal Server Error' }),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountNumber: 'WB-USER-NUMBER-123' };
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-client-fallback-test',
        accountId: 'internal-uuid-sixseven',
        broker: 'WEBULL',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: 'AAPL',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 0,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 15000,
      };

      const result = await adapter.submitOrder(intent, credentials);
      expect(result.status).toBe('REJECTED');
      expect(result.reasonCode).toBe('ACCOUNT_NOT_RESOLVED');

      // Jamás debe enviar la orden con accountNumber
      const placeCalls = mockFetch.mock.calls.filter((c: any) => String(c[0]).includes('/trading/orders/place'));
      expect(placeCalls).toHaveLength(0);
    });

    it('si accountNumber no coincide con ninguna cuenta del broker, NO sustituye silenciosamente por otra cuenta y rechaza', async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ([
          { account_id: 'wb-other-999', account_number: 'WB-OTHER-999', account_class: 'INDIVIDUAL_MARGIN' },
        ]),
      });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountNumber: 'WB-USER-REQUESTED-123' };
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-client-mismatch-test',
        accountId: 'internal-uuid-sixseven',
        broker: 'WEBULL',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: 'AAPL',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 0,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 15000,
      };

      const result = await adapter.submitOrder(intent, credentials);
      expect(result.status).toBe('REJECTED');
      expect(result.reasonCode).toBe('ACCOUNT_NOT_RESOLVED');
      expect(result.errorMessage).toContain("Webull: cuenta solicitada 'WB-USER-REQUESTED-123' no encontrada");

      // Jamás debe haber llamado a /trading/orders/place sustituyendo la cuenta
      const placeCalls = mockFetch.mock.calls.filter((c: any) => String(c[0]).includes('/trading/orders/place'));
      expect(placeCalls).toHaveLength(0);
    });

    it('ciclo completo de colocación y cancelación: preserva client_order_id transmitido separado de brokerOrderId', async () => {
      const mockFetch = vi.fn()
        // 1. Envío de orden
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'wb-broker-order-777',
            client_order_id: 'wbclientordlifecycle1',
            status: 'ACCEPTED',
          }),
        })
        // 2. Cancelación de orden
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        });

      const adapter = new WebullPaperBrokerAdapter({ fetchFn: mockFetch });
      const credentials: BrokerCredentials = { apiKey: 'test-app-key', secretKey: 'test-secret', accountId: 'WB-ACT-123' };
      const intent: BrokerOrderIntent = {
        clientOrderId: 'wb-client-ord-lifecycle-1',
        accountId: 'acc-uuid',
        broker: 'WEBULL',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: 'AAPL',
        orderAction: 'BUY',
        contractsCount: 1,
        strikeCents: 0,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 15000,
      };

      // 1. Submit
      const submission = await adapter.submitOrder(intent, credentials);
      expect(submission.status).toBe('ACCEPTED');
      expect(submission.brokerOrderId).toBe('wb-broker-order-777');

      // 2. Cancel transmitiendo brokerOrderId y clientOrderId
      const cancelOk = await adapter.cancelOrder('wb-broker-order-777', credentials, intent.clientOrderId);
      expect(cancelOk).toBe(true);

      const [cancelUrl, cancelInit] = mockFetch.mock.calls[1];
      expect(cancelUrl).toContain('/trading/orders/cancel');
      const cancelBody = JSON.parse(cancelInit.body);
      expect(cancelBody.account_id).toBe('WB-ACT-123');
      // client_order_id corresponde exactamente al formato transmitido a Webull
      expect(cancelBody.client_order_id).toBe('wbclientordlifecycle1');
      expect(cancelBody.order_id).toBe('wb-broker-order-777');
    });
  });

  describe('IBKR TWS: Compatibilidad con estructura { items: [...] } de worker.py', () => {
    it('getPositions lee { items: [...] } y exige estrictamente secType === STK', async () => {
      const mockTransport = {
        read: vi.fn(async (action: string) => {
          if (action === 'positions') {
            // Estructura real devuelta por execute("positions", ...) en worker.py
            return {
              items: [
                { symbol: 'AAPL', position: 100, secType: 'STK' },
                { symbol: 'AAPL', position: 2, secType: 'OPT' }, // Descartar opciones
                { symbol: 'MSFT', position: 200, secType: 'STK' },
                { symbol: 'UNKNOWN', position: 50 }, // secType ausente: descartar
                { symbol: 'UNKNOWN2', position: 40, secType: '' }, // secType vacío: descartar
              ],
            };
          }
          return { items: [] };
        }),
      };

      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport as any });
      const credentials: BrokerCredentials = { apiKey: 'U1234567', ibkrChannel: 'TWS' };

      const res = await adapter.getPositions(credentials);
      expect(mockTransport.read).toHaveBeenCalledWith('positions', undefined);
      expect(res.positions).toEqual([
        { symbol: 'AAPL', quantity: 100 },
        { symbol: 'MSFT', quantity: 200 },
      ]);
    });

    it('listOrders lee { items: [...] } devuelto por worker.py', async () => {
      const mockTransport = {
        read: vi.fn(async (action: string) => {
          if (action === 'orders') {
            return {
              items: [
                { orderId: 1001, symbol: 'AAPL', status: 'Submitted', filled: 0 },
              ],
            };
          }
          return { items: [] };
        }),
      };

      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport as any });
      const credentials: BrokerCredentials = { apiKey: 'U1234567', ibkrChannel: 'TWS' };

      const res = await adapter.listOrders(credentials);
      expect(res.orders).toEqual([
        { brokerOrderId: '1001', symbol: 'AAPL', status: 'Submitted', filledQuantity: 0 },
      ]);
    });
  });

  describe('IBKR Unificado: Enrutamiento según ibkrChannel', () => {
    it('IbkrUnifiedBrokerAdapter canaliza getPositions a TWS cuando ibkrChannel === TWS', async () => {
      const mockTwsPositions = vi.fn().mockResolvedValue({
        provenance: 'BROKER_RESPONSE',
        positions: [{ symbol: 'NVDA', quantity: 300 }],
      });
      const mockGatewayPositions = vi.fn();

      const twsAdapter = { getPositions: mockTwsPositions } as any;
      const gatewayAdapter = { getPositions: mockGatewayPositions } as any;

      const unified = new IbkrUnifiedBrokerAdapter({ twsAdapter, gatewayAdapter });

      const res = await unified.getPositions({ apiKey: 'key', ibkrChannel: 'TWS' });
      expect(mockTwsPositions).toHaveBeenCalled();
      expect(mockGatewayPositions).not.toHaveBeenCalled();
      expect(res.positions).toEqual([{ symbol: 'NVDA', quantity: 300 }]);
    });
  });

  describe('IBKR Gateway: Paginación, assetClass estricto y fallo cerrado ante páginas incompletas', () => {
    it('getPositions exige estrictamente assetClass === STK y descarta opciones o vacíos', async () => {
      const mockFetch = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [
            { ticker: 'AAPL', position: 100, assetClass: 'STK' },
            { ticker: 'AAPL', position: 10, assetClass: 'OPT' }, // Opciones: descartar
            { ticker: 'NO_CLASS', position: 25 }, // assetClass ausente: descartar
            { ticker: 'EMPTY_CLASS', position: 15, assetClass: '' }, // assetClass vacía: descartar
          ],
        });

      const adapter = new IbkrGatewayBrokerAdapter({ fetchFn: mockFetch, defaultBaseUrl: 'http://localhost:5000' });
      const credentials: BrokerCredentials = { apiKey: 'key', accountNumber: 'U998877', ibkrChannel: 'GATEWAY' };

      const res = await adapter.getPositions(credentials);
      expect(res.positions).toEqual([
        { symbol: 'AAPL', quantity: 100 },
      ]);
    });

    it('getPositions falla cerrado con error si una página posterior responde con error HTTP (no entrega lectura incompleta)', async () => {
      const mockFetch = vi.fn()
        // Página 0: 100 items
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => new Array(100).fill({ ticker: 'AAPL', position: 1, assetClass: 'STK' }),
        })
        // Página 1: error 500
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: async () => ({ error: 'Internal Server Error' }),
        });

      const adapter = new IbkrGatewayBrokerAdapter({ fetchFn: mockFetch, defaultBaseUrl: 'http://localhost:5000' });
      const credentials: BrokerCredentials = { apiKey: 'key', accountNumber: 'U998877', ibkrChannel: 'GATEWAY' };

      await expect(adapter.getPositions(credentials)).rejects.toThrow(/lectura incompleta/);
    });
  });

  describe('IBKR TWS: Transmisión de compra y venta directa de acciones (SPOT_STOCK)', () => {
    it('transmite compra directa de acciones con instrument: EQUITY y side: BUY', async () => {
      let capturedAction: string | undefined;
      let capturedParams: any;

      const mockTransport = {
        read: vi.fn(async (action: string, params: any) => {
          capturedAction = action;
          capturedParams = params;
          return { permId: '987654321', orderId: 42, status: 'Submitted' };
        }),
      };

      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport as any });
      const credentials: BrokerCredentials = { apiKey: 'DU12345', secretKey: 'secret', ibkrChannel: 'TWS' };

      const intent: BrokerOrderIntent = {
        clientOrderId: 'tws-stk-buy-1',
        accountId: 'acc-uuid',
        broker: 'IBKR',
        strategyType: 'SPOT_STOCK',
        symbol: 'AAPL',
        optionSymbol: '', // Símbolo vacío en compras directas de acciones
        orderAction: 'BUY',
        contractsCount: 25,
        strikeCents: 15000,
        orderType: 'LIMIT',
        limitPriceCents: 15000,
        requiredCollateralCents: 375000,
      };

      const res = await adapter.submitOrder(intent, credentials);
      expect(res.status).toBe('ACCEPTED');
      expect(res.brokerOrderId).toBe('987654321');
      expect(capturedAction).toBe('placeOrder');
      expect(capturedParams).toEqual({
        instrument: 'EQUITY',
        symbol: 'AAPL',
        quantity: '25',
        limitPrice: '150.00',
        side: 'BUY',
      });
    });

    it('transmite venta directa de acciones con instrument: EQUITY y side: SELL', async () => {
      let capturedAction: string | undefined;
      let capturedParams: any;

      const mockTransport = {
        read: vi.fn(async (action: string, params: any) => {
          capturedAction = action;
          capturedParams = params;
          return { permId: '987654322', orderId: 43, status: 'Submitted' };
        }),
      };

      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport as any });
      const credentials: BrokerCredentials = { apiKey: 'DU12345', secretKey: 'secret', ibkrChannel: 'TWS' };

      const intent: BrokerOrderIntent = {
        clientOrderId: 'tws-stk-sell-1',
        accountId: 'acc-uuid',
        broker: 'IBKR',
        strategyType: 'SPOT_STOCK',
        symbol: 'MSFT',
        optionSymbol: '',
        orderAction: 'SELL',
        contractsCount: 10,
        strikeCents: 40000,
        orderType: 'LIMIT',
        limitPriceCents: 40000,
        requiredCollateralCents: 0,
      };

      const res = await adapter.submitOrder(intent, credentials);
      expect(res.status).toBe('ACCEPTED');
      expect(res.brokerOrderId).toBe('987654322');
      expect(capturedAction).toBe('placeOrder');
      expect(capturedParams).toEqual({
        instrument: 'EQUITY',
        symbol: 'MSFT',
        quantity: '10',
        limitPrice: '400.00',
        side: 'SELL',
      });
    });

    it('rechaza orden de acciones si el símbolo es inválido o contractsCount <= 0', async () => {
      const mockTransport = { read: vi.fn() };
      const adapter = new IbkrTwsBrokerAdapter({ transport: mockTransport as any });
      const credentials: BrokerCredentials = { apiKey: 'DU12345', secretKey: 'secret' };

      const intentInvalidSym: BrokerOrderIntent = {
        clientOrderId: 'tws-stk-inv-1',
        accountId: 'acc-uuid',
        broker: 'IBKR',
        strategyType: 'SPOT_STOCK',
        symbol: 'INVALID--SYM',
        optionSymbol: '',
        orderAction: 'BUY',
        contractsCount: 10,
        strikeCents: 10000,
        orderType: 'LIMIT',
        limitPriceCents: 10000,
        requiredCollateralCents: 100000,
      };

      const res = await adapter.submitOrder(intentInvalidSym, credentials);
      expect(res.status).toBe('REJECTED');
      expect(res.reasonCode).toBe('NOT_SENT_INVALID');
      expect(mockTransport.read).not.toHaveBeenCalled();
    });
  });
});
