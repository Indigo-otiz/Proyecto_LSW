import { describe, expect, it, vi, beforeEach } from 'vitest';
import { FinnhubAdapter } from '../../projects/rest-api/options_api/src/services/f2a/finnhubAdapter.js';

describe('FinnhubAdapter — Adaptador Finnhub Spot (/quote) y Noticias (/company-news)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Cotizaciones Spot (/quote)', () => {
    it('Normaliza correctamente respuesta válida de /quote', async () => {
      const fakeQuoteRes = {
        c: 224.23,
        d: 1.5,
        dp: 0.6734,
        h: 225.0,
        l: 223.1,
        o: 223.5,
        pc: 222.73,
        t: 1731859200,
      };

      const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toContain('https://finnhub.io/api/v1/quote?symbol=AAPL');
        expect(init?.headers).toMatchObject({ 'X-Finnhub-Token': 'TEST_KEY' });
        return { ok: true, status: 200, json: async () => fakeQuoteRes } as any;
      });

      const adapter = new FinnhubAdapter({ fetcher });
      const res = await adapter.getQuote('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.symbol).toBe('AAPL');
        expect(res.data.currentPrice).toBe(224.23);
        expect(res.data.change).toBe(1.5);
        expect(res.data.percentChange).toBe(0.6734);
        expect(res.data.previousClose).toBe(222.73);
        expect(res.data.timestamp).toBe(new Date(1731859200 * 1000).toISOString());
      }
    });

    it('Maneja error 429 RATE_LIMITED de Finnhub', async () => {
      const fetcher = vi.fn(async () => ({ ok: false, status: 429 } as any));
      const adapter = new FinnhubAdapter({ fetcher });
      const res = await adapter.getQuote('AAPL', 'TEST_KEY');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('RATE_LIMITED');
      }
    });

    it('Rechaza si falta API key con CREDENTIALS_MISSING', async () => {
      const adapter = new FinnhubAdapter();
      const res = await adapter.getQuote('AAPL', '');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('CREDENTIALS_MISSING');
      }
    });
  });

  describe('Noticias Empresariales (/company-news)', () => {
    it('Normaliza artículos correctamente', async () => {
      const fakeNews = [
        {
          id: 12345,
          headline: 'Apple reports quarterly results',
          datetime: 1731859200,
          summary: 'Apple today announced financial results...',
          url: 'https://example.com/news/1',
        },
      ];

      const fetcher = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => fakeNews,
      } as any));

      const adapter = new FinnhubAdapter({ fetcher });
      const res = await adapter.getCompanyNews('AAPL', 'TEST_KEY', '2026-11-01', '2026-11-17');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data).toHaveLength(1);
        expect(res.data[0].id).toBe('12345');
        expect(res.data[0].headline).toBe('Apple reports quarterly results');
        expect(res.data[0].source).toBe('FINNHUB');
        expect(res.data[0].symbols).toEqual(['AAPL']);
      }
    });

    it('Maneja 429 RATE_LIMITED en noticias', async () => {
      const fetcher = vi.fn(async () => ({ ok: false, status: 429 } as any));
      const adapter = new FinnhubAdapter({ fetcher });
      const res = await adapter.getCompanyNews('AAPL', 'TEST_KEY', '2026-11-01', '2026-11-17');

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('RATE_LIMITED');
      }
    });
  });
});
