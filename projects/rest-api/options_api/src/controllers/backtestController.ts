import type { Request, Response } from 'express';
import type { BacktestReasonCode } from '@sixseven/contracts';
import { BacktestBusyError, BacktestValidationError, type BacktestService } from '../services/backtest/backtestService.js';
import type { Datastore } from '../services/f2a/coreFeeds.js';
import { resolveRequestedDatastore } from '../security/accessToken.js';
import { createSafeLogger, type SafeLogger } from '../config/logger.js';

/** Causas atribuibles al proveedor: 503. Las demás describen los datos o la solicitud: 422 (BKT-16, BKT-17). */
const PROVIDER_REASONS: readonly BacktestReasonCode[] = ['PROVIDER_NOT_CONFIGURED', 'PROVIDER_NOT_SUPPORTED', 'CREDENTIALS_MISSING', 'RATE_LIMITED', 'PROVIDER_ERROR'];

/** Encabezado inválido = solicitud inválida, como en el resto de la API v2 (no se cae en silencio a PostgreSQL). */
class InvalidDatastoreError extends Error {}

function datastoreOf(req: Request): Datastore {
  const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode']);
  if (datastore === null) throw new InvalidDatastoreError();
  return datastore;
}

function isZodError(error: unknown): error is { issues: { path: PropertyKey[]; message: string }[] } {
  return typeof error === 'object' && error !== null && (error as { name?: string }).name === 'ZodError' && Array.isArray((error as { issues?: unknown }).issues);
}

/**
 * Simulación histórica de solo cálculo (`/api/v2/backtests`). Solo lectura de datos de mercado con credenciales
 * generales del catálogo; no persiste, no crea órdenes ni toca cuentas (BKT-16-B).
 */
export class BacktestController {
  constructor(private readonly service: BacktestService, private readonly logger: SafeLogger = createSafeLogger()) {}

  private async respond(res: Response, work: () => Promise<{ status: string; reasonCode?: BacktestReasonCode }>): Promise<void> {
    try {
      const result = await work();
      if (result.status === 'OK') {
        res.status(200).json(result);
        return;
      }
      res.status(PROVIDER_REASONS.includes(result.reasonCode!) ? 503 : 422).json(result);
    } catch (error) {
      if (isZodError(error)) {
        res.status(400).json({ status: 'ERROR', error: 'INVALID_REQUEST', details: error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })) });
        return;
      }
      if (error instanceof BacktestValidationError) {
        res.status(400).json({ status: 'ERROR', error: 'INVALID_REQUEST', details: error.issues });
        return;
      }
      if (error instanceof InvalidDatastoreError) {
        res.status(400).json({ status: 'ERROR', error: 'INVALID_REQUEST', details: [{ path: 'x-datastore-mode', message: 'Modo de almacén inválido.' }] });
        return;
      }
      if (error instanceof BacktestBusyError) {
        res.status(429).set('Retry-After', '10').json({ status: 'ERROR', error: 'BUSY', message: error.message });
        return;
      }
      // Registro seguro: solo acción y código público, nunca el mensaje ni la pila (pueden contener datos del proveedor).
      this.logger.log({ level: 'error', action: 'REQUEST_ERROR', code: 'INTERNAL_ERROR' });
      res.status(500).json({ status: 'ERROR', error: 'INTERNAL_ERROR', message: 'Error interno al calcular la simulación histórica.' });
    }
  }

  getContracts = async (req: Request, res: Response): Promise<void> => {
    const q = req.query;
    const input: Record<string, unknown> = {
      symbol: q.symbol,
      strategy: q.strategy,
      entryDate: q.entryDate,
      ...(q.premiumPolicy !== undefined ? { premiumPolicy: q.premiumPolicy } : {}),
      ...(q.strikeBand !== undefined ? { strikeBand: Number(q.strikeBand) } : {}),
      ...(q.riskFreeRate !== undefined ? { riskFreeRate: Number(q.riskFreeRate) } : {}),
      ...(q.realizedVolSessions !== undefined ? { realizedVolSessions: Number(q.realizedVolSessions) } : {}),
    };
    await this.respond(res, async () => this.service.contracts(input as never, datastoreOf(req)));
  };

  run = async (req: Request, res: Response): Promise<void> => {
    await this.respond(res, async () => this.service.run(req.body as never, datastoreOf(req)));
  };

  auto = async (req: Request, res: Response): Promise<void> => {
    await this.respond(res, async () => this.service.auto(req.body as never, datastoreOf(req)));
  };
}
