import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CandleSchema, CandlesRequestSchema, CandlesResponseSchema, normalizeAlpacaBar } from '@sixseven/contracts';
import { createDefaultV2Router } from '../../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { AlpacaCandleService } from '../../projects/rest-api/options_api/src/services/market/alpacaCandleService.js';
import {
  AlpacaOHLCVAdapter,
  isUsMarketOpen,
} from '../../projects/rest-api/options_api/src/adapters/market/alpaca/ohlcvAdapter.js';
import { MarketDataController } from '../../projects/rest-api/options_api/src/controllers/marketDataController.js';
import express from 'express';
import request from 'supertest';
import { createMarketDataRouter } from '../../projects/rest-api/options_api/src/routes/v2/marketDataRoutes.js';

describe('v2-c01-alpaca-ohlcv-market-data', () => {
  const sampleRawBar = {
    t: '2026-11-06T20:00:00Z',
    o: 224.5,
    h: 227.1,
    l: 223.8,
    c: 226.9,
    v: 45120300,
    vw: 225.8,
    n: 352100,
  };

  describe('Requirement [OHLCV-01]: Normalización de Velas OHLCV', () => {
    it('Scenario OHLCV-01-A: normaliza una barra válida de Alpaca convirtiendo timestamp y epoch seconds para Lightweight Charts', () => {
      const candle = normalizeAlpacaBar(sampleRawBar);

      expect(candle.open).toBe(224.5);
      expect(candle.high).toBe(227.1);
      expect(candle.low).toBe(223.8);
      expect(candle.close).toBe(226.9);
      expect(candle.volume).toBe(45120300);
      expect(candle.vwap).toBe(225.8);
      expect(candle.trades).toBe(352100);
      expect(candle.timestamp).toBe('2026-11-06T20:00:00.000Z');
      expect(candle.time).toBe(Math.floor(new Date('2026-11-06T20:00:00Z').getTime() / 1000));

      // Verificación estricta con Zod
      expect(CandleSchema.safeParse(candle).success).toBe(true);
    });

    it('Scenario OHLCV-01-B: rechaza barras con precios negativos o sin timestamp', () => {
      expect(() =>
        normalizeAlpacaBar({
          ...sampleRawBar,
          c: -5.0,
        }),
      ).toThrow();

      expect(() =>
        CandleSchema.parse({
          timestamp: 'not-a-date',
          time: 123456,
          open: 100,
          high: 105,
          low: 95,
          close: 102,
          volume: 1000,
        }),
      ).toThrow();
    });
  });

  describe('Requirement [OHLCV-02]: Política de Caché D05 en Memoria', () => {
    let mockFetch: any;
    let adapter: AlpacaOHLCVAdapter;

    beforeEach(() => {
      mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          bars: [sampleRawBar],
          symbol: 'AAPL',
        }),
      });

      adapter = new AlpacaOHLCVAdapter({
        apiKey: 'test-key',
        apiSecret: 'test-secret',
        fetcher: mockFetch,
        defaultTtlSeconds: 10,
      });
    });

    it('Scenario OHLCV-02-A: la primera solicitud consulta Alpaca (source = ALPACA) y la segunda es servida desde caché (source = CACHE)', async () => {
      const req = { symbol: 'AAPL', timeframe: '1Day' as const, limit: 100 };

      // Primer llamado: Miss -> Fetch a Alpaca
      const res1 = await adapter.getCandles(req);
      expect(res1.source).toBe('ALPACA');
      expect(res1.bars).toHaveLength(1);
      expect(res1.bars[0]?.close).toBe(226.9);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Segundo llamado: Hit -> Directo desde caché
      const res2 = await adapter.getCandles(req);
      expect(res2.source).toBe('CACHE');
      expect(res2.bars).toHaveLength(1);
      expect(res2.bars[0]?.close).toBe(226.9);
      // No debe haber llamado a fetch una segunda vez
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('genera claves de caché distintas para diferentes timeframes o símbolos', async () => {
      await adapter.getCandles({ symbol: 'AAPL', timeframe: '1Day' });
      await adapter.getCandles({ symbol: 'AAPL', timeframe: '1Hour' });
      await adapter.getCandles({ symbol: 'MSFT', timeframe: '1Day' });

      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(adapter.getCacheSize()).toBe(3);
    });

    it('permite limpiar la caché manualmente con clearCache', async () => {
      await adapter.getCandles({ symbol: 'AAPL', timeframe: '1Day' });
      expect(adapter.getCacheSize()).toBe(1);

      adapter.clearCache();
      expect(adapter.getCacheSize()).toBe(0);

      await adapter.getCandles({ symbol: 'AAPL', timeframe: '1Day' });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('lanza error con mensaje de rate limit cuando Alpaca retorna 429', async () => {
      const rateLimitFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'Too many requests',
      });

      const limitedAdapter = new AlpacaOHLCVAdapter({
        apiKey: 'test-key',
        apiSecret: 'test-secret',
        fetcher: rateLimitFetch,
      });

      await expect(limitedAdapter.getCandles({ symbol: 'AAPL', timeframe: '1Day' })).rejects.toThrow(
        'Alpaca rate limit exceeded (429)',
      );
    });
  });

  describe('Requirement [OHLCV-03]: Endpoint REST de Velas', () => {
    let app: express.Express;
    let mockAdapter: AlpacaOHLCVAdapter;

    beforeEach(() => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          bars: [sampleRawBar],
          symbol: 'AAPL',
        }),
      });

      mockAdapter = new AlpacaOHLCVAdapter({
        apiKey: 'test-key',
        apiSecret: 'test-secret',
        fetcher: mockFetch,
      });

      const controller = new MarketDataController(mockAdapter);

      app = express();
      app.use(express.json());
      app.use('/api/v2/market-data', createMarketDataRouter(controller));
    });

    it('Scenario OHLCV-03-A: GET /api/v2/market-data/candles?symbol=AAPL&timeframe=1Day responde 200 y listado de velas', async () => {
      const res = await request(app)
        .get('/api/v2/market-data/candles')
        .query({ symbol: 'AAPL', timeframe: '1Day', limit: 50 });

      expect(res.status).toBe(200);
      expect(res.body.symbol).toBe('AAPL');
      expect(res.body.timeframe).toBe('1Day');
      expect(res.body.bars).toHaveLength(1);
      expect(res.body.bars[0].close).toBe(226.9);
      expect(CandlesResponseSchema.safeParse(res.body).success).toBe(true);
    });

    it('responde 400 cuando se envía una petición sin símbolo', async () => {
      const res = await request(app).get('/api/v2/market-data/candles').query({ timeframe: '1Day' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('INVALID_QUERY_PARAMS');
    });
  });

  describe('Cierre riguroso C01', () => {
    const okFetch = () =>
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ bars: [sampleRawBar] }),
      });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    it('OHLCV-06-A: createDefaultV2Router() con BARS = ALPACA en el catálogo responde 200 en /api/v2/market-data/candles y no expone /execution', async () => {
      // Almacén simulado y explícito: catálogo de Supabase con ALPACA como proveedor activo de BARS. Sin red.
      const ALPACA_ID = '11111111-1111-4111-8111-000000000002';
      const fetchMock = vi.fn(async (url: string) => {
        const u = String(url);
        const body = u.includes('/rest/v1/f2a_market_data_providers')
          ? [{ id: ALPACA_ID, code: 'ALPACA', display_name: 'Alpaca', enabled: true, adapter_key: 'alpaca-adapter', capabilities: ['QUOTE', 'BARS'] }]
          : u.includes('/rest/v1/f2a_market_data_defaults')
            ? [{ capability: 'BARS', provider_id: ALPACA_ID }]
            : { bars: [sampleRawBar] };
        return { ok: true, status: 200, json: async () => body };
      });
      vi.stubGlobal('fetch', fetchMock);
      const app = express();
      app.use('/api/v2', createDefaultV2Router(parseConfiguration({
        ALPACA_API_KEY_ID: 'k', ALPACA_API_SECRET_KEY: 's',
        SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_ROLE_KEY',
      })));

      const res = await request(app).get('/api/v2/market-data/candles').query({ symbol: 'aapl' });
      expect(res.status).toBe(200);
      expect(res.body.symbol).toBe('AAPL');
      expect(res.body.bars).toHaveLength(1);
      // El catálogo se leyó antes de consultar al proveedor de velas.
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.findIndex((u) => u.includes('f2a_market_data_defaults'))).toBeGreaterThanOrEqual(0);
      expect(urls.findIndex((u) => u.includes('f2a_market_data_defaults'))).toBeLessThan(urls.findIndex((u) => u.includes('/bars')));
      expect((await request(app).post('/api/v2/execution/execute').send({})).status).toBe(404);
    });

    it('OHLCV-06-B: createDefaultV2Router() sin almacén configurado no sirve velas ni asume ALPACA', async () => {
      const fetchMock = okFetch();
      vi.stubGlobal('fetch', fetchMock);
      const app = express();
      app.use('/api/v2', createDefaultV2Router(parseConfiguration({ ALPACA_API_KEY_ID: 'k', ALPACA_API_SECRET_KEY: 's' })));

      const res = await request(app).get('/api/v2/market-data/candles').query({ symbol: 'aapl' });
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'STORE_UNAVAILABLE', provider: null });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('exige fechas ISO y rechaza start > end', () => {
      const ok = {
        symbol: 'AAPL',
        start: '2026-01-01T00:00:00Z',
        end: '2026-01-02T00:00:00Z',
      };
      expect(CandlesRequestSchema.safeParse(ok).success).toBe(true);
      expect(CandlesRequestSchema.safeParse({ ...ok, start: 'ayer' }).success).toBe(false);
      expect(CandlesRequestSchema.safeParse({ ...ok, start: ok.end, end: ok.start }).success).toBe(false);
      expect(CandlesRequestSchema.safeParse({ ...ok, end: ok.start }).success).toBe(true);
    });

    it('reintenta hasta 2 veces ante 503 y luego responde UNAVAILABLE sanitizado', async () => {
      const f = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => 'https://secret.internal/x',
      });
      const sleep = vi.fn().mockResolvedValue(undefined);
      const adapter = new AlpacaOHLCVAdapter({
        apiKey: 'k',
        apiSecret: 's',
        fetcher: f,
      });
      const service = new AlpacaCandleService(adapter, { sleep });

      const app = express();
      app.use('/api/v2/market-data', createMarketDataRouter(new MarketDataController(service)));
      const res = await request(app).get('/api/v2/market-data/candles').query({ symbol: 'AAPL' });

      expect(f).toHaveBeenCalledTimes(3);
      expect(sleep.mock.calls.map((c) => c[0])).toEqual([500, 1000]);
      expect(res.status).toBe(503);
      expect(res.body.status).toBe('UNAVAILABLE');
      expect(res.body.error).toBe('MARKET_DATA_UNAVAILABLE');
      expect(JSON.stringify(res.body)).not.toContain('secret.internal');
    });

    it('no reintenta credenciales faltantes ni errores de validación; sí errores de red', async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const noCreds = new AlpacaOHLCVAdapter({ apiKey: '', apiSecret: '', fetcher: okFetch() });
      const spy = vi.spyOn(noCreds, 'getCandles');
      const req = { symbol: 'AAPL', timeframe: '1Day' as const, limit: 10 };
      await expect(new AlpacaCandleService(noCreds, { sleep }).getCandles(req)).rejects.toThrow();
      expect(spy).toHaveBeenCalledTimes(1);

      const badBar = vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ bars: [{ ...sampleRawBar, c: -1 }] }) });
      const bad = new AlpacaOHLCVAdapter({ apiKey: 'k', apiSecret: 's', fetcher: badBar });
      await expect(new AlpacaCandleService(bad, { sleep }).getCandles(req)).rejects.toThrow();
      expect(badBar).toHaveBeenCalledTimes(1);

      const net = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
      const netAdapter = new AlpacaOHLCVAdapter({ apiKey: 'k', apiSecret: 's', fetcher: net });
      await expect(new AlpacaCandleService(netAdapter, { sleep }).getCandles(req)).rejects.toThrow();
      expect(net).toHaveBeenCalledTimes(3);
    });

    it('recupera tras un 503 transitorio y no reintenta errores 4xx', async () => {
      const f = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 503, text: async () => '' })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ bars: [sampleRawBar] }),
        });
      const sleep = vi.fn().mockResolvedValue(undefined);
      const service = new AlpacaCandleService(new AlpacaOHLCVAdapter({ apiKey: 'k', apiSecret: 's', fetcher: f }), {
        sleep,
      });
      expect(
        (
          await service.getCandles({
            symbol: 'AAPL',
            timeframe: '1Day',
            limit: 10,
          })
        ).source,
      ).toBe('ALPACA');
      expect(f).toHaveBeenCalledTimes(2);

      const f404 = vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => '' });
      const svc404 = new AlpacaCandleService(new AlpacaOHLCVAdapter({ apiKey: 'k', apiSecret: 's', fetcher: f404 }), {
        sleep,
      });
      await expect(svc404.getCandles({ symbol: 'AAPL', timeframe: '1Day', limit: 10 })).rejects.toThrow();
      expect(f404).toHaveBeenCalledTimes(1);
    });

    it('isUsMarketOpen respeta America/New_York, L-V 9:30-16:00', () => {
      expect(isUsMarketOpen(new Date('2026-11-06T15:00:00Z'))).toBe(true); // vie 10:00 ET
      expect(isUsMarketOpen(new Date('2026-11-06T14:29:00Z'))).toBe(false); // vie 09:29 ET
      expect(isUsMarketOpen(new Date('2026-11-06T21:00:00Z'))).toBe(false); // vie 16:00 ET
      expect(isUsMarketOpen(new Date('2026-11-07T15:00:00Z'))).toBe(false); // sábado
    });

    it('TTL de velas 1Day: 3600s fuera de mercado, defaultTtl en mercado abierto', async () => {
      const req = { symbol: 'AAPL', timeframe: '1Day' as const, limit: 100 };
      const run = async (iso: string, advanceMs: number) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(iso));
        const f = okFetch();
        const a = new AlpacaOHLCVAdapter({
          apiKey: 'k',
          apiSecret: 's',
          fetcher: f,
          defaultTtlSeconds: 300,
        });
        await a.getCandles(req);
        vi.setSystemTime(new Date(new Date(iso).getTime() + advanceMs));
        const second = await a.getCandles(req);
        vi.useRealTimers();
        return second.source;
      };
      expect(await run('2026-11-07T15:00:00Z', 3_000_000)).toBe('CACHE'); // sábado, +50min
      expect(await run('2026-11-07T15:00:00Z', 3_700_000)).toBe('ALPACA'); // sábado, +61min
      expect(await run('2026-11-06T15:00:00Z', 400_000)).toBe('ALPACA'); // abierto, >300s
      expect(await run('2026-11-09T14:00:00Z', 2_700_000)).toBe('ALPACA'); // lun 09:00 ET, +45min: no sobrevive a la apertura
      expect(await run('2026-11-09T14:00:00Z', 1_000_000)).toBe('CACHE'); // lun 09:00 ET, +16min: antes de abrir
    });
  });
});
