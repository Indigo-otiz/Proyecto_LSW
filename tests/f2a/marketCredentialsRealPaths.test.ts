import { describe, expect, it, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import {
  MarketCredentialsRepository,
} from '../../projects/rest-api/options_api/src/persistence/marketCredentialsRepository.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';
import { createCatalogFeedResolver } from '../../projects/rest-api/options_api/src/services/f2a/feedProviderResolver.js';
import { CoreFeedService } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';

describe('S-94-LEGACY / D05 — Verificación del camino HTTP real sin fallback a entorno', () => {
  const stores = ['MONGODB', 'POSTGRES_SUPABASE'] as const;

  // Claves contaminantes en variables de entorno simuladas
  const envSettings = new RuntimeSettings({
    ALPACA_API_KEY_ID: 'ENV_POLLUTING_ALPACA_KEY',
    ALPACA_API_SECRET_KEY: 'ENV_POLLUTING_ALPACA_SECRET',
    WEBULL_APP_KEY: 'ENV_POLLUTING_WEBULL_KEY',
    WEBULL_APP_SECRET: 'ENV_POLLUTING_WEBULL_SECRET',
    FINNHUB_API_KEY: 'ENV_POLLUTING_FINNHUB_KEY',
    TRADIER_API_TOKEN: 'ENV_POLLUTING_TRADIER_TOKEN',
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe.each(stores)('Camino HTTP real sobre almacén: %s', (store) => {
    it('GET /market/chain/:underlying responde UNAVAILABLE (CREDENTIALS_MISSING) si la BD no tiene credenciales aunque existan en .env', async () => {
      // Mock de persistencia compartida con proveedor activo ALPACA habilitado pero sin credenciales en BD
      const mockPersistence: any = {
        getMarketCapabilities: vi.fn(async () => [
          {
            capability: 'OPTION_CHAIN',
            activeProviderCode: 'ALPACA',
            supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }],
          },
        ]),
        getMarketDataProviders: vi.fn(async () => [
          { id: 'alpaca-1', code: 'ALPACA', displayName: 'Alpaca', enabled: true, capabilities: ['OPTION_CHAIN'] },
        ]),
      };

      // Repositorio de credenciales que simula BD activa vacía para ALPACA
      const emptyDbRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      const simulationRepo: any = { save: vi.fn(), findById: vi.fn() };
      const service = new CspMarketService(simulationRepo, envSettings, mockPersistence, () => new Date('2026-11-17T12:00:00Z'), emptyDbRepo as any);
      const controller = new CspMarketController(service, 'production');

      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .get('/market/chain/AAPL?live=true')
        .set('x-datastore-mode', store);

      // Debe fallar con estado de no disponible por credenciales faltantes, NO usar ENV_POLLUTING_ALPACA_KEY
      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({
        status: 'error',
        error: expect.objectContaining({
          reasonCode: 'CREDENTIALS_MISSING',
          provider: 'ALPACA',
        }),
      });
      expect(emptyDbRepo.getGeneralMarketCredentials).toHaveBeenCalledWith('ALPACA', store);
    });

    it('GET /market/quotes/:symbol responde UNAVAILABLE (CREDENTIALS_MISSING) si la BD no tiene credenciales aunque existan en .env', async () => {
      const mockPersistence: any = {
        getMarketCapabilities: vi.fn(async () => [
          {
            capability: 'QUOTE',
            activeProviderCode: 'ALPACA',
            supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }],
          },
        ]),
        getMarketDataProviders: vi.fn(async () => [
          { id: 'alpaca-1', code: 'ALPACA', displayName: 'Alpaca', enabled: true, capabilities: ['QUOTE'] },
        ]),
      };

      const emptyDbRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      const simulationRepo: any = { save: vi.fn(), findById: vi.fn() };
      const service = new CspMarketService(simulationRepo, envSettings, mockPersistence, () => new Date('2026-11-17T12:00:00Z'), emptyDbRepo as any);
      const controller = new CspMarketController(service, 'production');

      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .get('/market/quotes/AAPL?live=true')
        .set('x-datastore-mode', store);

      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({
        status: 'error',
        error: expect.objectContaining({
          reasonCode: 'CREDENTIALS_MISSING',
          provider: 'ALPACA',
        }),
      });
      expect(emptyDbRepo.getGeneralMarketCredentials).toHaveBeenCalledWith('ALPACA', store);
    });

    it('CoreFeeds.fundamental responde UNAVAILABLE (CREDENTIALS_MISSING) sin consultar FINNHUB_API_KEY de entorno', async () => {
      const mockDb: any = {
        getMarketCapabilities: vi.fn(async () => [
          {
            capability: 'FUNDAMENTALS',
            activeProviderCode: 'FINNHUB',
            supportedProviders: [{ code: 'FINNHUB', displayName: 'Finnhub' }],
          },
        ]),
      };

      const emptyDbRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      const resolver = createCatalogFeedResolver(mockDb, envSettings, emptyDbRepo as any);
      const feedService = new CoreFeedService({
        providers: resolver,
        fetcher: vi.fn(),
      });

      const result = await feedService.fundamental('AAPL', store);

      expect(result).toMatchObject({
        status: 'UNAVAILABLE',
        reasonCode: 'CREDENTIALS_MISSING',
      });
      expect(emptyDbRepo.getGeneralMarketCredentials).toHaveBeenCalledWith('FINNHUB', store);
    });
  });
});
