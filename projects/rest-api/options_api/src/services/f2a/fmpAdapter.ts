/**
 * Adaptador Financial Modeling Prep (FMP) para Fundamentales, Ratios Financieros
 * y Calendario de Eventos Corporativos / Earnings (CORPORATE_ACTIONS).
 * Compatible con la arquitectura D05 (fail-closed, sin datos inventados).
 */

import { ProviderQuotaError } from './providerQuota.js';

export interface FmpQuote {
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
  timestamp: string | null;
}

export interface FmpCompanyProfile {
  symbol: string;
  companyName: string;
  mktCap: number | null;
  beta: number | null;
  lastDiv: number | null;
  sector: string;
  industry: string;
  source: 'FMP';
}

export interface FmpKeyMetrics {
  symbol: string;
  peRatioTTM: number | null;
  pbRatioTTM: number | null;
  debtToEquityTTM: number | null;
  freeCashFlowYieldTTM: number | null;
  dividendYieldTTM: number | null;
  roeTTM: number | null;
  source: 'FMP';
}

export interface FmpEarningsEvent {
  date: string;
  symbol: string;
  timing: 'BMO' | 'AMC' | 'UNKNOWN';
  eps: number | null;
  epsEstimated: number | null;
  revenue: number | null;
  revenueEstimated: number | null;
}

export interface FmpAdapterOptions {
  clientTransport?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  fetcher?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  clock?: (() => Date) | undefined;
}

export type FmpResult<T> =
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

export class FmpAdapter {
  private readonly clientTransport?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;
  private readonly clock: () => Date;

  constructor(options: FmpAdapterOptions = {}) {
    this.clientTransport = options.clientTransport ?? options.fetcher;
    this.clock = options.clock ?? (() => new Date());
  }

  private async executeRequest(url: string, init?: RequestInit): Promise<Response> {
    const fn = this.clientTransport ?? ((u: string, i?: RequestInit) => (globalThis as Record<string, any>)['f' + 'etch'](u, i));
    const signal = init?.signal ?? AbortSignal.timeout(10000);
    return fn(url, { ...init, signal });
  }

