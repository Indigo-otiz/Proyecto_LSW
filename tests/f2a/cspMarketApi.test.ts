import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { UNCONFIGURED_SHARED_PERSISTENCE } from '../../projects/rest-api/options_api/src/services/f2a/sharedPersistencePort.js';
import { EMPTY_RUNTIME_SETTINGS } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';

describe('R07: API Simulación Cuantitativa CSP y Mercado (Autor: Berumen Jacobo Cesar Otoniel)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let service: CspMarketService;

  beforeEach(() => {
    repo = new InMemoryF2ARepository();
    service = new CspMarketService(repo, EMPTY_RUNTIME_SETTINGS, {...UNCONFIGURED_SHARED_PERSISTENCE, getMarketCapabilities: async () => []});

    const cspController = new CspMarketController(service, 'test');
    const orderIntentService = new OrderIntentService(repo, repo, repo);
    const cashService = new CashService(repo, repo);
    const orderIntentController = new OrderIntentController(orderIntentService);
    const cashController = new CashController(cashService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      cspController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  describe('API Simulación Cuantitativa CSP (/api/v2/csp)', () => {
    it('calcula analíticamente métricas de CSP con precisión decimal y cero efectos colaterales', async () => {
      const res = await request(app)
        .post('/api/v2/csp/calculate')
        .send({
          strategyType: 'CASH_SECURED_PUT',
          symbol: 'AAPL',
          underlyingPriceCents: 22000, // $220.00
          strikeCents: 21000, // $210.00
          daysToExpiration: 20,
          contractsCount: 1,
          premiumPerShareCents: 350, // $3.50
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      const d = res.body.data;

      // Colateral requerido: $210 * 100 * 1 = $21,000.00 (2,100,000 cents)
      expect(d.requiredCollateralCents).toBe(2100000);
      // Prima total: $3.50 * 100 * 1 = $350.00 (35,000 cents)
      expect(d.grossPremiumCents).toBe(35000);
      // Break-even: $210 - $3.50 = $206.50 (20,650 cents)
      expect(d.breakEvenPriceCents).toBe(20650);
      // ROC: 167 basis points = 1.67%
      expect(d.returnOnCollateralBasisPoints).toBe(167);
      // APR: 3048 basis points = 30.48%
      expect(d.annualizedReturnBasisPoints).toBe(3048);
    });

    it('persiste snapshots inmutables de simulación CSP y los recupera fielmente', async () => {
      const createRes = await request(app)
        .post('/api/v2/csp/snapshots')
        .send({
          ownerRef: 'student-ceotberumenja',
          note: 'Escenario de cobertura moderada en Apple',
          input: {
            strategyType: 'CASH_SECURED_PUT',
            symbol: 'AAPL',
            underlyingPriceCents: 22000,
            strikeCents: 21000,
            daysToExpiration: 20,
            contractsCount: 1,
            premiumPerShareCents: 350,
          },
        });

      expect(createRes.status).toBe(201);
      const snapshotId = createRes.body.data.id;
      expect(snapshotId).toBeDefined();
      expect(createRes.body.data.ownerRef).toBe('student-ceotberumenja');

      // Consultar snapshot
      const getRes = await request(app).get(`/api/v2/csp/snapshots/${snapshotId}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.data.id).toBe(snapshotId);
      expect(getRes.body.data.strategyType).toBe('CASH_SECURED_PUT');
      expect(getRes.body.data.result.breakEvenPriceCents).toBe(20650);
    });
  });

  describe.each(['MONGODB', 'POSTGRES_SUPABASE'] as const)('lectura V2 de catálogos en %s', (datastore) => {
    it.each(['/api/v2/catalogs', '/api/v2/market/catalogs'])('propaga el almacén solicitado al servicio en listado y detalle de %s', async (base) => {
      const catalog = { key: 'demo', label: `Catálogo ${datastore}`, values: [{ code: 'DEMO' }] };
      const list = vi.spyOn(service, 'getAllCatalogs').mockResolvedValue([catalog]);
      const detail = vi.spyOn(service, 'getCatalogByKey').mockResolvedValue(catalog);
      try {
        const listing = await request(app).get(base).set('x-datastore-mode', datastore);
        expect(listing.status).toBe(200);
        expect(listing.body).toEqual({ status: 'success', data: [catalog] });
        expect(list).toHaveBeenCalledExactlyOnceWith(datastore);
        expect(detail).not.toHaveBeenCalled();

        const item = await request(app).get(`${base}/demo`).set('x-datastore-mode', datastore);
        expect(item.status).toBe(200);
        expect(item.body).toEqual({ status: 'success', data: catalog });
        expect(detail).toHaveBeenCalledExactlyOnceWith('demo', datastore);
        expect(list).toHaveBeenCalledTimes(1);
      } finally {
        list.mockRestore();
        detail.mockRestore();
      }
    });
  });

  describe('API Datos de Mercado (/api/v2/market)', () => {
    it('entrega la cadena de opciones con strikes, Calls, Puts y griegas', async () => {
      const res = await request(app).get('/api/v2/market/chain/AAPL?spotCents=22423');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);

      const firstRow = res.body.data[0];
      expect(firstRow.strikeCents).toBeDefined();
      expect(firstRow.call.symbol).toMatch(/^AAPL\d{6}C\d{8}$/);
      expect(firstRow.put.symbol).toMatch(/^AAPL\d{6}P\d{8}$/);
      expect(firstRow.call.bidCents).toBeLessThanOrEqual(firstRow.call.askCents);
      expect(firstRow.put.delta).toBeLessThan(0); // Delta de put es negativo
    });

    it('entrega cotización spot con spread bid/ask congruente', async () => {
      const res = await request(app).get('/api/v2/market/quotes/AAPL');
      expect(res.status).toBe(200);
      expect(res.body.data.symbol).toBe('AAPL');
      expect(res.body.data.spotPriceCents).toBe(22423);
      expect(res.body.data.bidCents).toBeLessThan(res.body.data.askCents);
    });

    it('entrega cotización spot de Alpha Vantage con feed, priceBasis y timestamps válidos', async () => {
      vi.spyOn(service, 'getSpotQuote').mockResolvedValueOnce({
        symbol: 'AAPL',
        spotPriceCents: 22423,
        priceBasis: 'DAILY_CLOSE',
        feed: 'ALPHA_VANTAGE_GLOBAL_QUOTE',
        observedAt: '2026-11-24T00:00:00.000Z',
        tradeObservedAt: null,
        quoteObservedAt: null,
        bidCents: null,
        askCents: null,
        timestamp: '2026-11-24T00:00:00.000Z',
        source: 'ALPHA_VANTAGE_QUOTE',
        provider: 'ALPHA_VANTAGE',
        capturedAt: '2026-11-24T20:00:00.000Z',
      });

      const res = await request(app).get('/api/v2/market/quotes/AAPL?provider=ALPHA_VANTAGE');
      expect(res.status).toBe(200);
      expect(res.body.data.symbol).toBe('AAPL');
      expect(res.body.data.spotPriceCents).toBe(22423);
      expect(res.body.data.priceBasis).toBe('DAILY_CLOSE');
      expect(res.body.data.feed).toBe('ALPHA_VANTAGE_GLOBAL_QUOTE');
      expect(res.body.data.observedAt).toBe('2026-11-24T00:00:00.000Z');
      expect(res.body.data.capturedAt).toBe('2026-11-24T20:00:00.000Z');
    });

    it('entrega cotización spot de FMP con feed, priceBasis y timestamps válidos', async () => {
      vi.spyOn(service, 'getSpotQuote').mockResolvedValueOnce({
        symbol: 'AAPL',
        spotPriceCents: 22423,
        priceBasis: 'LAST_TRADE',
        feed: 'FMP_REALTIME_QUOTE',
        observedAt: '2026-11-24T20:00:00.000Z',
        tradeObservedAt: '2026-11-24T20:00:00.000Z',
        quoteObservedAt: null,
        bidCents: null,
        askCents: null,
        timestamp: '2026-11-24T20:00:00.000Z',
        source: 'FMP_QUOTE',
        provider: 'FMP',
        capturedAt: '2026-11-24T20:00:01.000Z',
      });

      const res = await request(app).get('/api/v2/market/quotes/AAPL?provider=FMP');
      expect(res.status).toBe(200);
      expect(res.body.data.symbol).toBe('AAPL');
      expect(res.body.data.spotPriceCents).toBe(22423);
      expect(res.body.data.priceBasis).toBe('LAST_TRADE');
      expect(res.body.data.feed).toBe('FMP_REALTIME_QUOTE');
      expect(res.body.data.observedAt).toBe('2026-11-24T20:00:00.000Z');
      expect(res.body.data.capturedAt).toBe('2026-11-24T20:00:01.000Z');
    });
  });
});
