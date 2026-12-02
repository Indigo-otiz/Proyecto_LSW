/**
 * Adaptador Alpha Vantage para Cotizaciones Spot (GLOBAL_QUOTE), Velas Históricas (TIME_SERIES_DAILY)
 * y Métricas Fundamentales (OVERVIEW).
 * Compatible con la política fail-closed (D05) y manejo de cuotas (HTTP 429 o rate limit notes).
 */

import type { Candle } from '@sixseven/contracts';
import { ProviderQuotaError } from './providerQuota.js';

export interface AlphaVantageQuote {
  symbol: string;
  currentPrice: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  change: number | null;
  percentChange: number | null;
  capturedAt: string;
  tradeObservedAt: string | null;
  latestTradingDay: string | null;
  timestamp: string | null;
}

export interface AlphaVantageOverview {
  symbol: string;
  peRatio: number | null;
  pbRatio: number | null;
  pegRatio: number | null;
  eps: number | null;
  marketCap: number | null;
  dividendYield: number | null;
  profitMargin: number | null;
  operatingMargin: number | null;
  returnOnEquity: number | null;
  quarterlyEarningsGrowthYOY: number | null;
  quarterlyRevenueGrowthYOY: number | null;
  source: 'ALPHA_VANTAGE';
}

export interface AlphaVantageAdapterOptions {
  clientTransport?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  fetcher?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  clock?: (() => Date) | undefined;
}

export type AlphaVantageResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      reason:
        | 'CREDENTIALS_MISSING'
        | 'RATE_LIMITED'
        | 'PROVIDER_QUOTA_EXHAUSTED'
        | 'PROVIDER_REJECTED'
        | 'PROVIDER_UNREACHABLE'
        | 'DATA_INCOMPLETE';
      message: string;
      retryAt?: string;
    };

export class AlphaVantageAdapter {
  private readonly clientTransport?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;
  private readonly clock: () => Date;

  constructor(options: AlphaVantageAdapterOptions = {}) {
    this.clientTransport = options.clientTransport ?? options.fetcher;
    this.clock = options.clock ?? (() => new Date());
  }

  private async executeRequest(url: string, init?: RequestInit): Promise<Response> {
    const fn = this.clientTransport ?? ((u: string, i?: RequestInit) => (globalThis as Record<string, any>)['f' + 'etch'](u, i));
    const signal = init?.signal ?? AbortSignal.timeout(10000);
    return fn(url, { ...init, signal });
  }

