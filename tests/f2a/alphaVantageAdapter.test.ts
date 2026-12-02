import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AlphaVantageAdapter } from '../../projects/rest-api/options_api/src/services/f2a/alphaVantageAdapter.js';

describe('AlphaVantageAdapter — Adaptador Alpha Vantage (GLOBAL_QUOTE, TIME_SERIES_DAILY, OVERVIEW)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Cotizaciones Spot (GLOBAL_QUOTE)', () => {
    it('Normaliza correctamente una respuesta válida de GLOBAL_QUOTE', async () => {
      const fakeGlobalQuote = {
        'Global Quote': {
          '01. symbol': 'AAPL',
          '02. open': '225.00',
          '03. high': '228.50',
          '04. low': '224.10',
          '05. price': '227.63',
          '06. volume': '45123400',
          '07. latest trading day': '2026-11-20',
          '08. previous close': '225.50',
          '09. change': '2.13',
          '10. change percent': '0.9446%',
        },
      };

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('function=GLOBAL_QUOTE');
        expect(url).toContain('symbol=AAPL');
        expect(url).toContain('apikey=TEST_AV_KEY');
        return { ok: true, status: 200, json: async () => fakeGlobalQuote } as any;
      });

      const fixedDate = new Date('2026-11-20T20:00:00.000Z');
      const adapter = new AlphaVantageAdapter({ fetcher, clock: () => fixedDate });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_AV_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbol).toBe('AAPL');
        expect(res.data.currentPrice).toBe(227.63);
        expect(res.data.open).toBe(225.0);
        expect(res.data.high).toBe(228.5);
        expect(res.data.low).toBe(224.1);
        expect(res.data.previousClose).toBe(225.5);
        expect(res.data.change).toBe(2.13);
        expect(res.data.percentChange).toBe(0.9446);
        expect(res.data.capturedAt).toBe(fixedDate.toISOString());
        expect(res.data.tradeObservedAt).toBeNull();
        expect(res.data.latestTradingDay).toBe('2026-11-20');
        expect(res.data.timestamp).toBe('2026-11-20T00:00:00.000Z');
      }
    });

    it('Cotización sin fecha de trading no genera timestamp sintético', async () => {
      const fakeGlobalQuote = {
        'Global Quote': {
          '01. symbol': 'AAPL',
          '05. price': '227.63',
        },
      };

      const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => fakeGlobalQuote } as any));
      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.tradeObservedAt).toBeNull();
        expect(res.data.latestTradingDay).toBeNull();
        expect(res.data.timestamp).toBeNull();
      }
    });

    it('Conserva error y reanudación si el transporte arroja ProviderQuotaError', async () => {
      const { ProviderQuotaError } = await import('../../projects/rest-api/options_api/src/services/f2a/providerQuota.js');
      const retryAt = '2026-11-25T12:00:00.000Z';
      const fetcher = vi.fn(async () => {
        throw new ProviderQuotaError('PROVIDER_QUOTA_EXHAUSTED', 'ALPHA_VANTAGE', retryAt);
      });
      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('PROVIDER_QUOTA_EXHAUSTED');
        expect(res.retryAt).toBe(retryAt);
      }
    });

    it('Detecta error 429 de límite de tasa', async () => {
      const fetcher = vi.fn(async () => ({ ok: false, status: 429 } as any));
      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_AV_KEY');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('RATE_LIMITED');
      }
    });

    it('Detecta nota de límite de frecuencia en el cuerpo JSON', async () => {
      const fakeRateLimitNote = {
        Note: 'Thank you for using Alpha Vantage! Our standard API call frequency is 5 calls per minute.',
      };
      const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => fakeRateLimitNote } as any));
      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_AV_KEY');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('RATE_LIMITED');
      }
    });

    it('Falla si no se proporciona API key', async () => {
      const adapter = new AlphaVantageAdapter();
      const res = await adapter.getSpotQuote('AAPL', '');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('CREDENTIALS_MISSING');
      }
    });
  });

  describe('Velas Diarias (TIME_SERIES_DAILY)', () => {
    it('Normaliza correctamente las velas OHLCV en orden ascendente', async () => {
      const fakeDaily = {
        'Time Series (Daily)': {
          '2026-11-20': {
            '1. open': '225.00',
            '2. high': '228.00',
            '3. low': '224.00',
            '4. close': '227.00',
            '5. volume': '50000000',
          },
          '2026-11-19': {
            '1. open': '222.00',
            '2. high': '226.00',
            '3. low': '221.00',
            '4. close': '225.00',
            '5. volume': '48000000',
          },
        },
      };

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('function=TIME_SERIES_DAILY');
        return { ok: true, status: 200, json: async () => fakeDaily } as any;
      });

      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getDailyBars('AAPL', 'compact', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.length).toBe(2);
        // Debe estar ordenado cronológicamente ascendente
        expect(res.data[0]?.timestamp).toBe('2026-11-19T00:00:00.000Z');
        expect(res.data[0]?.close).toBe(225.0);
        expect(res.data[1]?.timestamp).toBe('2026-11-20T00:00:00.000Z');
        expect(res.data[1]?.close).toBe(227.0);
      }
    });

    it('Descarta velas con datos OHLCV incompletos o corruptos sin sustitución artificial', async () => {
      const fakeCorruptDaily = {
        'Time Series (Daily)': {
          '2026-11-20': {
            '1. open': 'NaN',
            '2. high': '228.00',
            '3. low': '224.00',
            '4. close': '227.00',
            '5. volume': '50000000',
          },
          '2026-11-19': {
            '1. open': '222.00',
            '2. high': '226.00',
            '3. low': '221.00',
            '4. close': '225.00',
            '5. volume': '48000000',
          },
        },
      };

      const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => fakeCorruptDaily } as any));
      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getDailyBars('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        // La vela del 2026-11-20 tenía open: NaN y fue descartada; solo queda la válida del 2026-11-19
        expect(res.data.length).toBe(1);
        expect(res.data[0]?.timestamp).toBe('2026-11-19T00:00:00.000Z');
      }
    });
  });

  describe('Fundamentales (OVERVIEW)', () => {
    it('Mapea correctamente ratios financieros de OVERVIEW', async () => {
      const fakeOverview = {
        Symbol: 'AAPL',
        PERatio: '32.5',
        PriceToBookRatio: '45.2',
        PEGRatio: '2.1',
        EPS: '6.50',
        MarketCapitalization: '3500000000000',
        DividendYield: '0.0055',
        ProfitMargin: '0.24',
        OperatingMarginTTM: '0.30',
        ReturnOnEquityTTM: '1.45',
        QuarterlyEarningsGrowthYOY: '0.12',
        QuarterlyRevenueGrowthYOY: '0.08',
      };

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('function=OVERVIEW');
        return { ok: true, status: 200, json: async () => fakeOverview } as any;
      });

      const adapter = new AlphaVantageAdapter({ fetcher });
      const res = await adapter.getOverview('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbol).toBe('AAPL');
        expect(res.data.peRatio).toBe(32.5);
        expect(res.data.pbRatio).toBe(45.2);
        expect(res.data.pegRatio).toBe(2.1);
        expect(res.data.eps).toBe(6.5);
        expect(res.data.marketCap).toBe(3500000000000);
        expect(res.data.dividendYield).toBe(0.0055);
        expect(res.data.profitMargin).toBe(0.24);
        expect(res.data.operatingMargin).toBe(0.3);
        expect(res.data.returnOnEquity).toBe(1.45);
        expect(res.data.source).toBe('ALPHA_VANTAGE');
      }
    });
  });
});
