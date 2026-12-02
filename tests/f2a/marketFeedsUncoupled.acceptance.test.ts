import { describe, it, expect, vi } from 'vitest';
import { CoreFeedController } from '../../projects/rest-api/options_api/src/controllers/f2a/coreFeedController.js';
import { supplementaryFromFeeds } from '../../projects/frontend/options-ui/src/features/screener/feedAdapter.js';
import { LocalCoreEvaluationProvider } from '../../projects/frontend/options-ui/src/features/confluence/coreProvider.js';
import { CORE_IDS } from '../../projects/frontend/options-ui/src/features/confluence/confluenceTypes.js';
import { coreRequiresOption, selectionRequiresOption, selectionContainsOption, selectionFailsClosedOnUnavailableChain, runStagedScan } from '../../projects/frontend/options-ui/src/features/screener/scanEngine.js';
import type { MarketBundle } from '../../projects/frontend/options-ui/src/features/screener/screenerTypes.js';

describe('Batería de Aceptación Estricta — Desacople de Feeds y Modos (H1, H2, H3, H5)', () => {
  // --------------------------------------------------------------------------
  // H1: Endpoint GET /core-feeds/:symbol con expiration opcional
  // --------------------------------------------------------------------------
  describe('H1: coreFeedController admite consulta general sin expiration', () => {
    it('responde estrictamente HTTP 200 sin expiration y despacha fundamental y noticias generales', async () => {
      const mockService = {
        fundamental: vi.fn().mockResolvedValue({ status: 'OK', source: 'SEC_EDGAR', observedAt: '2026-11-18T00:00:00Z', payload: { netIncome: 5000 } }),
        institucionalNotRequested: vi.fn().mockReturnValue({ status: 'UNAVAILABLE', source: 'POLICIES', reasonCode: 'NOT_REQUESTED', message: 'No solicitado' }),
        noticias: vi.fn().mockResolvedValue({
          status: 'OK',
          source: 'FINNHUB',
          observedAt: '2026-11-18T00:00:00Z',
          payload: {
            articles: [{ id: '1', headline: 'Apple General News', source: 'FINNHUB', publishedAt: '2026-11-18T00:00:00Z', symbols: ['AAPL'] }],
            sources: [{ source: 'FINNHUB', status: 'OK', observedAt: '2026-11-18T00:00:00Z' }],
            earnings: { status: 'UNKNOWN', dates: [], source: 'NONE', observedAt: '2026-11-18T00:00:00Z', reason: 'EXPIRATION_NOT_SPECIFIED' },
          },
        }),
        optionVolumeHistory: vi.fn(),
      } as any;

      const controller = new CoreFeedController(mockService);
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = { params: { symbol: 'AAPL' }, query: {}, headers: { 'x-datastore-mode': 'POSTGRES_SUPABASE' } };
      const res: any = {
        status: (code: number) => {
          statusCode = code;
          return { json: (b: any) => { jsonBody = b; } };
        },
      };

      await controller.getFeeds(req, res);

      expect(statusCode).toBe(200);
      expect(jsonBody?.status).toBe('success');
      expect(mockService.fundamental).toHaveBeenCalledWith('AAPL', 'POSTGRES_SUPABASE');
      expect(mockService.noticias).toHaveBeenCalledWith('AAPL', undefined, expect.any(Object), 'POSTGRES_SUPABASE');
      expect(mockService.institucionalNotRequested).toHaveBeenCalled();
      expect(jsonBody?.data?.NOTICIAS?.payload?.earnings?.reason).toBe('EXPIRATION_NOT_SPECIFIED');
    });

    it('responde estrictamente HTTP 400 si expiration viene definido pero con formato corrupto', async () => {
      const mockService = { fundamental: vi.fn(), institucionalNotRequested: vi.fn(), noticias: vi.fn() } as any;
      const controller = new CoreFeedController(mockService);
      let statusCode = 0;
      const req: any = { params: { symbol: 'AAPL' }, query: { expiration: 'INVALID_FORMAT' }, headers: {} };
      const res: any = { status: (c: number) => { statusCode = c; return { json: () => {} }; } };

      await controller.getFeeds(req, res);
      expect(statusCode).toBe(400);
    });

    it('responde estrictamente HTTP 200 si expiration viene con formato YYYY-MM-DD válido', async () => {
      const mockService = {
        fundamental: vi.fn().mockResolvedValue({ status: 'OK' }),
        institucionalNotRequested: vi.fn().mockReturnValue({ status: 'UNAVAILABLE' }),
        noticias: vi.fn().mockResolvedValue({ status: 'OK' }),
      } as any;
      const controller = new CoreFeedController(mockService);
      let statusCode = 0;
      const req: any = { params: { symbol: 'AAPL' }, query: { expiration: '2026-11-20' }, headers: {} };
      const res: any = { status: (c: number) => { statusCode = c; return { json: () => {} }; } };

      await controller.getFeeds(req, res);
      expect(statusCode).toBe(200);
      expect(mockService.noticias).toHaveBeenCalledWith('AAPL', '2026-11-20', expect.any(Object), expect.any(String));
    });

    it('REQ-MFU-01 negativa: ?contract=OCC sin expiration tiene cero llamada a optionVolumeHistory y devuelve OPTION_VOLUME_HISTORY=null', async () => {
      const mockService = {
        fundamental: vi.fn().mockResolvedValue({ status: 'OK' }),
        institucionalNotRequested: vi.fn().mockReturnValue({ status: 'UNAVAILABLE' }),
        noticias: vi.fn().mockResolvedValue({ status: 'OK' }),
        optionVolumeHistory: vi.fn().mockResolvedValue({ contract: 'AAPL260116C00150000', history: [] }),
      } as any;
      const controller = new CoreFeedController(mockService);
      let jsonBody: any = null;
      let statusCode = 0;
      const req: any = {
        params: { symbol: 'AAPL' },
        query: { contract: 'AAPL260116C00150000' }, // contract presente, pero SIN expiration
        headers: {},
      };
      const res: any = { status: (c: number) => { statusCode = c; return { json: (b: any) => { jsonBody = b; } }; } };

      await controller.getFeeds(req, res);
      expect(statusCode).toBe(200);
      expect(mockService.optionVolumeHistory).not.toHaveBeenCalled();
      expect(jsonBody?.data?.OPTION_VOLUME_HISTORY).toBeNull();
    });

    it('REQ-MFU-01 positiva: contract y expiration ambos presentes llaman a optionVolumeHistory y retornan el historial', async () => {
      const mockHistory = { contract: 'AAPL260116C00150000', history: [{ timestamp: '2026-01-16T20:00:00Z', volume: 150 }] };
      const mockService = {
        fundamental: vi.fn().mockResolvedValue({ status: 'OK' }),
        institucionalNotRequested: vi.fn().mockReturnValue({ status: 'UNAVAILABLE' }),
        noticias: vi.fn().mockResolvedValue({ status: 'OK' }),
        optionVolumeHistory: vi.fn().mockResolvedValue(mockHistory),
      } as any;
      const controller = new CoreFeedController(mockService);
      let jsonBody: any = null;
      let statusCode = 0;
      const req: any = {
        params: { symbol: 'AAPL' },
        query: { contract: 'AAPL260116C00150000', expiration: '2026-01-16' }, // ambos presentes
        headers: {},
      };
      const res: any = { status: (c: number) => { statusCode = c; return { json: (b: any) => { jsonBody = b; } }; } };

      await controller.getFeeds(req, res);
      expect(statusCode).toBe(200);
      expect(mockService.optionVolumeHistory).toHaveBeenCalledWith('AAPL260116C00150000', expect.any(String), expect.any(String));
      expect(jsonBody?.data?.OPTION_VOLUME_HISTORY).toEqual(mockHistory);
    });
  });

  // --------------------------------------------------------------------------
  // H2: Modo 1 y Modo 2 consumen feeds generales aun sin contrato
  // --------------------------------------------------------------------------
  describe('H2: Modo 1 y Modo 2 solicitan feeds generales para el subyacente sin contrato', () => {
    it('Modo 1 scanEngine invoca loadSupplementary con contract=null cuando FUNDAMENTAL está activo', async () => {
      const bundle: MarketBundle = {
        symbol: 'MSFT',
        fetchedAt: '2026-11-18T00:00:00.000Z',
        spot: { price: 420, source: 'ALPACA_SPOT', observedAt: '2026-11-18T00:00:00.000Z' },
        candles: {
          timeframe: '1Day',
          bars: Array.from({ length: 30 }, (_, i) => ({
            timestamp: `2026-10-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
            open: 400 + i, high: 405 + i, low: 398 + i, close: 402 + i, volume: 1000000,
          })),
        },
        chain: [], // Sin contratos de opciones
        chainSource: 'CHAIN',
      };

      const loadSupplementarySpy = vi.fn().mockResolvedValue({
        supplementary: {
          FUNDAMENTAL: { assets: 1000, liabilities: 400, netIncome: 200 },
        },
        observedAt: ['2026-11-18T00:00:00.000Z'],
      });

      const filters = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'COVERED_CALL' as const };
      const deps = {
        loadMarket: async () => bundle,
        provider: new LocalCoreEvaluationProvider(),
        loadSupplementary: loadSupplementarySpy,
        selection: { enabled: ['FUNDAMENTAL' as const, 'TECNICO' as const], weights: { FUNDAMENTAL: 1, TECNICO: 1 } },
        yieldToUi: async () => {},
      };

      await runStagedScan(['MSFT'], 'COVERED_CALL', filters, deps, () => {});

      expect(loadSupplementarySpy).toHaveBeenCalledWith('MSFT', null, 420);
    });

    it('Modo 2 consumidor real: sin contrato seleccionado entrega FUNDAMENTAL y degrada NOTICIAS a EXPIRATION_NOT_SPECIFIED', async () => {
      const provider = new LocalCoreEvaluationProvider();
      const mockFeeds = {
        FUNDAMENTAL: {
          status: 'OK' as const,
          source: 'SEC_EDGAR',
          observedAt: '2026-11-18T00:00:00.000Z',
          payload: {
            fundamentalInput: {
              source: 'SEC_EDGAR',
              observedAt: '2026-11-18T00:00:00.000Z',
              publishedAt: '2026-11-17T20:00:00.000Z',
              metrics: {
                eps: 5.5,
                revenueGrowthYoY: 0.12,
                debtToEquity: 0.8,
                operatingMargin: 0.25,
                currentRatio: 1.5,
                quickRatio: 1.2,
              },
            },
          },
        },
        INSTITUCIONAL: { status: 'UNAVAILABLE' as const, reasonCode: 'NOT_REQUESTED' as const, message: 'No solicitado' },
        NOTICIAS: {
          status: 'OK' as const,
          source: 'FINNHUB',
          observedAt: '2026-11-18T00:00:00.000Z',
          payload: {
            articles: [{ id: '1', headline: 'Apple Corporate News', source: 'FINNHUB', publishedAt: '2026-11-18T00:00:00.000Z', symbols: ['AAPL'] }],
            sources: [{ source: 'FINNHUB', status: 'OK', observedAt: '2026-11-18T00:00:00.000Z' }],
            earnings: { status: 'UNKNOWN', dates: [], source: 'NONE', observedAt: '2026-11-18T00:00:00.000Z', reason: 'EXPIRATION_NOT_SPECIFIED' },
          },
        },
        OPTION_VOLUME_HISTORY: null,
        parameters: { lookbackHours: 72, freshnessLimitSeconds: 86400 },
      };

      const { supplementary, feedDiagnostics } = supplementaryFromFeeds(mockFeeds, undefined);
      const evalAt = '2026-11-18T00:00:00.000Z';

      const results = await provider.evaluate({
        symbol: 'AAPL',
        strategy: 'COVERED_CALL',
        asOf: evalAt,
        evaluatedAt: evalAt,
        option: null, // Sin opción seleccionada
        spot: { price: 215, source: 'ALPACA_SPOT', observedAt: '2026-11-17T21:00:00.000Z' },
        candles: {
          timeframe: '1Day',
          source: 'ALPACA',
          asOf: evalAt,
          bars: Array.from({ length: 20 }, (_, i) => {
            const day = String(i + 1).padStart(2, '0');
            const iso = `2026-10-${day}T20:00:00.000Z`;
            return {
              timestamp: iso,
              time: Math.floor(Date.parse(iso) / 1000),
              open: 200 + i, high: 205 + i, low: 198 + i, close: 202 + i, volume: 1000000,
              closedAt: iso,
            };
          }).concat(
            Array.from({ length: 17 }, (_, i) => {
              const day = String(i + 1).padStart(2, '0');
              const iso = `2026-11-${day}T20:00:00.000Z`;
              return {
                timestamp: iso,
                time: Math.floor(Date.parse(iso) / 1000),
                open: 210 + i, high: 215 + i, low: 208 + i, close: 212 + i, volume: 1000000,
                closedAt: iso,
              };
            })
          ),
        },
        supplementary,
        feedDiagnostics,
        only: ['FUNDAMENTAL', 'NOTICIAS', 'TECNICO'],
      });

      expect(results).toHaveLength(3);
      const fund = results.find((r) => r.coreId === 'FUNDAMENTAL')!;
      const noti = results.find((r) => r.coreId === 'NOTICIAS')!;
      const tec = results.find((r) => r.coreId === 'TECNICO')!;

      expect(fund.status).toBe('PASS');
      expect(noti.status).toBe('UNAVAILABLE');
      expect(noti.explanation).toContain('EXPIRATION_NOT_SPECIFIED');
      expect(noti.confidence).toBe(0);
      expect(['PASS', 'FAIL']).toContain(tec.status);
      expect(tec.confidence).toBe(1);
    });
  });

  // --------------------------------------------------------------------------
  // H3: Modo 3 distingue transporte de omisión y confluencia ante falta de vencimiento
  // --------------------------------------------------------------------------
  describe('H3: Modo 3 real y regla EXPIRATION_NOT_SPECIFIED', () => {
    it('distingue feed no solicitado (NOT_PROVIDED) de fallo real de transporte (LOAD_ERROR)', () => {
      // Caso A: no solicitado / omisión deliberada
      const unrequested = supplementaryFromFeeds(null, undefined);
      expect(unrequested.feedDiagnostics.FUNDAMENTAL?.status).toBe('NOT_PROVIDED');
      expect(unrequested.feedDiagnostics.FUNDAMENTAL?.message).not.toContain('Error de transporte');

      // Caso B: fallo real de red (offline / 500)
      const networkError = new Error('Failed to fetch');
      const failed = supplementaryFromFeeds(null, networkError);
      expect(failed.feedDiagnostics.FUNDAMENTAL?.status).toBe('LOAD_ERROR');
      expect(failed.feedDiagnostics.FUNDAMENTAL?.message).toBe('Error de transporte/carga: Failed to fetch');
    });

    it('adaptador feedAdapter (unitario): discrimina omisión voluntaria frente a fallo de red sin emitir "Error ... null"', () => {
      // Simula el flujo de captura de error en el adaptador de feeds
      let feedError: unknown = undefined;
      let feeds: any = null;

      // Escenario 1: omisión voluntaria
      const outcome1 = supplementaryFromFeeds(feeds, feedError);
      expect(outcome1.feedDiagnostics.FUNDAMENTAL?.status).toBe('NOT_PROVIDED');
      expect(outcome1.feedDiagnostics.FUNDAMENTAL?.message).not.toContain('Error de transporte');

      // Escenario 2: fallo de red capturado
      try {
        throw new Error('503 Service Unavailable');
      } catch (e: unknown) {
        feedError = e;
        feeds = null;
      }
      const outcome2 = supplementaryFromFeeds(feeds, feedError);
      expect(outcome2.feedDiagnostics.FUNDAMENTAL?.status).toBe('LOAD_ERROR');
      expect(outcome2.feedDiagnostics.FUNDAMENTAL?.message).toBe('Error de transporte/carga: 503 Service Unavailable');
    });

    it('coreProvider evalúa NOTICIAS sin contrato degradando a EXPIRATION_NOT_SPECIFIED sin romper schema', async () => {
      const provider = new LocalCoreEvaluationProvider();
      const results = await provider.evaluate({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-18T00:00:00.000Z',
        evaluatedAt: '2026-11-18T00:00:00.000Z',
        option: null, // Sin opción seleccionada
        supplementary: {
          NOTICIAS: {
            articles: [{ id: '1', headline: 'Apple News', source: 'FINNHUB', symbols: ['AAPL'], publishedAt: '2026-11-17T20:00:00.000Z' }],
            sources: [{ source: 'FINNHUB', status: 'OK', observedAt: '2026-11-18T00:00:00.000Z' }],
            earnings: { status: 'UNKNOWN', dates: [], source: 'NONE', observedAt: '2026-11-18T00:00:00.000Z', reason: 'EXPIRATION_NOT_SPECIFIED' },
          },
        },
        only: ['NOTICIAS'],
      });

      expect(results).toHaveLength(1);
      const res = results[0]!;
      expect(res.coreId).toBe('NOTICIAS');
      expect(res.status).toBe('UNAVAILABLE');
      expect(res.explanation).toContain('EXPIRATION_NOT_SPECIFIED');
      expect(res.confidence).toBe(0);
    });
  });

  // --------------------------------------------------------------------------
  // H5: Modo 1 solo TECNICO en CSP y selecciones mixtas/vacías
  // --------------------------------------------------------------------------
  describe('H5: Modo 1 solo TECNICO en CSP preserva activo con contract=null y rótulo sin contrato evaluable', () => {
    it('selectionRequiresOption devuelve false cuando únicamente TECNICO está activo en CSP', () => {
      expect(selectionRequiresOption(['TECNICO'], 'CASH_SECURED_PUT')).toBe(false);
    });

    it('runStagedScan preserva el activo con contract=null y diagnóstico técnico si falta cadena de opciones en CSP solo TECNICO', async () => {
      const bundle: MarketBundle = {
        symbol: 'AAPL',
        fetchedAt: '2026-11-18T00:00:00.000Z',
        spot: { price: 210, source: 'ALPACA_SPOT', observedAt: '2026-11-18T00:00:00.000Z' },
        candles: {
          timeframe: '1Day',
          source: 'ALPACA',
          asOf: '2026-11-18T00:00:00.000Z',
          bars: Array.from({ length: 20 }, (_, i) => {
            const day = String(i + 1).padStart(2, '0');
            const iso = `2026-10-${day}T20:00:00.000Z`;
            return {
              timestamp: iso,
              time: Math.floor(Date.parse(iso) / 1000),
              open: 200 + i, high: 205 + i, low: 198 + i, close: 202 + i, volume: 1000000,
              closedAt: iso,
            };
          }).concat(
            Array.from({ length: 17 }, (_, i) => {
              const day = String(i + 1).padStart(2, '0');
              const iso = `2026-11-${day}T20:00:00.000Z`;
              return {
                timestamp: iso,
                time: Math.floor(Date.parse(iso) / 1000),
                open: 210 + i, high: 215 + i, low: 208 + i, close: 212 + i, volume: 1000000,
                closedAt: iso,
              };
            })
          ),
        },
        chain: [], // Sin cadena de opciones
        chainSource: 'CHAIN',
      };

      const filters = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'CASH_SECURED_PUT' as const };
      const deps = {
        loadMarket: async () => bundle,
        provider: new LocalCoreEvaluationProvider(),
        selection: { enabled: ['TECNICO' as const], weights: { TECNICO: 1 } },
        yieldToUi: async () => {},
      };

      const out = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', filters, deps, () => {});

      expect(out.skipped).toHaveLength(0);
      expect(out.opportunities).toHaveLength(1);
      const opp = out.opportunities[0]!;
      expect(opp.symbol).toBe('AAPL');
      expect(opp.contract).toBeNull();
      // Condición 2: no representar rendimiento como 0 ni tratar como orden operable
      expect(opp.rocAnnualizedPct).toBeNull();
      expect(opp.premium).toBeNull();
      expect(opp.strike).toBeNull();
      expect(opp.confluenceLabel).toBe('Sin contrato evaluable');
      expect(opp.results.some((r) => r.coreId === 'TECNICO')).toBe(true);
    });

    it('E2E selección mixta sin cadena: preserva diagnóstico no contractual de subyacente y marca cores de opción como UNAVAILABLE con contract=null', async () => {
      const bundle: MarketBundle = {
        symbol: 'AAPL',
        fetchedAt: '2026-11-18T00:00:00.000Z',
        spot: { price: 210, source: 'ALPACA_SPOT', observedAt: '2026-11-18T00:00:00.000Z' },
        candles: {
          timeframe: '1Day',
          source: 'ALPACA',
          asOf: '2026-11-18T00:00:00.000Z',
          bars: Array.from({ length: 20 }, (_, i) => {
            const day = String(i + 1).padStart(2, '0');
            const iso = `2026-10-${day}T20:00:00.000Z`;
            return {
              timestamp: iso,
              time: Math.floor(Date.parse(iso) / 1000),
              open: 200 + i, high: 205 + i, low: 198 + i, close: 202 + i, volume: 1000000,
              closedAt: iso,
            };
          }).concat(
            Array.from({ length: 17 }, (_, i) => {
              const day = String(i + 1).padStart(2, '0');
              const iso = `2026-11-${day}T20:00:00.000Z`;
              return {
                timestamp: iso,
                time: Math.floor(Date.parse(iso) / 1000),
                open: 210 + i, high: 215 + i, low: 208 + i, close: 212 + i, volume: 1000000,
                closedAt: iso,
              };
            })
          ),
        },
        chain: [], // Sin cadena de opciones
        chainSource: 'CHAIN',
      };

      const filters = { minAnnualizedPct: 15, minConfluencePct: 0, strategy: 'CASH_SECURED_PUT' as const };
      const deps = {
        loadMarket: async () => bundle,
        provider: new LocalCoreEvaluationProvider(),
        selection: { enabled: ['TECNICO' as const, 'INSTITUCIONAL' as const], weights: { TECNICO: 1, INSTITUCIONAL: 1 } },
        yieldToUi: async () => {},
      };

      const out = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', filters, deps, () => {});

      // El activo NO es descartado a skipped: se preserva en opportunities
      expect(out.skipped).toHaveLength(0);
      expect(out.opportunities).toHaveLength(1);
      const opp = out.opportunities[0]!;
      expect(opp.symbol).toBe('AAPL');
      expect(opp.contract).toBeNull();
      // Métricas de derivados son null, no 0 ni orden operable
      expect(opp.rocAnnualizedPct).toBeNull();
      expect(opp.premium).toBeNull();
      expect(opp.strike).toBeNull();
      expect(opp.confluenceLabel).toBe('Sin contrato evaluable');

      // TECNICO se evaluó de forma autónoma preservando su diagnóstico
      const tecResult = opp.results.find((r) => r.coreId === 'TECNICO');
      expect(tecResult).toBeDefined();
      expect(tecResult!.coreId).toBe('TECNICO');

      // INSTITUCIONAL queda degradado a UNAVAILABLE por falta de contrato
      const instResult = opp.results.find((r) => r.coreId === 'INSTITUCIONAL');
      expect(instResult).toBeDefined();
      expect(instResult!.status).toBe('UNAVAILABLE');
    });

    it('E2E selección mixta FUNDAMENTAL + ESTRATEGIA_PROPIA sin cadena: FUNDAMENTAL evalúa PASS y ESTRATEGIA_PROPIA es UNAVAILABLE', async () => {
      const bundle: MarketBundle = {
        symbol: 'MSFT',
        fetchedAt: '2026-11-18T00:00:00.000Z',
        spot: { price: 420, source: 'ALPACA_SPOT', observedAt: '2026-11-18T00:00:00.000Z' },
        candles: { timeframe: '1Day', source: 'ALPACA', asOf: '2026-11-18T00:00:00.000Z', bars: [] },
        chain: [],
        chainSource: 'CHAIN',
      };

      const filters = { minAnnualizedPct: 15, minConfluencePct: 0, strategy: 'CASH_SECURED_PUT' as const };
      const deps = {
        loadMarket: async () => bundle,
        provider: new LocalCoreEvaluationProvider(),
        loadSupplementary: async () => ({
          supplementary: {
            FUNDAMENTAL: {
              fundamentalInput: {
                source: 'SEC_EDGAR',
                observedAt: '2026-11-18T00:00:00.000Z',
                publishedAt: '2026-11-17T20:00:00.000Z',
                metrics: { eps: 5.5, revenueGrowthYoY: 0.12, debtToEquity: 0.8, operatingMargin: 0.25, currentRatio: 1.5, quickRatio: 1.2 },
              },
            },
          },
          observedAt: ['2026-11-18T00:00:00.000Z'],
        }),
        selection: { enabled: ['FUNDAMENTAL' as const, 'ESTRATEGIA_PROPIA' as const], weights: { FUNDAMENTAL: 1, ESTRATEGIA_PROPIA: 1 } },
        yieldToUi: async () => {},
      };

      const out = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', filters, deps, () => {});

      expect(out.skipped).toHaveLength(0);
      expect(out.opportunities).toHaveLength(1);
      const opp = out.opportunities[0]!;
      expect(opp.symbol).toBe('MSFT');
      expect(opp.contract).toBeNull();
      expect(opp.confluenceLabel).toBe('Sin contrato evaluable');

      const fundResult = opp.results.find((r) => r.coreId === 'FUNDAMENTAL');
      expect(fundResult).toBeDefined();
      expect(fundResult!.status).toBe('PASS');

      const stratResult = opp.results.find((r) => r.coreId === 'ESTRATEGIA_PROPIA');
      expect(stratResult).toBeDefined();
      expect(stratResult!.status).toBe('UNAVAILABLE');
    });

    it('valida selecciones en selectionRequiresOption para CSP: mixtas con subyacente no requieren opción obligatoria', () => {
      // 1. Subyacente puro (TECNICO, INDICADORES): no requiere opción
      expect(selectionRequiresOption(['TECNICO'], 'CASH_SECURED_PUT')).toBe(false);
      expect(selectionRequiresOption(['TECNICO', 'INDICADORES'], 'CASH_SECURED_PUT')).toBe(false);

      // 2. Mixtas con subyacente: el core no contractual puede evaluar de forma independiente
      expect(selectionRequiresOption(['TECNICO', 'ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(false);
      expect(selectionRequiresOption(['TECNICO', 'INSTITUCIONAL'], 'CASH_SECURED_PUT')).toBe(false);
      expect(selectionRequiresOption(['FUNDAMENTAL', 'ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(false);

      // 3. Exclusivas de opciones (todos los cores activos exigen contrato): sí requieren opción
      expect(selectionRequiresOption(['ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(true);
      expect(selectionRequiresOption(['INSTITUCIONAL'], 'CASH_SECURED_PUT')).toBe(true);
      expect(selectionRequiresOption(['ESTRATEGIA_PROPIA', 'INSTITUCIONAL'], 'CASH_SECURED_PUT')).toBe(true);

      // 4. Selección vacía: conserva la semántica explícita del escáner de derivados (requiere contrato)
      expect(selectionRequiresOption([], 'CASH_SECURED_PUT')).toBe(true);
    });

    // ------------------------------------------------------------------------
    // W-1 Regresión: independencia de cores de subyacente ante proveedor caído
    // ------------------------------------------------------------------------
    describe('W-1 Regresión: independencia de subyacente ante proveedor de cadena no disponible (chainUnavailable)', () => {
      const candleData = (len = 35) => {
        const endMs = Date.parse('2026-11-17T16:00:00.000Z');
        return {
          timeframe: '1Day' as const,
          source: 'ALPACA',
          asOf: '2026-11-18T00:00:00.000Z',
          bars: Array.from({ length: len }, (_, i) => {
            const startMs = endMs - (len - 1 - i) * 86_400_000;
            const iso = new Date(startMs).toISOString();
            const closedAt = new Date(startMs + 4 * 3_600_000).toISOString();
            return {
              timestamp: iso,
              time: Math.floor(startMs / 1000),
              open: 200 + (i % 5),
              high: 205 + (i % 5),
              low: 195 + (i % 5),
              close: 202 + (i % 5),
              volume: 1000000,
              closedAt,
            };
          }),
        };
      };

      const unavailableBundle = (symbol = 'AAPL'): MarketBundle => ({
        symbol,
        fetchedAt: '2026-11-18T00:00:00.000Z',
        spot: { price: 215, source: 'ALPACA_SPOT', observedAt: '2026-11-18T00:00:00.000Z' },
        candles: candleData(),
        chain: [],
        chainSource: null,
        chainCoverage: null,
        chainUnavailable: {
          reasonCode: 'PROVIDER_QUOTA_EXHAUSTED',
          provider: 'ALPACA',
          retryAt: '2026-11-18T02:00:00.000Z',
          message: 'cuota agotada de Alpaca',
        },
        errors: ['Cadena de opciones no disponible (PROVIDER_QUOTA_EXHAUSTED): cuota agotada de Alpaca'],
      });

      const emptyValidBundle = (symbol = 'AAPL'): MarketBundle => ({
        symbol,
        fetchedAt: '2026-11-18T00:00:00.000Z',
        spot: { price: 215, source: 'ALPACA_SPOT', observedAt: '2026-11-18T00:00:00.000Z' },
        candles: candleData(),
        chain: [],
        chainSource: 'CHAIN',
        chainCoverage: {
          status: 'COMPLETE',
          provider: 'ALPACA',
          expirationFrom: '2026-12-09',
          expirationTo: '2026-12-26',
          contractsReceived: 0,
          withoutQuote: 0,
          withoutGreeks: 0,
          unpaired: 0,
        },
        chainUnavailable: null,
      });

      it('Caso 1: selecciones solo de subyacente (TECNICO, INDICADORES, FUNDAMENTAL) NO se omiten ante chainUnavailable', async () => {
        const bundle = unavailableBundle('AAPL');
        const filters = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'COVERED_CALL' as const };

        // 1.1 TECNICO en CC
        const depsTec = {
          loadMarket: async () => bundle,
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['TECNICO' as const], weights: { TECNICO: 1 } },
          now: () => '2026-11-18T00:00:00.000Z',
          asOf: '2026-11-18T00:00:00.000Z',
          yieldToUi: async () => {},
        };
        const outTec = await runStagedScan(['AAPL'], 'COVERED_CALL', filters, depsTec, () => {});
        expect(outTec.skipped).toHaveLength(0);
        expect(outTec.opportunities).toHaveLength(1);
        const oppTec = outTec.opportunities[0]!;
        expect(oppTec.contract).toBeNull();
        expect(oppTec.rocAnnualizedPct).toBeNull();
        expect(oppTec.confluenceLabel).toBe('Sin contrato evaluable');
        const rTec = oppTec.results.find((r) => r.coreId === 'TECNICO');
        expect(rTec).toBeDefined();
        expect(rTec!.coreId).toBe('TECNICO');

        // 1.2 INDICADORES en CSP
        const depsInd = {
          loadMarket: async () => bundle,
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['INDICADORES' as const], weights: { INDICADORES: 1 } },
          now: () => '2026-11-18T00:00:00.000Z',
          asOf: '2026-11-18T00:00:00.000Z',
          yieldToUi: async () => {},
        };
        const outInd = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...filters, strategy: 'CASH_SECURED_PUT' }, depsInd, () => {});
        expect(outInd.skipped).toHaveLength(0);
        expect(outInd.opportunities).toHaveLength(1);
        expect(outInd.opportunities[0]!.contract).toBeNull();
        expect(outInd.opportunities[0]!.confluenceLabel).toBe('Sin contrato evaluable');

        // 1.3 FUNDAMENTAL en CSP con supplementary
        const depsFund = {
          loadMarket: async () => bundle,
          provider: new LocalCoreEvaluationProvider(),
          now: () => '2026-11-18T00:00:00.000Z',
          asOf: '2026-11-18T00:00:00.000Z',
          loadSupplementary: async () => ({
            supplementary: {
              FUNDAMENTAL: {
                fundamentalInput: {
                  source: 'SEC_EDGAR',
                  observedAt: '2026-11-18T00:00:00.000Z',
                  publishedAt: '2026-11-17T20:00:00.000Z',
                  metrics: { eps: 6.0, revenueGrowthYoY: 0.1, debtToEquity: 1.1, operatingMargin: 0.3, currentRatio: 1.4, quickRatio: 1.1 },
                },
              },
            },
            observedAt: ['2026-11-18T00:00:00.000Z'],
          }),
          selection: { enabled: ['FUNDAMENTAL' as const], weights: { FUNDAMENTAL: 1 } },
          yieldToUi: async () => {},
        };
        const outFund = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...filters, strategy: 'CASH_SECURED_PUT' }, depsFund, () => {});
        expect(outFund.skipped).toHaveLength(0);
        expect(outFund.opportunities).toHaveLength(1);
        expect(outFund.opportunities[0]!.contract).toBeNull();
        expect(outFund.opportunities[0]!.confluenceLabel).toBe('Sin contrato evaluable');
        const rFund = outFund.opportunities[0]!.results.find((r) => r.coreId === 'FUNDAMENTAL');
        expect(rFund).toBeDefined();
        expect(rFund!.status).toBe('PASS');
      });

      it('Caso 2: selecciones puras de derivados o selección completa (7 cores) se OMITEN ante chainUnavailable (fail-closed)', async () => {
        const bundle = unavailableBundle('AAPL');
        const filters = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'CASH_SECURED_PUT' as const };

        // 2.1 ESTRATEGIA_PROPIA (requiere opción pura)
        const depsStrat = {
          loadMarket: async () => bundle,
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['ESTRATEGIA_PROPIA' as const], weights: { ESTRATEGIA_PROPIA: 1 } },
          yieldToUi: async () => {},
        };
        const outStrat = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', filters, depsStrat, () => {});
        expect(outStrat.opportunities).toHaveLength(0);
        expect(outStrat.skipped).toHaveLength(1);
        expect(outStrat.skipped[0]!.symbol).toBe('AAPL');
        expect(outStrat.skipped[0]!.reason).toContain('Sin candidato; búsqueda no exhaustiva');
        expect(outStrat.skipped[0]!.reason).toContain('cuota agotada de Alpaca');

        // 2.2 INSTITUCIONAL (requiere opción pura)
        const depsInst = {
          loadMarket: async () => bundle,
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['INSTITUCIONAL' as const], weights: { INSTITUCIONAL: 1 } },
          yieldToUi: async () => {},
        };
        const outInst = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', filters, depsInst, () => {});
        expect(outInst.opportunities).toHaveLength(0);
        expect(outInst.skipped).toHaveLength(1);
        expect(outInst.skipped[0]!.reason).toContain('Sin candidato; búsqueda no exhaustiva');

        // 2.3 Selección completa por defecto (7 cores)
        const depsAll = {
          loadMarket: async () => bundle,
          provider: new LocalCoreEvaluationProvider(),
          yieldToUi: async () => {},
        };
        const outAll = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', filters, depsAll, () => {});
        expect(outAll.opportunities).toHaveLength(0);
        expect(outAll.skipped).toHaveLength(1);
        expect(outAll.skipped[0]!.reason).toContain('Sin candidato; búsqueda no exhaustiva');
      });

      it('Caso 3 [W-2]: selecciones mixtas preservan fila diagnóstica con contract: null y cores de opciones degradados a UNAVAILABLE / DEPENDENCY_UNAVAILABLE', async () => {
        const unavailable = unavailableBundle('AAPL');
        const empty = emptyValidBundle('AAPL');
        const filtersCC = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'COVERED_CALL' as const };
        const filtersCSP = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'CASH_SECURED_PUT' as const };

        // 3.1 Mezcla 1 en COVERED_CALL: TECNICO + ESTRATEGIA_PROPIA
        const depsMix1 = {
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['TECNICO' as const, 'ESTRATEGIA_PROPIA' as const], weights: { TECNICO: 1, ESTRATEGIA_PROPIA: 1 } },
          now: () => '2026-11-18T00:00:00.000Z',
          asOf: '2026-11-18T00:00:00.000Z',
          yieldToUi: async () => {},
        };

        // Con cadena no disponible (chainUnavailable)
        const outMix1Down = await runStagedScan(['AAPL'], 'COVERED_CALL', filtersCC, { ...depsMix1, loadMarket: async () => unavailable }, () => {});
        expect(outMix1Down.skipped).toHaveLength(0);
        expect(outMix1Down.opportunities).toHaveLength(1);
        const opp1Down = outMix1Down.opportunities[0]!;
        expect(opp1Down.contract).toBeNull();
        expect(opp1Down.strike).toBeNull();
        expect(opp1Down.premium).toBeNull();
        expect(opp1Down.rocAnnualizedPct).toBeNull();
        expect(opp1Down.delta).toBeNull();
        expect(opp1Down.iv).toBeNull();
        expect(opp1Down.confluenceLabel).toBe('Sin contrato evaluable');
        expect(opp1Down.finalist).toBe(false);
        expect(opp1Down.monteCarloStatus).toBe('NOT_RUN');

        const rTec1 = opp1Down.results.find((r) => r.coreId === 'TECNICO');
        expect(rTec1).toBeDefined();
        // TECNICO en CC evalúa velas del subyacente de forma autónoma
        expect(['PASS', 'FAIL']).toContain(rTec1!.status);

        const rStrat1 = opp1Down.results.find((r) => r.coreId === 'ESTRATEGIA_PROPIA');
        expect(rStrat1).toBeDefined();
        expect(rStrat1!.status).toBe('UNAVAILABLE');
        expect(rStrat1!.explanation).toContain('Cadena de opciones no disponible');
        expect(rStrat1!.explanation).toContain('DEPENDENCY_UNAVAILABLE');

        // Con cadena vacía válida (contraste de simetría diagnóstica)
        const outMix1Empty = await runStagedScan(['AAPL'], 'COVERED_CALL', filtersCC, { ...depsMix1, loadMarket: async () => empty }, () => {});
        expect(outMix1Empty.skipped).toHaveLength(0);
        expect(outMix1Empty.opportunities).toHaveLength(1);
        expect(outMix1Empty.opportunities[0]!.contract).toBeNull();
        const rStrat1Empty = outMix1Empty.opportunities[0]!.results.find((r) => r.coreId === 'ESTRATEGIA_PROPIA');
        expect(rStrat1Empty!.status).toBe('UNAVAILABLE');

        // 3.2 Mezcla 2 en COVERED_CALL: TECNICO + INSTITUCIONAL + MONTE_CARLO
        const depsMix2 = {
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['TECNICO' as const, 'INSTITUCIONAL' as const, 'MONTE_CARLO' as const], weights: { TECNICO: 1, INSTITUCIONAL: 1, MONTE_CARLO: 1 } },
          now: () => '2026-11-18T00:00:00.000Z',
          asOf: '2026-11-18T00:00:00.000Z',
          yieldToUi: async () => {},
        };

        const outMix2Down = await runStagedScan(['AAPL'], 'COVERED_CALL', filtersCC, { ...depsMix2, loadMarket: async () => unavailable }, () => {});
        expect(outMix2Down.skipped).toHaveLength(0);
        expect(outMix2Down.opportunities).toHaveLength(1);
        const opp2Down = outMix2Down.opportunities[0]!;
        expect(opp2Down.contract).toBeNull();
        expect(opp2Down.finalist).toBe(false);
        expect(opp2Down.monteCarloStatus).toBe('NOT_RUN');
        expect(outMix2Down.monteCarloRuns).toBe(0);

        const rInst2 = opp2Down.results.find((r) => r.coreId === 'INSTITUCIONAL');
        expect(rInst2).toBeDefined();
        expect(rInst2!.status).toBe('UNAVAILABLE');
        expect(rInst2!.explanation).toContain('Cadena de opciones no disponible');
        expect(rInst2!.explanation).toContain('DEPENDENCY_UNAVAILABLE');

        // Con cadena vacía válida (contraste)
        const outMix2Empty = await runStagedScan(['AAPL'], 'COVERED_CALL', filtersCC, { ...depsMix2, loadMarket: async () => empty }, () => {});
        expect(outMix2Empty.skipped).toHaveLength(0);
        expect(outMix2Empty.opportunities).toHaveLength(1);
        expect(outMix2Empty.opportunities[0]!.contract).toBeNull();

        // 3.3 Control CSP: TECNICO + ESTRATEGIA_PROPIA en CASH_SECURED_PUT ante chainUnavailable
        // TECNICO en CSP sin contrato falla cerrado a UNAVAILABLE de forma autónoma (SUGGESTION-2, sin falso PASS)
        const outCspDown = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', filtersCSP, { ...depsMix1, loadMarket: async () => unavailable }, () => {});
        expect(outCspDown.skipped).toHaveLength(0);
        expect(outCspDown.opportunities).toHaveLength(1);
        const oppCsp = outCspDown.opportunities[0]!;
        expect(oppCsp.contract).toBeNull();
        const rTecCsp = oppCsp.results.find((r) => r.coreId === 'TECNICO');
        expect(rTecCsp).toBeDefined();
        expect(rTecCsp!.status).toBe('UNAVAILABLE');
        const rStratCsp = oppCsp.results.find((r) => r.coreId === 'ESTRATEGIA_PROPIA');
        expect(rStratCsp).toBeDefined();
        expect(rStratCsp!.status).toBe('UNAVAILABLE');
      });

      it('Caso 4: contraste explícito entre "cadena vacía válida" vs "proveedor de cadena caído"', async () => {
        const emptyBundle = emptyValidBundle('MSFT');
        const downBundle = unavailableBundle('MSFT');
        const filters = { minAnnualizedPct: 0, minConfluencePct: 0, strategy: 'CASH_SECURED_PUT' as const };

        // 4.1 Subyacente puro (TECNICO): pasa en AMBOS escenarios con contract=null
        const depsTec = {
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['TECNICO' as const], weights: { TECNICO: 1 } },
          now: () => '2026-11-18T00:00:00.000Z',
          asOf: '2026-11-18T00:00:00.000Z',
          yieldToUi: async () => {},
        };
        const outTecEmpty = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', filters, { ...depsTec, loadMarket: async () => emptyBundle }, () => {});
        const outTecDown = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', filters, { ...depsTec, loadMarket: async () => downBundle }, () => {});
        expect(outTecEmpty.opportunities).toHaveLength(1);
        expect(outTecDown.opportunities).toHaveLength(1);
        expect(outTecEmpty.opportunities[0]!.contract).toBeNull();
        expect(outTecDown.opportunities[0]!.contract).toBeNull();

        // 4.2 Opción pura (ESTRATEGIA_PROPIA): en cadena vacía se omite por falta de contrato; con proveedor caído se omite por búsqueda no exhaustiva
        const depsStrat = {
          provider: new LocalCoreEvaluationProvider(),
          selection: { enabled: ['ESTRATEGIA_PROPIA' as const], weights: { ESTRATEGIA_PROPIA: 1 } },
          yieldToUi: async () => {},
        };
        const outStratEmpty = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', filters, { ...depsStrat, loadMarket: async () => emptyBundle }, () => {});
        const outStratDown = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', filters, { ...depsStrat, loadMarket: async () => downBundle }, () => {});
        expect(outStratEmpty.opportunities).toHaveLength(0);
        expect(outStratEmpty.skipped[0]!.reason).toContain('Sin contrato en 30–45 DTE');
        expect(outStratDown.opportunities).toHaveLength(0);
        expect(outStratDown.skipped[0]!.reason).toContain('Sin candidato; búsqueda no exhaustiva');
      });

      it('Caso 5: semántica estricta de selectionFailsClosedOnUnavailableChain vs selectionRequiresOption vs selectionContainsOption', () => {
        // selectionContainsOption: true si al menos un core exige opción (o vacía)
        expect(selectionContainsOption(['TECNICO'], 'CASH_SECURED_PUT')).toBe(false);
        expect(selectionContainsOption(['INDICADORES'], 'CASH_SECURED_PUT')).toBe(false);
        expect(selectionContainsOption(['FUNDAMENTAL'], 'CASH_SECURED_PUT')).toBe(false);
        expect(selectionContainsOption(['TECNICO', 'INDICADORES', 'FUNDAMENTAL'], 'CASH_SECURED_PUT')).toBe(false);
        expect(selectionContainsOption(['ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(true);
        expect(selectionContainsOption(['INSTITUCIONAL'], 'CASH_SECURED_PUT')).toBe(true);
        expect(selectionContainsOption(['TECNICO', 'ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(true);
        expect(selectionContainsOption([], 'CASH_SECURED_PUT')).toBe(true);

        // selectionRequiresOption: true solo si TODOS los cores habilitados exigen opción (o vacía)
        expect(selectionRequiresOption(['TECNICO'], 'CASH_SECURED_PUT')).toBe(false);
        expect(selectionRequiresOption(['TECNICO', 'ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(false);
        expect(selectionRequiresOption(['ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(true);
        expect(selectionRequiresOption(['ESTRATEGIA_PROPIA', 'INSTITUCIONAL'], 'CASH_SECURED_PUT')).toBe(true);
        expect(selectionRequiresOption([], 'CASH_SECURED_PUT')).toBe(true);

        // selectionFailsClosedOnUnavailableChain: fail-closed solo para opciones puras o selección total (7 cores)
        // 1. Cores de subyacente puros -> false (no omitir, evaluar subyacente)
        expect(selectionFailsClosedOnUnavailableChain(['TECNICO'], 'COVERED_CALL')).toBe(false);
        expect(selectionFailsClosedOnUnavailableChain(['INDICADORES'], 'COVERED_CALL')).toBe(false);
        expect(selectionFailsClosedOnUnavailableChain(['FUNDAMENTAL'], 'COVERED_CALL')).toBe(false);
        expect(selectionFailsClosedOnUnavailableChain(['TECNICO', 'INDICADORES', 'FUNDAMENTAL'], 'COVERED_CALL')).toBe(false);

        // 2. Mezclas subyacente + derivados -> false (no omitir, preservar fila diagnóstica)
        expect(selectionFailsClosedOnUnavailableChain(['TECNICO', 'ESTRATEGIA_PROPIA'], 'COVERED_CALL')).toBe(false);
        expect(selectionFailsClosedOnUnavailableChain(['TECNICO', 'INSTITUCIONAL', 'MONTE_CARLO'], 'COVERED_CALL')).toBe(false);
        expect(selectionFailsClosedOnUnavailableChain(['INDICADORES', 'ESTRATEGIA_PROPIA'], 'CASH_SECURED_PUT')).toBe(false);

        // 3. Opciones puras -> true (fail-closed, omitir con búsqueda no exhaustiva)
        expect(selectionFailsClosedOnUnavailableChain(['ESTRATEGIA_PROPIA'], 'COVERED_CALL')).toBe(true);
        expect(selectionFailsClosedOnUnavailableChain(['INSTITUCIONAL'], 'COVERED_CALL')).toBe(true);
        expect(selectionFailsClosedOnUnavailableChain(['MONTE_CARLO'], 'COVERED_CALL')).toBe(true);
        expect(selectionFailsClosedOnUnavailableChain(['ESTRATEGIA_PROPIA', 'INSTITUCIONAL'], 'COVERED_CALL')).toBe(true);

        // 4. Selección total de 7 cores -> true (fail-closed por escaneo exhaustivo estándar)
        expect(selectionFailsClosedOnUnavailableChain([...CORE_IDS], 'COVERED_CALL')).toBe(true);
        expect(selectionFailsClosedOnUnavailableChain([...CORE_IDS], 'CASH_SECURED_PUT')).toBe(true);

        // 5. Selección vacía -> true (fail-closed)
        expect(selectionFailsClosedOnUnavailableChain([], 'COVERED_CALL')).toBe(true);
      });
    });
  });

  // --------------------------------------------------------------------------
  // Transparencia de Almacén y Proveedores: sin invención ante caídas externas
  // --------------------------------------------------------------------------
  describe('Contratos: Resolución por almacén y transparencia ante caídas externas', () => {
    it('resuelve credenciales del almacén seleccionado y reporta UNAVAILABLE sin inventar ante caída de SEC EDGAR', async () => {
      const mockPort = {
        resolve: vi.fn().mockImplementation(async (capability, datastore) => {
          if (datastore === 'POSTGRES_SUPABASE') {
            return { ok: true, providerCode: 'SEC_EDGAR', credentials: { contact: 'admin@firm.com' } };
          }
          return { ok: true, providerCode: 'SEC_EDGAR', credentials: { contact: 'mongo-admin@firm.com' } };
        }),
      };

      const mockAdapter = {
        getFundamentalMetrics: vi.fn().mockResolvedValue({
          ok: false,
          reason: 'PROVIDER_UNREACHABLE',
          message: 'SEC EDGAR server error 503',
        }),
      };

      const { CoreFeedService } = await import('../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js');
      const service = new CoreFeedService({
        providers: mockPort,
        secEdgarAdapter: mockAdapter as any,
      });

      // Prueba con POSTGRES_SUPABASE
      const resPostgres = await service.fundamental('AAPL', 'POSTGRES_SUPABASE');
      expect(mockPort.resolve).toHaveBeenCalledWith('FUNDAMENTALS', 'POSTGRES_SUPABASE');
      expect(resPostgres.status).toBe('UNAVAILABLE');
      expect(resPostgres.message).toContain('SEC EDGAR server error 503');
      expect(resPostgres).not.toHaveProperty('payload'); // Cero datos inventados

      // Prueba con MONGODB
      const resMongo = await service.fundamental('AAPL', 'MONGODB');
      expect(mockPort.resolve).toHaveBeenCalledWith('FUNDAMENTALS', 'MONGODB');
      expect(resMongo.status).toBe('UNAVAILABLE');
      expect(resMongo).not.toHaveProperty('payload');
    });
  });
});
