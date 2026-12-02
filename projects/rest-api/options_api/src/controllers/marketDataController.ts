import type { Request, Response } from 'express';
import { CandlesRequestSchema, type CandlesRequest, type CandlesResponse } from '@sixseven/contracts';
import { ProviderQuotaError } from '../services/f2a/providerQuota.js';

/** Lector del catálogo de capacidades del almacén activo (el mismo que usan cotización y cadena). */
export type MarketCapabilityReader = (datastore: 'POSTGRES_SUPABASE' | 'MONGODB') => Promise<{ capability: string; activeProviderCode: string }[]>;
/** Proveedores de BARS con adaptador de velas implementado. */
const CANDLE_ADAPTERS: readonly string[] = ['ALPACA'];

export interface MarketDataCandleProvider {
  getCandles(req: CandlesRequest, datastore?: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<CandlesResponse>;
}

export class MarketDataController {
  /**
   * `capabilities`: si se inyecta, las velas se sirven solo cuando el proveedor activo de BARS del almacén tiene
   * adaptador (MDS-04); sin proveedor, sin adaptador o con el catálogo ilegible responden «no disponible» con motivo.
   */
  constructor(private readonly provider: MarketDataCandleProvider, private readonly capabilities?: MarketCapabilityReader) {}

  /** `unavailable`: motivo si las velas no se pueden servir. `provider`: proveedor activo de BARS que las produce (solo con lector de catálogo). */
  private async resolveBars(req: Request): Promise<{ unavailable?: { reasonCode: string; message: string; provider: string | null }; provider?: string }> {
    if (!this.capabilities) return {};
    const datastore = req.headers['x-datastore-mode'] === 'MONGODB' ? 'MONGODB' : 'POSTGRES_SUPABASE';
    let active: string | undefined;
    try {
      active = (await this.capabilities(datastore)).find((c) => c.capability === 'BARS')?.activeProviderCode;
    } catch {
      return { unavailable: { reasonCode: 'STORE_UNAVAILABLE', message: 'No se pudo leer el catálogo de proveedores de la base activa.', provider: null } };
    }
    if (!active) return { unavailable: { reasonCode: 'PROVIDER_NOT_CONFIGURED', message: 'La capacidad BARS no tiene proveedor activo configurado.', provider: null } };
    if (!CANDLE_ADAPTERS.includes(active)) return { unavailable: { reasonCode: 'PROVIDER_NOT_SUPPORTED', message: `El proveedor activo de BARS (${active}) no tiene adaptador de velas.`, provider: active } };
    return { provider: active };
  }

  public getCandles = async (req: Request, res: Response): Promise<void> => {
    let resolvedBarsProvider: string | null = null;
    try {
      const parsed = CandlesRequestSchema.safeParse({
        symbol: req.query.symbol,
        timeframe: req.query.timeframe || '1Day',
        start: req.query.start,
        end: req.query.end,
        limit: req.query.limit ? Number(req.query.limit) : 100,
      });

      if (!parsed.success) {
        res.status(400).json({
          status: 'ERROR',
          error: 'INVALID_QUERY_PARAMS',
          details: parsed.error.issues,
        });
        return;
      }

      const bars = await this.resolveBars(req);
      if (bars.unavailable) {
        const unavailable = bars.unavailable;
        res.status(503).json({ status: 'UNAVAILABLE', error: unavailable.reasonCode, reasonCode: unavailable.reasonCode, provider: unavailable.provider, message: unavailable.message });
        return;
      }
      resolvedBarsProvider = bars.provider ?? null;

      const rawHeader = req.headers['x-datastore-mode'];
      const datastore = this.capabilities
        ? (rawHeader === 'MONGODB' ? 'MONGODB' : 'POSTGRES_SUPABASE')
        : (rawHeader === 'MONGODB' ? 'MONGODB' : rawHeader === 'POSTGRES_SUPABASE' ? 'POSTGRES_SUPABASE' : undefined);
      const response = await this.provider.getCandles(parsed.data, datastore);
      // MDS-04: el proveedor que produjo las velas va en cabecera; el cuerpo (contrato estricto `CandlesResponse`) no cambia.
      if (bars.provider) res.setHeader('X-Market-Provider', bars.provider);
      res.status(200).json(response);
    } catch (err: any) {
      if (err instanceof ProviderQuotaError) {
        res.status(429).json({ status: 'UNAVAILABLE', error: err.reasonCode, reasonCode: err.reasonCode, provider: err.provider, retryAt: err.retryAt, message: err.message });
        return;
      }
      if (err?.reasonCode === 'CREDENTIALS_MISSING' || err?.message?.includes('credentials missing')) {
        res.status(503).json({
          status: 'UNAVAILABLE',
          error: 'CREDENTIALS_MISSING',
          reasonCode: 'CREDENTIALS_MISSING',
          provider: err.provider ?? resolvedBarsProvider ?? 'ALPACA',
          message: err.message ?? 'Credenciales de Alpaca para velas no configuradas en el almacén activo.',
        });
        return;
      }
      if (err?.reasonCode === 'PROVIDER_REJECTED' || err?.status === 401 || err?.status === 403) {
        res.status(503).json({
          status: 'UNAVAILABLE',
          error: 'PROVIDER_REJECTED',
          reasonCode: 'PROVIDER_REJECTED',
          provider: err.provider ?? resolvedBarsProvider ?? 'ALPACA',
          message: err.message ?? 'El proveedor de mercado rechazó las credenciales.',
        });
        return;
      }
      if (err?.status === 'UNAVAILABLE') {
        res.status(503).json({
          status: 'UNAVAILABLE',
          error: err.code || err.reasonCode || 'MARKET_DATA_UNAVAILABLE',
          reasonCode: err.reasonCode || err.code || 'MARKET_DATA_UNAVAILABLE',
          provider: err.provider ?? resolvedBarsProvider ?? null,
          message: err.message,
        });
        return;
      }
      if (err?.message?.includes('429')) {
        res.status(429).json({
          status: 'ERROR',
          error: 'RATE_LIMIT_EXCEEDED',
          reasonCode: 'RATE_LIMITED',
          message: 'Market data rate limit exceeded (429)',
        });
        return;
      }
      res.status(500).json({
        status: 'ERROR',
        error: 'MARKET_DATA_FETCH_FAILED',
        message: 'Market data request failed',
      });
    }
  };
}
