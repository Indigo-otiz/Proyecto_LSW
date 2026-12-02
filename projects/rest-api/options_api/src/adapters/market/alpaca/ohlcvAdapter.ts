import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../../../config/runtimeSettings.js';
import { isAlpacaHost, PROCESS_QUOTA, ProviderQuotaError, QuotaRegistry, quotaKey } from '../../../services/f2a/providerQuota.js';
import {
  type Candle,
  type CandlesRequest,
  type CandlesResponse,
  type Timeframe,
  normalizeAlpacaBar,
} from '@sixseven/contracts';
import { getMarketCredentialsRepository, type IMarketCredentialsRepository } from '../../../persistence/marketCredentialsRepository.js';

export interface AlpacaOHLCVAdapterConfig {
  runtimeSettings?: RuntimeSettings | undefined;
  apiKey?: string | undefined;
  apiSecret?: string | undefined;
  baseUrl?: string | undefined;
  stockFeed?: string | undefined;
  defaultTtlSeconds?: number | undefined;
  fetcher?: typeof globalThis.fetch | undefined;
  /** Registro de bloqueos de cuota. Por defecto el del proceso; con `fetcher` inyectado, uno propio. */
  quota?: QuotaRegistry | undefined;
  credentialsRepo?: IMarketCredentialsRepository | undefined;
}

interface CacheEntry {
  expiresAt: number;
  asOf: string;
  bars: Candle[];
}

const NY_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