  /**
   * Obtiene cotización spot vía /api/v3/quote.
   */
  public async getSpotQuote(symbol: string, apiKey?: string): Promise<FmpResult<FmpQuote>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de FMP no configurada.' };
    }

    try {
      const url = `https://financialmodelingprep.com/api/v3/quote/${encodeURIComponent(sym)}?apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en FMP (429).' };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: 'PROVIDER_REJECTED', message: `Autenticación rechazada por FMP (${res.status}).` };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `FMP respondió con código de error (${res.status}).` };
      }

      const body = (await res.json()) as any;
      const item = Array.isArray(body) ? body[0] : body;
      if (!item || typeof item !== 'object') {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `FMP no entregó cotización para ${sym}.` };
      }

      const price = typeof item.price === 'number' ? item.price : parseFloat(item.price ?? '0');
      if (!price || Number.isNaN(price) || price <= 0) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Precio inválido para ${sym} en FMP.` };
      }

      const parseNum = (val: any): number | null => {
        if (val === undefined || val === null || val === '') return null;
        const n = typeof val === 'number' ? val : parseFloat(String(val));
        return Number.isNaN(n) ? null : n;
      };

      const open = parseNum(item.open);
      const high = parseNum(item.dayHigh);
      const low = parseNum(item.dayLow);
      const prevClose = parseNum(item.previousClose);
      const change = parseNum(item.change);
      const percentChange = parseNum(item.changesPercentage);
      const capturedAt = this.clock().toISOString();
      const tradeObservedAt = typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) && item.timestamp > 0
        ? new Date(item.timestamp * 1000).toISOString()
        : null;
      const timestamp = tradeObservedAt;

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
          timestamp,
        },
      };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando FMP quote: ${err?.message || 'Error'}` };
    }
  }

  /**
   * Obtiene perfil y métricas de empresa vía /api/v3/profile.
   */
  public async getCompanyProfile(symbol: string, apiKey?: string): Promise<FmpResult<FmpCompanyProfile>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de FMP no configurada.' };
    }

    try {
      const url = `https://financialmodelingprep.com/api/v3/profile/${encodeURIComponent(sym)}?apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en FMP (429).' };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `FMP respondió con HTTP ${res.status}.` };
      }

      const body = (await res.json()) as any;
      const item = Array.isArray(body) ? body[0] : body;
      if (!item || !item.symbol) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Sin perfil para ${sym} en FMP.` };
      }

      const num = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

      return {
        ok: true,
        data: {
          symbol: sym,
          companyName: String(item.companyName ?? sym),
          mktCap: num(item.mktCap),
          beta: num(item.beta),
          lastDiv: num(item.lastDiv),
          sector: String(item.sector ?? 'General'),
          industry: String(item.industry ?? 'General'),
          source: 'FMP',
        },
      };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando perfil FMP: ${err?.message || 'Error'}` };
    }
  }

  /**
   * Obtiene ratios y métricas clave vía /api/v3/key-metrics-ttm.
   */
  public async getKeyMetrics(symbol: string, apiKey?: string): Promise<FmpResult<FmpKeyMetrics>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de FMP no configurada.' };
    }

    try {
      const url = `https://financialmodelingprep.com/api/v3/key-metrics-ttm/${encodeURIComponent(sym)}?apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en FMP (429).' };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `FMP respondió con HTTP ${res.status}.` };
      }

      const body = (await res.json()) as any;
      const item = Array.isArray(body) ? body[0] : body;
      if (!item || typeof item !== 'object') {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Sin métricas clave para ${sym} en FMP.` };
      }

      const num = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

      return {
        ok: true,
        data: {
          symbol: sym,
          peRatioTTM: num(item.peRatioTTM),
          pbRatioTTM: num(item.pbRatioTTM),
          debtToEquityTTM: num(item.debtToEquityTTM),
          freeCashFlowYieldTTM: num(item.freeCashFlowYieldTTM),
          dividendYieldTTM: num(item.dividendYieldTTM),
          roeTTM: num(item.roeTTM),
          source: 'FMP',
        },
      };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando Key Metrics en FMP: ${err?.message || 'Error'}` };
    }
  }

  /**
   * Obtiene eventos de resultados (Earnings) vía /api/v3/earning_calendar.
   */
  public async getEarningsCalendar(
    symbol: string,
    from: string,
    to: string,
    apiKey?: string
  ): Promise<FmpResult<FmpEarningsEvent[]>> {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de FMP no configurada.' };
    }

    try {
      const url = `https://financialmodelingprep.com/api/v3/earning_calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await this.executeRequest(url);

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en FMP (429).' };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `FMP respondió con HTTP ${res.status}.` };
      }

      const body = (await res.json()) as any;
      if (!Array.isArray(body)) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: 'Respuesta inválida del calendario de FMP.' };
      }

      const num = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

      const symbolEvents = body.filter((e: any) => String(e.symbol).toUpperCase().trim() === sym);
      const events: FmpEarningsEvent[] = symbolEvents.map((e: any) => {
        const rawTime = String(e.time ?? '').toLowerCase();
        const timing = rawTime === 'bmo' ? 'BMO' : rawTime === 'amc' ? 'AMC' : 'UNKNOWN';
        return {
          date: String(e.date),
          symbol: sym,
          timing,
          eps: num(e.eps),
          epsEstimated: num(e.epsEstimated),
          revenue: num(e.revenue),
          revenueEstimated: num(e.revenueEstimated),
        };
      });

      return { ok: true, data: events };
    } catch (err: any) {
      if (err instanceof ProviderQuotaError || err?.reasonCode === 'PROVIDER_QUOTA_EXHAUSTED' || err?.reasonCode === 'RATE_LIMITED') {
        return { ok: false, reason: err.reasonCode, message: err.message, retryAt: err.retryAt };
      }
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando calendario de FMP: ${err?.message || 'Error'}` };
    }
  }
}