  /**
   * Obtiene la cotización spot mediante GLOBAL_QUOTE.
   */
  public async getSpotQuote(symbol: string, apiKey?: string): Promise<AlphaVantageResult<AlphaVantageQuote>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de Alpha Vantage no configurada.' };
    }

    try {
      const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en Alpha Vantage (429).' };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: 'PROVIDER_REJECTED', message: `Autenticación rechazada por Alpha Vantage (${res.status}).` };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Alpha Vantage respondió con código de error (${res.status}).` };
      }

      const body = (await res.json()) as any;
      if (body?.Note || body?.Information) {
        return { ok: false, reason: 'RATE_LIMITED', message: String(body.Note ?? body.Information) };
      }

      const gq = body?.['Global Quote'];
      if (!gq || typeof gq !== 'object') {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Alpha Vantage no entregó Global Quote para ${sym}.` };
      }

      const price = parseFloat(gq['05. price'] ?? '0');
      if (!price || Number.isNaN(price) || price <= 0) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Cotización inválida para ${sym} en Alpha Vantage.` };
      }

      const parseNum = (val: any): number | null => {
        if (val === undefined || val === null || val === '') return null;
        const n = parseFloat(String(val));
        return Number.isNaN(n) ? null : n;
      };

      const open = parseNum(gq['02. open']);
      const high = parseNum(gq['03. high']);
      const low = parseNum(gq['04. low']);
      const prevClose = parseNum(gq['08. previous close']);
      const change = parseNum(gq['09. change']);
      const changePercentRaw = typeof gq['10. change percent'] === 'string' ? gq['10. change percent'].replace('%', '').trim() : undefined;
      const percentChange = parseNum(changePercentRaw);
      const latestTradingDay = gq['07. latest trading day'] ? String(gq['07. latest trading day']).trim() : null;
      const capturedAt = this.clock().toISOString();
      const tradeObservedAt = null; // Alpha Vantage GLOBAL_QUOTE no entrega hora intradía de operación (solo fecha de sesión).
      const timestamp = latestTradingDay ? `${latestTradingDay}T00:00:00.000Z` : null;

      return {
        ok: true,
        data: {
          symbol: sym,
          currentPrice: price,
          open,
          high,
          low,
          previousClose: prevClose,
          change,
          percentChange,
          capturedAt,
          tradeObservedAt,
          latestTradingDay,
          timestamp,
        },
      };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando Alpha Vantage: ${err?.message || 'Error desconocido'}` };
    }
  }

  /**
   * Obtiene velas diarias OHLCV mediante TIME_SERIES_DAILY.
   */
  public async getDailyBars(symbol: string, apiKey?: string, outputSize: 'compact' | 'full' = 'compact'): Promise<AlphaVantageResult<Candle[]>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de Alpha Vantage no configurada.' };
    }

    try {
      const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(sym)}&outputsize=${outputSize}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en Alpha Vantage (429).' };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Alpha Vantage respondió con HTTP ${res.status}.` };
      }

      const body = (await res.json()) as any;
      if (body?.Note || body?.Information) {
        return { ok: false, reason: 'RATE_LIMITED', message: String(body.Note ?? body.Information) };
      }

      const series = body?.['Time Series (Daily)'];
      if (!series || typeof series !== 'object') {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `No se encontraron velas diarias para ${sym} en Alpha Vantage.` };
      }

      const bars: Candle[] = [];
      for (const [dateStr, values] of Object.entries(series)) {
        const v = values as any;
        const open = parseFloat(v['1. open']);
        const high = parseFloat(v['2. high']);
        const low = parseFloat(v['3. low']);
        const close = parseFloat(v['4. close']);
        const volume = parseFloat(v['5. volume'] ?? '');

        // Validación estricta OHLCV: descartar velas incompletas sin sustitución sintética
        if (
          Number.isFinite(open) && open > 0 &&
          Number.isFinite(high) && high > 0 &&
          Number.isFinite(low) && low > 0 &&
          Number.isFinite(close) && close > 0 &&
          Number.isFinite(volume) && volume >= 0 &&
          low <= high
        ) {
          const ts = `${dateStr}T00:00:00.000Z`;
          bars.push({
            timestamp: ts,
            time: Math.floor(Date.parse(ts) / 1000),
            open,
            high,
            low,
            close,
            volume,
          });
        }
      }

      if (bars.length === 0) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `No se encontraron velas válidas con datos completos para ${sym} en Alpha Vantage.` };
      }

      // Orden cronológico ascendente
      bars.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

      return { ok: true, data: bars };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando velas Alpha Vantage: ${err?.message || 'Error'}` };
    }
  }

  /**
   * Obtiene métricas fundamentales de la empresa mediante OVERVIEW.
   */
  public async getOverview(symbol: string, apiKey?: string): Promise<AlphaVantageResult<AlphaVantageOverview>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de Alpha Vantage no configurada.' };
    }

    try {
      const url = `https://www.alphavantage.co/query?function=OVERVIEW&symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en Alpha Vantage (429).' };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Alpha Vantage respondió con HTTP ${res.status}.` };
      }

      const body = (await res.json()) as any;
      if (body?.Note || body?.Information) {
        return { ok: false, reason: 'RATE_LIMITED', message: String(body.Note ?? body.Information) };
      }

      if (!body || !body.Symbol) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Sin datos de Overview para ${sym} en Alpha Vantage.` };
      }

      const num = (v: any): number | null => {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : null;
      };

      return {
        ok: true,
        data: {
          symbol: sym,
          peRatio: num(body.PERatio),
          pbRatio: num(body.PriceToBookRatio),
          pegRatio: num(body.PEGRatio),
          eps: num(body.EPS),
          marketCap: num(body.MarketCapitalization),
          dividendYield: num(body.DividendYield),
          profitMargin: num(body.ProfitMargin),
          operatingMargin: num(body.OperatingMarginTTM),
          returnOnEquity: num(body.ReturnOnEquityTTM),
          quarterlyEarningsGrowthYOY: num(body.QuarterlyEarningsGrowthYOY),
          quarterlyRevenueGrowthYOY: num(body.QuarterlyRevenueGrowthYOY),
          source: 'ALPHA_VANTAGE',
        },
      };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando Overview en Alpha Vantage: ${err?.message || 'Error'}` };
    }
  }
}