/** NYSE/NASDAQ regular session: Mon-Fri 09:30-16:00 America/New_York. ponytail: sin calendario de feriados. */
export function isUsMarketOpen(date: Date = new Date()): boolean {
  const p = Object.fromEntries(NY_PARTS.formatToParts(date).map((x) => [x.type, x.value]));
  if (p.weekday === 'Sat' || p.weekday === 'Sun') return false;
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

/** Primer instante con mercado abierto tras `from` (tramos de 30 min: la apertura 9:30 ET cae en el borde). */
function nextMarketOpenMs(from: number): number {
  const step = 30 * 60 * 1000;
  let t = Math.ceil(from / step) * step;
  for (let i = 0; i < 24 * 2 * 5; i++, t += step) if (isUsMarketOpen(new Date(t))) return t;
  return from + step;
}

export class AlpacaHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export class AlpacaOHLCVAdapter {
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly baseUrl: string;
  private readonly stockFeed: string;
  private readonly defaultTtlSeconds: number;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly quota: QuotaRegistry;
  private readonly credentialsRepo?: IMarketCredentialsRepository | undefined;

  constructor(config: AlpacaOHLCVAdapterConfig = {}) {
    this.apiKey = config.apiKey || (config.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS).get('ALPACA_API_KEY_ID') || '';
    this.apiSecret = config.apiSecret || (config.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS).get('ALPACA_API_SECRET_KEY') || '';
    this.baseUrl = (config.baseUrl || (config.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS).get('ALPACA_DATA_URL') || 'https://data.alpaca.markets').replace(/\/+$/, '');
    this.stockFeed = config.stockFeed || (config.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS).get('ALPACA_STOCK_FEED') || 'iex';
    this.defaultTtlSeconds = config.defaultTtlSeconds ?? 300;
    this.fetcher = config.fetcher || globalThis.fetch.bind(globalThis);
    this.quota = config.quota ?? (config.fetcher ? new QuotaRegistry() : PROCESS_QUOTA);
    this.credentialsRepo = config.credentialsRepo;
  }

  public getCacheKey(req: CandlesRequest): string {
    return [req.symbol.toUpperCase(), req.timeframe, req.start || 'FIRST', req.end || 'LATEST', req.limit ?? 100].join(
      ':',
    );
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  public async getCandles(req: CandlesRequest, datastore?: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<CandlesResponse> {
    const symbol = req.symbol.toUpperCase().trim();
    const timeframe: Timeframe = req.timeframe || '1Day';
    const limit = req.limit ?? 100;
    const cacheKey = this.getCacheKey({ ...req, symbol, timeframe, limit });

    const now = Date.now();
    const cached = this.cache.get(cacheKey);

    if (cached && cached.expiresAt > now) {
      return {
        symbol,
        timeframe,
        bars: cached.bars,
        count: cached.bars.length,
        source: 'CACHE',
        asOf: cached.asOf,
      };
    }

    let apiKey = this.apiKey;
    let apiSecret = this.apiSecret;
    let stockFeed = this.stockFeed;

    if (datastore) {
      try {
        const repo = this.credentialsRepo ?? getMarketCredentialsRepository();
        const creds = await repo.getGeneralMarketCredentials('ALPACA', datastore);
        if (typeof creds.apiKey === 'string' && creds.apiKey.trim()) apiKey = creds.apiKey.trim();
        if (typeof creds.secretKey === 'string' && creds.secretKey.trim()) apiSecret = creds.secretKey.trim();
        if (typeof creds.stockFeed === 'string' && creds.stockFeed.trim()) stockFeed = creds.stockFeed.trim();
        else if (typeof creds.feed === 'string' && creds.feed.trim()) stockFeed = creds.feed.trim();
      } catch {
        // Fallback cerrado si falla la lectura del almacén activo
      }
    }

    if (!apiKey || !apiSecret) {
      const err = new Error('Alpaca credentials missing: APCA-API-KEY-ID and APCA-API-SECRET-KEY must be provided');
      Object.assign(err, { reasonCode: 'CREDENTIALS_MISSING', status: 'UNAVAILABLE', provider: 'ALPACA' });
      throw err;
    }

    const url = new URL(`${this.baseUrl}/v2/stocks/${encodeURIComponent(symbol)}/bars`);
    url.searchParams.set('timeframe', timeframe);
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('feed', stockFeed);
    url.searchParams.set('sort', 'asc');

    if (req.start) url.searchParams.set('start', req.start);
    if (req.end) url.searchParams.set('end', req.end);

    // Bloqueo de cuota por host y credencial (P-9): con bloqueo vigente la solicitud no se emite.
    const clave = quotaKey(url.host, apiKey);
    const blocked = this.quota.bloqueadoHasta(clave, Date.now());
    if (blocked !== null) throw new ProviderQuotaError('PROVIDER_QUOTA_EXHAUSTED', 'ALPACA', new Date(blocked).toISOString());

    const res = await this.fetcher(url.toString(), {
      method: 'GET',
      headers: {
        'APCA-API-KEY-ID': apiKey,
        'APCA-API-SECRET-KEY': apiSecret,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        this.quota.registrar429(clave, isAlpacaHost(url.host), res.headers, Date.now());
        throw new AlpacaHttpError(`Alpaca rate limit exceeded (429): ${errText}`, 429);
      }
      if (res.status === 401 || res.status === 403) {
        const err = new AlpacaHttpError(`Alpaca Market Data authentication error (${res.status}): ${errText || res.statusText}`, res.status);
        Object.assign(err, { reasonCode: 'PROVIDER_REJECTED', status: 'UNAVAILABLE', provider: 'ALPACA' });
        throw err;
      }
      throw new AlpacaHttpError(`Alpaca Market Data error (${res.status}): ${errText || res.statusText}`, res.status);
    }

    const json = (await res.json()) as { bars?: any[] };
    const rawBars = Array.isArray(json.bars) ? json.bars : [];

    const bars: Candle[] = rawBars.map((raw) => normalizeAlpacaBar(raw));

    // Determinar TTL según política D05
    const marketOpen = isUsMarketOpen(new Date(now));
    const ttlSeconds = timeframe !== '1Day' ? 60 : marketOpen ? this.defaultTtlSeconds : 3600;
    let expiresAt = now + ttlSeconds * 1000;
    // Una respuesta cacheada fuera de horario no debe sobrevivir a la apertura. ponytail: sin calendario de feriados.
    if (timeframe === '1Day' && !marketOpen) expiresAt = Math.min(expiresAt, nextMarketOpenMs(now));
    const asOf = new Date().toISOString();

    this.cache.set(cacheKey, {
      expiresAt,
      asOf,
      bars,
    });

    return {
      symbol,
      timeframe,
      bars,
      count: bars.length,
      source: 'ALPACA',
      asOf,
    };
  }
}
