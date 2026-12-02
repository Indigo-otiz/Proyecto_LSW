import type { CandlesRequest, CandlesResponse } from '@sixseven/contracts';
import type { MarketDataCandleProvider } from '../../controllers/marketDataController.js';
import { ProviderQuotaError } from '../f2a/providerQuota.js';

export const MARKET_DATA_UNAVAILABLE = {
  status: 'UNAVAILABLE',
  error: 'MARKET_DATA_UNAVAILABLE',
  message: 'Los datos de mercado no se encuentran disponibles temporalmente.',
} as const;

/** Error público D05: nunca expone URLs, cabeceras ni detalles internos del proveedor. */
export class MarketDataUnavailableError extends Error {
  public readonly status = 'UNAVAILABLE';
  public readonly code = MARKET_DATA_UNAVAILABLE.error;
  constructor(public readonly httpStatus: number = 503) {
    super(MARKET_DATA_UNAVAILABLE.message);
  }
}

export class MarketDataRateLimitError extends Error {
  constructor() {
    super('Market data rate limit exceeded (429)');
  }
}

export interface AlpacaCandleServiceOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const TRANSIENT = new Set([502, 503, 504]);

const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function isNetworkError(err: any): boolean {
  return (
    err instanceof TypeError ||
    err?.name === 'AbortError' ||
    err?.name === 'TimeoutError' ||
    NETWORK_CODES.has(err?.code ?? err?.cause?.code)
  );
}

export class AlpacaCandleService implements MarketDataCandleProvider {
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly inner: MarketDataCandleProvider,
    options: AlpacaCandleServiceOptions = {},
  ) {
    this.maxRetries = options.maxRetries ?? 2;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  public async getCandles(req: CandlesRequest, datastore?: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<CandlesResponse> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.inner.getCandles(req, datastore);
      } catch (err: any) {
        // Proveedor bloqueado por cuota: la solicitud no se emitió. Se informa tal cual, sin reintento.
        if (err instanceof ProviderQuotaError) throw err;
        if (err?.reasonCode === 'CREDENTIALS_MISSING' || err?.reasonCode === 'PROVIDER_REJECTED') {
          throw err;
        }
        const status: number | undefined = typeof err?.status === 'number' ? err.status : undefined;
        if (status === 401 || status === 403) throw err;
        // Reintentable: 502/503/504 o fallo de red (TypeError de fetch, timeouts, errno). No credenciales ni validación.
        const transient = status !== undefined ? TRANSIENT.has(status) : isNetworkError(err);
        if (transient && attempt < this.maxRetries) {
          await this.sleep(this.baseDelayMs * 2 ** attempt);
          continue;
        }
        if (status === 429) throw new MarketDataRateLimitError();
        throw new MarketDataUnavailableError();
      }
    }
  }
}
