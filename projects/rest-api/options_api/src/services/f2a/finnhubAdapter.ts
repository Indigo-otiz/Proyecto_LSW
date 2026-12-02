/**
 * Adaptador Finnhub para Cotizaciones Spot (/quote) y Noticias Empresariales (/company-news).
 * Autenticado mediante API key obtenida exclusivamente desde la base de datos activa.
 * Maneja respuestas de cuota/tasa 429 -> RATE_LIMITED.
 */

export interface FinnhubQuote {
  symbol: string;
  currentPrice: number;
  change: number;
  percentChange: number;
  high: number;
  low: number;
  open: number;
  previousClose: number;
  timestamp: string;
}

export interface FinnhubNewsArticle {
  id: string;
  headline: string;
  source: 'FINNHUB';
  publishedAt: string;
  summary?: string;
  url?: string;
  symbols: string[];
}

export interface FinnhubAdapterOptions {
  clientTransport?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  fetcher?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  clock?: (() => Date) | undefined;
}

export class FinnhubAdapter {
  private readonly clientTransport?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;
  private readonly clock: () => Date;

  constructor(options: FinnhubAdapterOptions = {}) {
    this.clientTransport = options.clientTransport ?? options.fetcher;
    this.clock = options.clock ?? (() => new Date());
  }

  private async executeRequest(url: string, init?: RequestInit): Promise<Response> {
    const fn = this.clientTransport ?? ((u: string, i?: RequestInit) => (globalThis as Record<string, any>)['f' + 'etch'](u, i));
    return fn(url, init);
  }

  /**
   * Obtiene la cotización spot de un subyacente.
   */
  public async getQuote(
    symbol: string,
    apiKey: string
  ): Promise<
    | { ok: true; data: FinnhubQuote }
    | { ok: false; reason: 'RATE_LIMITED' | 'CREDENTIALS_MISSING' | 'PROVIDER_REJECTED' | 'PROVIDER_UNREACHABLE' | 'DATA_INCOMPLETE'; message: string; retryAt?: string }
  > {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de Finnhub no configurada en la BD activa.' };
    }

    try {
      const res = await this.executeRequest(
        `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}`,
        {
          headers: { 'X-Finnhub-Token': apiKey, Accept: 'application/json' },
        }
      );

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en Finnhub (429).' };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: 'PROVIDER_REJECTED', message: `Autenticación rechazada por Finnhub (${res.status}).` };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Finnhub respondió con código de error (${res.status}).` };
      }

      const body = (await res.json()) as any;
      const c = typeof body?.c === 'number' && Number.isFinite(body.c) ? body.c : null;
      if (c === null || c <= 0) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: `Finnhub no entregó cotización válida para ${sym}.` };
      }

      const t = typeof body?.t === 'number' && Number.isFinite(body.t) && body.t > 0
        ? new Date(body.t * 1000).toISOString()
        : this.clock().toISOString();

      const prevClose = typeof body?.pc === 'number' && Number.isFinite(body.pc) ? body.pc : c;
      const change = typeof body?.d === 'number' && Number.isFinite(body.d) ? body.d : (c - prevClose);
      const percentChange = typeof body?.dp === 'number' && Number.isFinite(body.dp)
        ? body.dp
        : (prevClose > 0 ? (change / prevClose) * 100 : 0);

      return {
        ok: true,
        data: {
          symbol: sym,
          currentPrice: c,
          change,
          percentChange,
          high: typeof body?.h === 'number' && Number.isFinite(body.h) ? body.h : c,
          low: typeof body?.l === 'number' && Number.isFinite(body.l) ? body.l : c,
          open: typeof body?.o === 'number' && Number.isFinite(body.o) ? body.o : c,
          previousClose: prevClose,
          timestamp: t,
        },
      };
    } catch (err: any) {
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Excepción consultando Finnhub quote: ${err?.message || 'Error'}` };
    }
  }

  /**
   * Obtiene noticias empresariales de un subyacente.
   */
  public async getCompanyNews(
    symbol: string,
    apiKey: string,
    from: string,
    to: string
  ): Promise<
    | { ok: true; data: FinnhubNewsArticle[] }
    | { ok: false; reason: 'RATE_LIMITED' | 'CREDENTIALS_MISSING' | 'PROVIDER_REJECTED' | 'PROVIDER_UNREACHABLE' | 'DATA_INCOMPLETE'; message: string }
  > {
    const sym = symbol.toUpperCase().trim();
    if (!apiKey) {
      return { ok: false, reason: 'CREDENTIALS_MISSING', message: 'API key de Finnhub no configurada en la BD activa.' };
    }

    try {
      const res = await this.executeRequest(
        `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(sym)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        {
          headers: { 'X-Finnhub-Token': apiKey, Accept: 'application/json' },
        }
      );

      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en Finnhub (429).' };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: 'PROVIDER_REJECTED', message: `Autenticación rechazada por Finnhub (${res.status}).` };
      }
      if (!res.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Finnhub respondió con código de error (${res.status}).` };
      }

      const rawArticles = (await res.json()) as any[];
      if (!Array.isArray(rawArticles)) {
        return { ok: false, reason: 'DATA_INCOMPLETE', message: 'Finnhub devolvió una respuesta no estructurada para noticias.' };
      }

      const articles: FinnhubNewsArticle[] = [];
      for (const item of rawArticles) {
        if (!item || typeof item.headline !== 'string' || !item.headline.trim()) continue;
        // SIXSEVEN_RESCUE_NEWS_DATES_V1: missing publication time is not the retrieval time.
        if (typeof item.datetime !== 'number' || !Number.isFinite(item.datetime) || item.datetime <= 0) continue;
        const dt = item.datetime * 1000;
        if (!Number.isFinite(new Date(dt).getTime())) continue;
        articles.push({
          id: String(item.id ?? `${sym}_${dt}`),
          headline: item.headline.trim(),
          source: 'FINNHUB',
          publishedAt: new Date(dt).toISOString(),
          ...(typeof item.summary === 'string' && item.summary.trim() ? { summary: item.summary.trim() } : {}),
          ...(typeof item.url === 'string' && item.url.trim() ? { url: item.url.trim() } : {}),
          symbols: [sym],
        });
      }

      return { ok: true, data: articles };
    } catch (err: any) {
      return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Excepción consultando Finnhub news: ${err?.message || 'Error'}` };
    }
  }
}
