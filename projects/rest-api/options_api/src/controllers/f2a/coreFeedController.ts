import type { Request, Response } from 'express';
import type { CoreFeedService } from '../../services/f2a/coreFeeds.js';

// Parámetros EDUCATIVOS del modelo de noticias (no son datos del proveedor); se devuelven para que la UI los declare.
const DEFAULT_LOOKBACK_HOURS = 72;
const DEFAULT_FRESHNESS_SECONDS = 86_400;
/**
 * Política de cobertura del calendario de earnings (REQ-MFU-06/07). EXPERIMENTAL Y EDUCATIVA: no es validación
 * financiera ni autorización de trading. Aprobada por el responsable el 2026-11-19 con prueba de cobertura por
 * símbolo y horizonte de 120 días, por coherencia con la frescura ya aprobada en C05 1.1.0. El servicio NO tiene
 * valores propios para estos parámetros: sin política explícita no certifica ausencia.
 */
const EARNINGS_COVERAGE_POLICY = {
  policyId: 'SIXSEVEN-NWS-CALENDAR-COVERAGE-EXPERIMENTAL',
  version: '1.0.0',
  approvalRef: 'SIXSEVEN-NWS-CALENDAR-COVERAGE-EXPERIMENTAL-1.0.0 (no es una política financiera aprobada)',
  maxHorizonDays: 120,
  probeLookbackDays: 400,
} as const;

/** Solo lectura, datos generales con credenciales globales del servidor. No recibe ni usa credenciales de cuentas. */
export class CoreFeedController {
  constructor(private readonly service: CoreFeedService) {}

  getFeeds = async (req: Request, res: Response): Promise<void> => {
    const symbol = String(req.params.symbol ?? '').toUpperCase();
    const rawExpiration = req.query.expiration !== undefined ? String(req.query.expiration) : undefined;
    const expiration = rawExpiration !== undefined && rawExpiration !== '' ? rawExpiration.trim() : undefined;
    const contract = String(req.query.contract ?? '').toUpperCase();
    const spot = Number(req.query.spot);
    const datastore = String(req.headers['x-datastore-mode']) === 'MONGODB' ? 'MONGODB' : 'POSTGRES_SUPABASE';
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) {
      res.status(400).json({ status: 'error', error: { message: 'symbol es requerido y debe tener formato válido' } });
      return;
    }
    if (expiration !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(expiration)) {
      res.status(400).json({ status: 'error', error: { message: 'expiration debe tener formato YYYY-MM-DD cuando se especifica' } });
      return;
    }
    const parameters = {
      lookbackHours: DEFAULT_LOOKBACK_HOURS,
      freshnessLimitSeconds: DEFAULT_FRESHNESS_SECONDS,
      earningsCoverage: EARNINGS_COVERAGE_POLICY,
    };
    const [FUNDAMENTAL, INSTITUCIONAL, NOTICIAS, OPTION_VOLUME_HISTORY] = await Promise.all([
      this.service.fundamental(symbol, datastore),
      // INSTITUCIONAL: OI/volumen por strike del vencimiento del contrato OCC seleccionado y el spot observado.
      contract && spot > 0 && expiration ? this.service.institucional(symbol, expiration, contract, spot, datastore) : Promise.resolve(this.service.institucionalNotRequested()),
      this.service.noticias(symbol, expiration, parameters, datastore),
      // INS-04 por contrato: solo si la UI indica el contrato OCC seleccionado y el vencimiento de evaluación (REQ-MFU-01).
      contract && expiration ? this.service.optionVolumeHistory(contract, new Date().toISOString(), datastore) : Promise.resolve(null),
    ]);
    res.status(200).json({ status: 'success', data: { FUNDAMENTAL, INSTITUCIONAL, NOTICIAS, OPTION_VOLUME_HISTORY, parameters } });
  };
}
