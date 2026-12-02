import { isIsoDate } from '../../services/f2a/expirations.js';
import type { Request, Response } from 'express';
import { CspSimulationInputSchema } from '@sixseven/contracts';
import { z } from 'zod';
import { MarketUnavailableError, type CspMarketService, type MarketReason } from '../../services/f2a/cspMarketService.js';

const MAX_RANGE_DAYS = 60;
const DAY_MS = 86_400_000;
const queryText = (v: unknown): string | undefined => (v === undefined || v === '' ? undefined : String(v));

/** Dato no disponible: el error actual más `reasonCode`, `provider` y, si hay bloqueo de cuota, `retryAt`. */
function sendUnavailable(res: Response, status: number, message: string, reasonCode: MarketReason, provider: string | null, retryAt?: string): void {
  res.status(status).json({ status: 'error', error: { message, reasonCode, provider, ...(retryAt ? { retryAt } : {}) } });
}
function sendFailure(res: Response, err: any): void {
  if (err instanceof MarketUnavailableError) { sendUnavailable(res, 500, err.message, err.reasonCode, err.provider, err.retryAt); return; }
  res.status(500).json({ status: 'error', error: { message: err.message } });
}

const CreateCspSnapshotBodySchema = z.strictObject({
  ownerRef: z.string().min(1),
  input: CspSimulationInputSchema,
  note: z.string().optional(),
});

export class CspMarketController {
  constructor(private readonly service: CspMarketService, private readonly nodeEnv: 'development' | 'test' | 'production' = 'development') {}

