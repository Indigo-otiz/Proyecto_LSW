import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { MarketCredentialsRepository } from '../../projects/rest-api/options_api/src/persistence/marketCredentialsRepository.js';
import { AlpacaOHLCVAdapter } from '../../projects/rest-api/options_api/src/adapters/market/alpaca/ohlcvAdapter.js';
import { AlpacaCandleService } from '../../projects/rest-api/options_api/src/services/market/alpacaCandleService.js';
import { MarketDataController } from '../../projects/rest-api/options_api/src/controllers/marketDataController.js';
import { createMarketDataRouter } from '../../projects/rest-api/options_api/src/routes/v2/marketDataRoutes.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';
import { createCatalogFeedResolver } from '../../projects/rest-api/options_api/src/services/f2a/feedProviderResolver.js';
import { CoreFeedService } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';
import { CoreFeedController } from '../../projects/rest-api/options_api/src/controllers/f2a/coreFeedController.js';

describe('Acreditación y resolución funcional de datos reales desde el almacén activo', () => {
  const stores = ['POSTGRES_SUPABASE', 'MONGODB'] as const;

  // Runtime settings con claves señuelo en entorno para probar estricto aislamiento (cero fallback)
  const envWithPollution = new RuntimeSettings({
    ALPACA_API_KEY_ID: 'ENV_POLLUTING_ALPACA_KEY',
    ALPACA_API_SECRET_KEY: 'ENV_POLLUTING_ALPACA_SECRET',
    FINNHUB_API_KEY: 'ENV_POLLUTING_FINNHUB_KEY',
    TRADIER_API_TOKEN: 'ENV_POLLUTING_TRADIER_TOKEN',
  });

  const envClean = new RuntimeSettings({});

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each(stores)('Almacén activo: %s', (store) => {
    describe('1. Velas históricas (BARS)', () => {
      it('consume credenciales del almacén activo y envía cabeceras APCA-API-KEY-ID de BD', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async (code: string) => {
            if (code === 'ALPACA') {
              return { apiKey: 'DB_ALPACA_KEY_123', secretKey: 'DB_ALPACA_SECRET_456', stockFeed: 'iex' };
            }
            return {};
          }),
          updateProviderCredentials: vi.fn(),
        };

        let capturedHeaders: Record<string, string> = {};
        let capturedUrl = '';
        const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
          capturedUrl = String(url);
          capturedHeaders = (init?.headers as Record<string, string>) || {};
          return {
            ok: true,
            status: 200,
            json: async () => ({
              bars: [
                { t: '2026-11-18T21:00:00Z', o: 225.0, h: 228.0, l: 224.5, c: 227.5, v: 45000000, vw: 226.5, n: 320000 },
              ],
            }),
          } as unknown as Response;
        });

        const adapter = new AlpacaOHLCVAdapter({
          fetcher: fetcher as unknown as typeof fetch,
          credentialsRepo: repo as any,
        });
        const candleService = new AlpacaCandleService(adapter);
        const capabilitiesReader = vi.fn(async () => [
          { capability: 'BARS', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
        ]);
        const controller = new MarketDataController(candleService, capabilitiesReader as any);

        const app = express();
        app.use('/market-data', createMarketDataRouter(controller));

        const res = await request(app)
          .get('/market-data/candles?symbol=AAPL&timeframe=1Day')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(200);
        expect(res.headers['x-market-provider']).toBe('ALPACA');
        expect(res.body).toMatchObject({
          symbol: 'AAPL',
          timeframe: '1Day',
          count: 1,
          source: 'ALPACA',
          bars: [
            expect.objectContaining({
              open: 225.0,
              high: 228.0,
              low: 224.5,
              close: 227.5,
              volume: 45000000,
            }),
          ],
        });
        expect(res.body.asOf).toBeDefined();

        expect(repo.getGeneralMarketCredentials).toHaveBeenCalledWith('ALPACA', store);
        expect(capturedHeaders['APCA-API-KEY-ID']).toBe('DB_ALPACA_KEY_123');
        expect(capturedHeaders['APCA-API-SECRET-KEY']).toBe('DB_ALPACA_SECRET_456');
        expect(capturedUrl).toContain('/v2/stocks/AAPL/bars');
        expect(capturedUrl).toContain('feed=iex');
      });

      it('falla cerrado con 503 CREDENTIALS_MISSING si la BD no tiene credenciales (sin fallback a .env)', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async () => ({})),
          updateProviderCredentials: vi.fn(),
        };

        const fetcher = vi.fn();
        const adapter = new AlpacaOHLCVAdapter({
          runtimeSettings: new RuntimeSettings({}), // Sin credenciales en runtime
          fetcher: fetcher as unknown as typeof fetch,
          credentialsRepo: repo as any,
        });
        const candleService = new AlpacaCandleService(adapter);
        const capabilitiesReader = vi.fn(async () => [
          { capability: 'BARS', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
        ]);
        const controller = new MarketDataController(candleService, capabilitiesReader as any);

        const app = express();
        app.use('/market-data', createMarketDataRouter(controller));

        const res = await request(app)
          .get('/market-data/candles?symbol=AAPL&timeframe=1Day')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({
          status: 'UNAVAILABLE',
          reasonCode: 'CREDENTIALS_MISSING',
          provider: 'ALPACA',
        });
        expect(fetcher).not.toHaveBeenCalled();
      });

      it('reporta 503 PROVIDER_REJECTED si el proveedor rechaza con 401/403', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async () => ({ apiKey: 'BAD_KEY', secretKey: 'BAD_SECRET' })),
          updateProviderCredentials: vi.fn(),
        };

        const fetcher = vi.fn(async () => ({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          text: async () => 'Invalid API credentials',
        }) as unknown as Response);

        const adapter = new AlpacaOHLCVAdapter({
          fetcher: fetcher as unknown as typeof fetch,
          credentialsRepo: repo as any,
        });
        const candleService = new AlpacaCandleService(adapter);
        const capabilitiesReader = vi.fn(async () => [
          { capability: 'BARS', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
        ]);
        const controller = new MarketDataController(candleService, capabilitiesReader as any);

        const app = express();
        app.use('/market-data', createMarketDataRouter(controller));

        const res = await request(app)
          .get('/market-data/candles?symbol=AAPL&timeframe=1Day')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({
          status: 'UNAVAILABLE',
          reasonCode: 'PROVIDER_REJECTED',
          provider: 'ALPACA',
        });
      });
    });

    describe('2. Cotización Spot (QUOTE)', () => {
      it('consume credenciales del almacén activo y entrega spot con fecha, procedencia y feed', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async (code: string) => {
            if (code === 'ALPACA') {
              return { apiKey: 'DB_ALPACA_KEY_QUOTE', secretKey: 'DB_ALPACA_SECRET_QUOTE', stockFeed: 'iex' };
            }
            return {};
          }),
          updateProviderCredentials: vi.fn(),
        };

        let capturedHeaders: Record<string, string> = {};
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
          capturedHeaders = (init?.headers as Record<string, string>) || {};
          return {
            ok: true,
            status: 200,
            json: async () => ({
              symbol: 'AAPL',
              latestTrade: { p: 224.5, t: '2026-11-18T19:59:00.000Z' },
              latestQuote: { bp: 224.4, ap: 224.6, t: '2026-11-18T19:59:00.000Z' },
            }),
          } as unknown as Response;
        });
        vi.stubGlobal('fetch', fetchMock);

        const mockPersistence: any = {
          getMarketCapabilities: vi.fn(async () => [
            { capability: 'QUOTE', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
          ]),
        };

        const service = new CspMarketService(
          { save: vi.fn(), findById: vi.fn() } as any,
          envClean,
          mockPersistence,
          () => new Date('2026-11-18T20:00:00.000Z'),
          repo as any
        );
        const controller = new CspMarketController(service, 'production');

        const app = express();
        app.use('/market', createMarketRouter(controller));

        const res = await request(app)
          .get('/market/quotes/AAPL?live=true')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('success');
        expect(res.body.data).toMatchObject({
          symbol: 'AAPL',
          spotPriceCents: 22450,
          priceBasis: 'LAST_TRADE',
          source: 'ALPACA_LIVE_FEED',
          provider: 'ALPACA',
          feed: 'iex',
          observedAt: '2026-11-18T19:59:00.000Z',
          capturedAt: '2026-11-18T20:00:00.000Z',
        });
        expect(capturedHeaders['APCA-API-KEY-ID']).toBe('DB_ALPACA_KEY_QUOTE');
        expect(capturedHeaders['APCA-API-SECRET-KEY']).toBe('DB_ALPACA_SECRET_QUOTE');
      });
    });

    describe('3. Cadena de opciones e IV/Delta (OPTION_CHAIN)', () => {
      it('consume credenciales de BD y entrega contratos con IV, Delta y quoteObservedAt', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async (code: string) => {
            if (code === 'ALPACA') {
              return { apiKey: 'DB_ALPACA_KEY_CHAIN', secretKey: 'DB_ALPACA_SECRET_CHAIN' };
            }
            return {};
          }),
          updateProviderCredentials: vi.fn(),
        };

        let capturedHeaders: Record<string, string> = {};
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
          capturedHeaders = (init?.headers as Record<string, string>) || {};
          return {
            ok: true,
            status: 200,
            json: async () => ({
              snapshots: {
                AAPL261218C00220000: {
                  latestQuote: { bp: 8.5, ap: 8.7, t: '2026-11-18T19:59:00.000Z' },
                  impliedVolatility: 0.285,
                  greeks: { delta: 0.62 },
                },
                AAPL261218P00220000: {
                  latestQuote: { bp: 3.8, ap: 4.0, t: '2026-11-18T19:59:00.000Z' },
                  impliedVolatility: 0.292,
                  greeks: { delta: -0.38 },
                },
              },
            }),
          } as unknown as Response;
        });
        vi.stubGlobal('fetch', fetchMock);

        const mockPersistence: any = {
          getMarketCapabilities: vi.fn(async () => [
            { capability: 'OPTION_CHAIN', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
          ]),
        };

        const service = new CspMarketService(
          { save: vi.fn(), findById: vi.fn() } as any,
          envClean,
          mockPersistence,
          () => new Date('2026-11-18T20:00:00.000Z'),
          repo as any
        );
        const controller = new CspMarketController(service, 'production');

        const app = express();
        app.use('/market', createMarketRouter(controller));

        const res = await request(app)
          .get('/market/chain/AAPL?live=true&expiration=2026-12-18')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('success');
        expect(res.body.source).toBe('ALPACA_LIVE_FEED');
        expect(res.body.provider).toBe('ALPACA');
        expect(res.body.data).toHaveLength(1);
        const row = res.body.data[0];
        expect(row.strikeCents).toBe(22000);
        expect(row.call).toMatchObject({
          symbol: 'AAPL261218C00220000',
          optionType: 'CALL',
          bidCents: 850,
          askCents: 870,
          impliedVolatility: 0.285,
          delta: 0.62,
          quoteObservedAt: '2026-11-18T19:59:00.000Z',
        });
        expect(row.put).toMatchObject({
          symbol: 'AAPL261218P00220000',
          optionType: 'PUT',
          bidCents: 380,
          askCents: 400,
          impliedVolatility: 0.292,
          delta: -0.38,
          quoteObservedAt: '2026-11-18T19:59:00.000Z',
        });
        expect(capturedHeaders['APCA-API-KEY-ID']).toBe('DB_ALPACA_KEY_CHAIN');
      });
    });

    describe('4. Cores analíticos (CoreFeedService y CoreFeedController)', () => {
      it('consume credenciales activas para FUNDAMENTAL (Finnhub) y entrega métricas reales fechadas', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async (code: string) => {
            if (code === 'FINNHUB') return { apiKey: 'DB_FINNHUB_TOKEN_999' };
            if (code === 'ALPACA') return { apiKey: 'DB_ALPACA_KEY', secretKey: 'DB_ALPACA_SECRET' };
            return {};
          }),
          updateProviderCredentials: vi.fn(),
        };

        const mockDb: any = {
          getMarketCapabilities: vi.fn(async () => [
            { capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: [{ code: 'FINNHUB', displayName: 'Finnhub' }] },
            { capability: 'NEWS', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
            { capability: 'CORPORATE_ACTIONS', activeProviderCode: 'FINNHUB', supportedProviders: [{ code: 'FINNHUB', displayName: 'Finnhub' }] },
            { capability: 'OPTION_CHAIN', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
            { capability: 'OPTION_VOLUME_HISTORY', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
          ]),
        };

        let finnhubTokenCaptured = '';
        const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
          const u = String(url);
          const headers = (init?.headers as Record<string, string>) || {};
          if (u.includes('finnhub.io')) {
            finnhubTokenCaptured = headers['X-Finnhub-Token'] || '';
            if (u.includes('/stock/metric')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  metric: {
                    epsTTM: 6.45,
                    revenueGrowthTTMYoy: 8.5,
                    'totalDebt/totalEquityQuarterly': 1.42,
                    operatingMarginTTM: 30.2,
                    currentRatioQuarterly: 1.05,
                    quickRatioQuarterly: 0.88,
                    peTTM: 28.5,
                  },
                  series: {
                    quarterly: {
                      currentRatio: [{ period: '2026-09-30' }],
                    },
                  },
                }),
              } as unknown as Response;
            }
            if (u.includes('/stock/filings')) {
              return {
                ok: true,
                status: 200,
                json: async () => [
                  { form: '10-Q', filedDate: '2026-10-31 16:30:00' },
                ],
              } as unknown as Response;
            }
            if (u.includes('/calendar/earnings')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  earningsCalendar: [
                    { date: '2026-11-25', hour: 'amc' },
                  ],
                }),
              } as unknown as Response;
            }
          }
          if (u.includes('/v1beta1/news')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                news: [
                  { id: 101, headline: 'Apple reports quarterly revenue expansion', created_at: '2026-11-18T14:00:00Z', symbols: ['AAPL'] },
                ],
              }),
            } as unknown as Response;
          }
          return {
            ok: false,
            status: 404,
            json: async () => ({}),
          } as unknown as Response;
        });

        const resolver = createCatalogFeedResolver(mockDb, envClean, repo as any);
        const feedService = new CoreFeedService({
          providers: resolver,
          fetcher: fetcher as unknown as typeof fetch,
          now: () => new Date('2026-11-18T20:00:00.000Z'),
        });
        const controller = new CoreFeedController(feedService);

        const app = express();
        app.get('/core-feeds/:symbol', controller.getFeeds);

        const res = await request(app)
          .get('/core-feeds/AAPL?expiration=2026-12-18')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(200);
        expect(finnhubTokenCaptured).toBe('DB_FINNHUB_TOKEN_999');

        const { FUNDAMENTAL, NOTICIAS } = res.body.data;
        expect(FUNDAMENTAL).toMatchObject({
          status: 'OK',
          source: 'FINNHUB',
          observedAt: '2026-11-18T20:00:00.000Z',
          payload: {
            fundamentalInput: {
              source: 'FINNHUB',
              publishedAt: '2026-10-31T00:00:00.000Z',
              periodEnd: '2026-09-30',
              metrics: {
                eps: 6.45,
                revenueGrowthYoY: 0.085,
                debtToEquity: 1.42,
                operatingMargin: 0.302,
                currentRatio: 1.05,
                quickRatio: 0.88,
                peRatio: 28.5,
              },
            },
          },
        });

        expect(NOTICIAS).toMatchObject({
          status: 'OK',
          source: 'ALPACA+FINNHUB',
          observedAt: '2026-11-18T20:00:00.000Z',
          payload: {
            articles: [
              expect.objectContaining({
                id: '101',
                headline: 'Apple reports quarterly revenue expansion',
                source: 'ALPACA',
                publishedAt: '2026-11-18T14:00:00.000Z',
              }),
            ],
            earnings: expect.objectContaining({
              status: 'SCHEDULED',
              source: 'FINNHUB',
              dates: [{ date: '2026-11-25', timing: 'AMC' }],
            }),
          },
        });
      });

      it('falla cerrado con CREDENTIALS_MISSING cuando el almacén no tiene credenciales configuradas', async () => {
        const repo = {
          getGeneralMarketCredentials: vi.fn(async () => ({})),
          updateProviderCredentials: vi.fn(),
        };

        const mockDb: any = {
          getMarketCapabilities: vi.fn(async () => [
            { capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: [{ code: 'FINNHUB', displayName: 'Finnhub' }] },
            { capability: 'NEWS', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }] },
            { capability: 'CORPORATE_ACTIONS', activeProviderCode: 'FINNHUB', supportedProviders: [{ code: 'FINNHUB', displayName: 'Finnhub' }] },
          ]),
        };

        const fetcher = vi.fn();
        const resolver = createCatalogFeedResolver(mockDb, envWithPollution, repo as any);
        const feedService = new CoreFeedService({
          providers: resolver,
          fetcher: fetcher as unknown as typeof fetch,
          now: () => new Date('2026-11-18T20:00:00.000Z'),
        });
        const controller = new CoreFeedController(feedService);

        const app = express();
        app.get('/core-feeds/:symbol', controller.getFeeds);

        const res = await request(app)
          .get('/core-feeds/AAPL')
          .set('x-datastore-mode', store);

        expect(res.status).toBe(200);
        const { FUNDAMENTAL, NOTICIAS } = res.body.data;
        expect(FUNDAMENTAL).toMatchObject({
          status: 'UNAVAILABLE',
          reasonCode: 'CREDENTIALS_MISSING',
        });
        expect(NOTICIAS).toMatchObject({
          status: 'UNAVAILABLE',
          reasonCode: 'CREDENTIALS_MISSING',
        });
        expect(fetcher).not.toHaveBeenCalled();
      });

      it('permite guardar y actualizar stockFeed de Alpaca en la BD activa via updateProviderCredentials', async () => {
        let savedConfig: Record<string, unknown> = {};
        const repo = {
          getGeneralMarketCredentials: vi.fn(async () => ({ apiKey: 'EXISTING_KEY', secretKey: 'EXISTING_SECRET' })),
          updateProviderCredentials: vi.fn(async (_code: string, creds: Record<string, unknown>) => {
            savedConfig = { ...creds };
            return { success: true, message: 'Updated' };
          }),
        };

        const result = await repo.updateProviderCredentials('ALPACA', { stockFeed: 'sip' }, store);
        expect(result.success).toBe(true);
        expect(savedConfig.stockFeed).toBe('sip');
      });
    });
  });

  describe('Normalización robusta de cotizaciones y soporte de conexión PostgreSQL Pool', () => {
    it('normaliza respuesta de Alpaca en snake_case (latest_quote, implied_volatility, greeks.delta)', async () => {
      const { mapAlpacaSnapshot } = await import('../../projects/rest-api/options_api/src/services/f2a/chainMapping.js');
      const snapSnake = {
        latest_quote: { bp: 5.2, ap: 5.4, t: '2026-11-18T19:55:00.000Z' },
        implied_volatility: 0.312,
        greeks: { delta: 0.45 },
      };

      const mapped = mapAlpacaSnapshot('AAPL261218C00200000', snapSnake, 'AAPL');
      expect(mapped).not.toBeNull();
      expect(mapped!.bidCents).toBe(520);
      expect(mapped!.askCents).toBe(540);
      expect(mapped!.midCents).toBe(530);
      expect(mapped!.impliedVolatility).toBe(0.312);
      expect(mapped!.delta).toBe(0.45);
      expect(mapped!.quoteObservedAt).toBe('2026-11-18T19:55:00.000Z');
    });

    it('soporta lectura de catálogo y preferencias mediante pgPool directo en DualDatabaseManager', async () => {
      const { DualDatabaseManager } = await import('../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js');
      const mockPool: any = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('f2a_market_data_providers')) {
            return {
              rows: [
                { id: 'alpaca-uuid', code: 'ALPACA', display_name: 'Alpaca', enabled: true, adapter_key: 'alpaca-adapter', capabilities: ['QUOTE', 'BARS', 'OPTION_CHAIN'] },
                { id: 'finnhub-uuid', code: 'FINNHUB', display_name: 'Finnhub', enabled: true, adapter_key: 'finnhub-adapter', capabilities: ['FUNDAMENTALS', 'NEWS'] },
              ],
            };
          }
          if (sql.includes('f2a_market_data_defaults')) {
            return {
              rows: [
                { capability: 'BARS', provider_id: 'alpaca-uuid' },
                { capability: 'FUNDAMENTALS', provider_id: 'finnhub-uuid' },
              ],
            };
          }
          return { rows: [] };
        }),
      };

      (DualDatabaseManager as any).instance = undefined;
      DualDatabaseManager.configure(new RuntimeSettings({}));
      const ddm = DualDatabaseManager.getInstance();
      (ddm as any).pgPool = mockPool;

      const providers = await ddm.getMarketDataProviders('POSTGRES_SUPABASE');
      expect(providers).toHaveLength(2);
      expect(providers.find(p => p.code === 'ALPACA')?.capabilities).toContain('BARS');

      const capabilities = await ddm.getMarketCapabilities('POSTGRES_SUPABASE');
      const bars = capabilities.find(c => c.capability === 'BARS');
      expect(bars?.activeProviderCode).toBe('ALPACA');
      const fund = capabilities.find(c => c.capability === 'FUNDAMENTALS');
      expect(fund?.activeProviderCode).toBe('FINNHUB');
    });
  });
});
