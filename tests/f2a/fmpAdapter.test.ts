import { describe, expect, it, vi, beforeEach } from 'vitest';
import { FmpAdapter } from '../../projects/rest-api/options_api/src/services/f2a/fmpAdapter.js';

describe('FmpAdapter — Adaptador Financial Modeling Prep (Quote, Profile, Key Metrics, Earnings Calendar)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Cotizaciones Spot (/quote)', () => {
    it('Normaliza correctamente una respuesta válida de quote', async () => {
      const fakeQuote = [
        {
          symbol: 'AAPL',
          price: 228.45,
          open: 226.1,
          dayHigh: 229.0,
          dayLow: 225.5,
          previousClose: 226.5,
          change: 1.95,
          changesPercentage: 0.86,
          timestamp: 1732136400,
        },
      ];

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('/api/v3/quote/AAPL');
        expect(url).toContain('apikey=TEST_FMP_KEY');
        return { ok: true, status: 200, json: async () => fakeQuote } as any;
      });

      const fixedDate = new Date('2026-11-20T21:00:00.000Z');
      const adapter = new FmpAdapter({ fetcher, clock: () => fixedDate });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_FMP_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbol).toBe('AAPL');
        expect(res.data.currentPrice).toBe(228.45);
        expect(res.data.open).toBe(226.1);
        expect(res.data.high).toBe(229.0);
        expect(res.data.low).toBe(225.5);
        expect(res.data.previousClose).toBe(226.5);
        expect(res.data.change).toBe(1.95);
        expect(res.data.percentChange).toBe(0.86);
        expect(res.data.capturedAt).toBe(fixedDate.toISOString());
        expect(res.data.tradeObservedAt).toBe(new Date(1732136400 * 1000).toISOString());
        expect(res.data.timestamp).toBe(new Date(1732136400 * 1000).toISOString());
      }
    });

    it('Cotización sin timestamp bursátil deja tradeObservedAt y timestamp en null sin fallback a capturedAt', async () => {
      const fakeQuote = [
        {
          symbol: 'AAPL',
          price: 228.45,
          timestamp: null,
        },
      ];

      const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => fakeQuote } as any));
      const adapter = new FmpAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_FMP_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.tradeObservedAt).toBeNull();
        expect(res.data.timestamp).toBeNull();
      }
    });

    it('Conserva error y reanudación si el transporte arroja ProviderQuotaError', async () => {
      const { ProviderQuotaError } = await import('../../projects/rest-api/options_api/src/services/f2a/providerQuota.js');
      const retryAt = '2026-11-25T14:30:00.000Z';
      const fetcher = vi.fn(async () => {
        throw new ProviderQuotaError('PROVIDER_QUOTA_EXHAUSTED', 'FMP', retryAt);
      });
      const adapter = new FmpAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_FMP_KEY');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('PROVIDER_QUOTA_EXHAUSTED');
        expect(res.retryAt).toBe(retryAt);
      }
    });

    it('Maneja error 429 de límite de tasa', async () => {
      const fetcher = vi.fn(async () => ({ ok: false, status: 429 } as any));
      const adapter = new FmpAdapter({ fetcher });
      const res = await adapter.getSpotQuote('AAPL', 'TEST_FMP_KEY');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('RATE_LIMITED');
      }
    });

    it('Falla si no se proporciona API key', async () => {
      const adapter = new FmpAdapter();
      const res = await adapter.getSpotQuote('AAPL', '');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('CREDENTIALS_MISSING');
      }
    });
  });

  describe('Perfil de Empresa (/profile)', () => {
    it('Normaliza correctamente el perfil empresarial', async () => {
      const fakeProfile = [
        {
          symbol: 'AAPL',
          companyName: 'Apple Inc.',
          mktCap: 3500000000000,
          beta: 1.15,
          lastDiv: 0.96,
          sector: 'Technology',
          industry: 'Consumer Electronics',
        },
      ];

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('/api/v3/profile/AAPL');
        return { ok: true, status: 200, json: async () => fakeProfile } as any;
      });

      const adapter = new FmpAdapter({ fetcher });
      const res = await adapter.getCompanyProfile('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbol).toBe('AAPL');
        expect(res.data.companyName).toBe('Apple Inc.');
        expect(res.data.mktCap).toBe(3500000000000);
        expect(res.data.beta).toBe(1.15);
        expect(res.data.lastDiv).toBe(0.96);
        expect(res.data.sector).toBe('Technology');
        expect(res.data.industry).toBe('Consumer Electronics');
        expect(res.data.source).toBe('FMP');
      }
    });
  });

  describe('Métricas Clave (/key-metrics-ttm)', () => {
    it('Normaliza correctamente ratios TTM', async () => {
      const fakeMetrics = [
        {
          peRatioTTM: 33.2,
          pbRatioTTM: 46.1,
          debtToEquityTTM: 1.85,
          freeCashFlowYieldTTM: 0.032,
          dividendYieldTTM: 0.005,
          roeTTM: 1.48,
        },
      ];

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('/api/v3/key-metrics-ttm/AAPL');
        return { ok: true, status: 200, json: async () => fakeMetrics } as any;
      });

      const adapter = new FmpAdapter({ fetcher });
      const res = await adapter.getKeyMetrics('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbol).toBe('AAPL');
        expect(res.data.peRatioTTM).toBe(33.2);
        expect(res.data.pbRatioTTM).toBe(46.1);
        expect(res.data.debtToEquityTTM).toBe(1.85);
        expect(res.data.freeCashFlowYieldTTM).toBe(0.032);
        expect(res.data.dividendYieldTTM).toBe(0.005);
        expect(res.data.roeTTM).toBe(1.48);
        expect(res.data.source).toBe('FMP');
      }
    });
  });

  describe('Calendario de Earnings (/earning_calendar)', () => {
    it('Filtra por símbolo y mapea fecha y timing (bmo, amc)', async () => {
      const fakeEarnings = [
        {
          date: '2026-11-28',
          symbol: 'AAPL',
          time: 'amc',
          eps: null,
          epsEstimated: 2.1,
          revenue: null,
          revenueEstimated: 95000000000,
        },
        {
          date: '2026-11-29',
          symbol: 'MSFT',
          time: 'bmo',
          eps: null,
          epsEstimated: 3.2,
          revenue: null,
          revenueEstimated: 65000000000,
        },
      ];

      const fetcher = vi.fn(async (url: string) => {
        expect(url).toContain('/api/v3/earning_calendar');
        expect(url).toContain('from=2026-11-20');
        expect(url).toContain('to=2026-12-20');
        return { ok: true, status: 200, json: async () => fakeEarnings } as any;
      });

      const adapter = new FmpAdapter({ fetcher });
      const res = await adapter.getEarningsCalendar('AAPL', '2026-11-20', '2026-12-20', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        // Solo debe devolver los de AAPL
        expect(res.data.length).toBe(1);
        expect(res.data[0]?.symbol).toBe('AAPL');
        expect(res.data[0]?.date).toBe('2026-11-28');
        expect(res.data[0]?.timing).toBe('AMC');
        expect(res.data[0]?.epsEstimated).toBe(2.1);
      }
    });
  });
});