  calculateCsp = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = CspSimulationInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const metrics = this.service.calculateCsp(parsed.data);
      res.status(200).json({ status: 'success', data: metrics });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  createSnapshot = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = CreateCspSnapshotBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const snapshot = await this.service.saveSnapshot(
        parsed.data.ownerRef,
        parsed.data.input,
        parsed.data.note
      );
      res.status(201).json({ status: 'success', data: snapshot });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getSnapshot = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id);
      const snapshot = await this.service.getSnapshotById(id);
      if (!snapshot) {
        res.status(404).json({
          status: 'error',
          error: { code: 'SNAPSHOT_NOT_FOUND', message: `Snapshot ${id} no encontrado` },
        });
        return;
      }
      res.status(200).json({ status: 'success', data: snapshot });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  /**
   * Proveedor de una capacidad (MDS-04): el indicado o el activo del catálogo del almacén; debe estar habilitado para
   * ella. Sin proveedor, sin habilitar o con el catálogo ilegible responde «no disponible» con motivo y devuelve
   * `null`; nunca asume un proveedor por defecto ni lo sustituye.
   */
  private async resolveProvider(capabilityCode: string, requested: string | undefined, datastore: any, message: string, res: Response): Promise<string | null> {
    let capabilities: Awaited<ReturnType<CspMarketService['getMarketCapabilities']>>;
    try {
      capabilities = await this.service.getMarketCapabilities(datastore);
    } catch {
      sendUnavailable(res, 503, 'No se pudo leer el catálogo de proveedores de la base activa.', 'STORE_UNAVAILABLE', null);
      return null;
    }
    const capability = capabilities.find((c) => c.capability === capabilityCode);
    const provider = requested || capability?.activeProviderCode;
    if (!provider) { sendUnavailable(res, 503, message, 'PROVIDER_NOT_CONFIGURED', null); return null; }
    // El proveedor debe figurar habilitado para esta capacidad en la BD activa.
    if (!capability?.supportedProviders.some((p) => p.code === provider)) { sendUnavailable(res, 503, message, 'PROVIDER_NOT_SUPPORTED', provider); return null; }
    return provider;
  }

  getOptionChain = async (req: Request, res: Response): Promise<void> => {
    try {
      const underlying = String(req.params.underlying ?? 'AAPL').toUpperCase();
      const expiration = req.query.expiration ? String(req.query.expiration) : undefined;
      if (expiration !== undefined && !isIsoDate(expiration)) {
        res.status(400).json({ status: 'error', error: { message: 'expiration debe tener formato YYYY-MM-DD' } });
        return;
      }
      // Rango de vencimientos (MDS-01): excluyente con `expiration`; se valida antes de consultar al proveedor.
      const expirationFrom = queryText(req.query.expirationFrom), expirationTo = queryText(req.query.expirationTo);
      let range: { from: string; to: string } | undefined;
      if (expirationFrom !== undefined || expirationTo !== undefined) {
        const invalid = expiration !== undefined ? 'expiration y expirationFrom/expirationTo son excluyentes'
          : !expirationFrom || !expirationTo || !isIsoDate(expirationFrom) || !isIsoDate(expirationTo) ? 'expirationFrom y expirationTo deben tener formato YYYY-MM-DD'
          : expirationFrom > expirationTo ? 'expirationFrom no puede ser posterior a expirationTo'
          : (Date.parse(`${expirationTo}T00:00:00Z`) - Date.parse(`${expirationFrom}T00:00:00Z`)) / DAY_MS > MAX_RANGE_DAYS ? `el rango de vencimientos no puede superar ${MAX_RANGE_DAYS} días`
          : null;
        if (invalid) { res.status(400).json({ status: 'error', error: { message: invalid } }); return; }
        range = { from: expirationFrom!, to: expirationTo! };
      }
      const spotCents = req.query.spotCents ? parseInt(String(req.query.spotCents), 10) : undefined;
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      const preferLive = req.query.live === 'true' || (this.nodeEnv !== 'test' && req.query.live !== 'false');
      let provider: string | undefined = (req.headers['x-market-provider'] as string) || (req.query.provider as string);
      if (preferLive) {
        const resolved = await this.resolveProvider('OPTION_CHAIN', provider, datastore, 'Proveedor general de opciones no habilitado en la base activa.', res);
        if (!resolved) return;
        provider = resolved;
      } else if (!provider) {
        provider = 'ALPACA'; // Benchmark de prueba explícito, no cotización LIVE.
      }
      // Datos de mercado generales (#65): sin credenciales de cuentas de usuario. Vencimientos publicados (#68).
      const outcome = range
        ? await this.service.getOptionChain(underlying, spotCents, preferLive, provider, datastore, {}, undefined, range)
        : await this.service.getOptionChain(underlying, spotCents, preferLive, provider, datastore, {}, expiration);
      res.status(200).json({
        status: 'success', data: outcome.strikes, source: outcome.source, expirations: outcome.expirations, expirationsSource: outcome.expirationsSource, educationalCalendar: outcome.educationalCalendar,
        unpaired: outcome.unpaired, coverage: outcome.coverage, provider: outcome.provider,
      });
    } catch (err: any) {
      sendFailure(res, err);
    }
  };

  getQuote = async (req: Request, res: Response): Promise<void> => {
    try {
      const symbol = String(req.params.symbol ?? 'AAPL').toUpperCase();
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      const preferLive = req.query.live === 'true' || (this.nodeEnv !== 'test' && req.query.live !== 'false');
      let provider: string | undefined = (req.headers['x-market-provider'] as string) || (req.query.provider as string);
      if (preferLive) {
        const resolved = await this.resolveProvider('QUOTE', provider, datastore, 'Proveedor general de cotizaciones no habilitado en la base activa.', res);
        if (!resolved) return;
        provider = resolved;
      } else if (!provider) {
        provider = 'ALPACA'; // Benchmark de prueba explícito, no cotización LIVE.
      }
      // Datos de mercado generales: las credenciales de cuentas de usuario
      // no se reciben ni se reutilizan en este endpoint.
      const quote = await this.service.getSpotQuote(symbol, preferLive, provider, datastore);
      res.status(200).json({ status: 'success', data: quote, provider: quote.provider ?? provider });
    } catch (err: any) {
      sendFailure(res, err);
    }
  };

  getMarketDataProviders = async (req: Request, res: Response): Promise<void> => {
    try {
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      const providers = await this.service.getMarketDataProviders(datastore);
      res.status(200).json({ status: 'success', data: providers });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getMarketCapabilities = async (req: Request, res: Response): Promise<void> => {
    try {
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      const capabilities = await this.service.getMarketCapabilities(datastore);
      res.status(200).json({ status: 'success', data: capabilities });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  setActiveCapabilityProvider = async (req: Request, res: Response): Promise<void> => {
    try {
      const { capability, providerCode } = req.body;
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      if (!capability || !providerCode) {
        res.status(400).json({ status: 'error', error: { message: 'capability y providerCode son requeridos' } });
        return;
      }
      const result = await this.service.setActiveMarketProvider(capability, providerCode, datastore);
      if (!result.success) {
        res.status(400).json({ status: 'error', error: { message: result.message } });
        return;
      }
      res.status(200).json({ status: 'success', data: result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  updateProviderCredentials = async (req: Request, res: Response): Promise<void> => {
    try {
      const code = String(req.params.code || '').toUpperCase().trim();
      if (!code) {
        res.status(400).json({ status: 'error', error: { message: 'El código del proveedor es requerido.' } });
        return;
      }
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      const body = req.body || {};

      const result = await this.service.validateAndUpdateProviderCredentials(code, body, datastore);

      if (!result.success) {
        const statusCode = result.conflict ? 409 : (result.statusCode || 400);
        res.status(statusCode).json({
          status: 'error',
          error: {
            message: result.message,
            reasonCode: result.reason || (result.conflict ? 'CONCURRENCY_CONFLICT' : 'INVALID_CREDENTIALS'),
            conflict: result.conflict ?? false,
            saved: result.saved ?? false,
            configured: result.configured ?? false,
            verified: false,
            keyVerified: result.keyVerified ?? null,
            contactStatus: result.contactStatus ?? null,
            operatorAuthorized: result.operatorAuthorized ?? null,
          },
        });
        return;
      }

      res.status(200).json({
        status: 'success',
        data: {
          code,
          message: result.message,
          saved: result.saved ?? true,
          configured: result.configured ?? true,
          verified: result.verified ?? false,
          keyVerified: result.keyVerified ?? null,
          contactStatus: result.contactStatus ?? null,
          operatorAuthorized: result.operatorAuthorized ?? null,
        },
      });
    } catch (err: any) {
      res.status(500).json({
        status: 'error',
        error: {
          message: err.message || 'Error actualizando credenciales',
          reasonCode: err.reasonCode || 'STORE_UNAVAILABLE',
        },
      });
    }
  };

  getCatalogs = async (req: Request, res: Response): Promise<void> => {
    try {
      const datastore = (req.headers['x-datastore-mode'] as any) || 'POSTGRES_SUPABASE';
      const key = req.params.key as string | undefined;
      if (key) {
        const cat = await this.service.getCatalogByKey(key, datastore);
        if (!cat) {
          res.status(404).json({ status: 'error', error: { message: `Catálogo '${key}' no encontrado` } });
          return;
        }
        res.status(200).json({ status: 'success', data: cat });
      } else {
        const list = await this.service.getAllCatalogs(datastore);
        res.status(200).json({ status: 'success', data: list });
      }
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };
}
