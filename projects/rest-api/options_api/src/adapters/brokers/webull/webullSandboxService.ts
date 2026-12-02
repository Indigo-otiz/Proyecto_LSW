import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../../../config/runtimeSettings.js';
import { randomUUID } from 'node:crypto';
import { signWebullRequest } from './signer.js';

export const WEBULL_SANDBOX_HOST = 'api.sandbox.webull.com';

/** Motivo verificable de una indisponibilidad de datos de mercado de Webull. El mensaje nunca incluye el cuerpo ni las credenciales. */
export type WebullMarketReason = 'CREDENTIALS_MISSING' | 'PROVIDER_REJECTED' | 'RATE_LIMITED' | 'PROVIDER_UNREACHABLE' | 'DATA_INCOMPLETE';
export class WebullMarketDataError extends Error {
  constructor(public readonly reasonCode: WebullMarketReason, message: string, public readonly httpStatus?: number) {
    super(message);
    this.name = 'WebullMarketDataError';
  }
}

/** Lo que Webull publica de la cotización; `null` = no publicado (no se rellena). */
export interface WebullSpotQuote {
  spotPriceCents: number;
  bidCents: number | null;
  askCents: number | null;
  timestamp: string | null;
}
const finitePositive = (x: unknown): number | null => { const n = typeof x === 'string' ? parseFloat(x) : typeof x === 'number' ? x : NaN; return Number.isFinite(n) && n > 0 ? n : null; };

// Rescue: preserve the provider's epoch-millisecond observation.
const webullEpochMs = (value: unknown): string | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0 || !Number.isFinite(new Date(n).getTime())) return null;
  return new Date(n).toISOString();
};

export interface WebullAccountDetectionResult {
  accountNumber: string;
  totalCashUSD: number;
  currency: string;
  verified: boolean;
  message: string;
}

export class WebullSandboxService {
  private static instance: WebullSandboxService;
  private constructor(private readonly runtimeSettings: RuntimeSettings = EMPTY_RUNTIME_SETTINGS) {}
  public static configure(settings: RuntimeSettings): void {
    WebullSandboxService.instance = new WebullSandboxService(settings);
  }

  public static getInstance(): WebullSandboxService {
    if (!WebullSandboxService.instance) {
      WebullSandboxService.instance = new WebullSandboxService();
    }
    return WebullSandboxService.instance;
  }

  /**
   * Consulta el host oficial Webull Sandbox https://api.sandbox.webull.com
   * firmando la solicitud con HMAC-SHA256 para validar credenciales y extraer cuenta.
   */
  public async detectAccount(appKey: string, appSecret: string): Promise<WebullAccountDetectionResult> {
    if (!appKey.trim() || !appSecret.trim()) throw new WebullMarketDataError('CREDENTIALS_MISSING', 'App Key y App Secret son requeridos');
    try {
      const { WebullPaperBrokerAdapter } = await import('./webullPaperAdapter.js');
      const account = await new WebullPaperBrokerAdapter({ runtimeSettings: this.runtimeSettings }).getAccount({ apiKey: appKey.trim(), secretKey: appSecret.trim(), paper: true });
      return { accountNumber: account.accountNumber, totalCashUSD: account.cashCents / 100, currency: account.currency, verified: true,
        message: 'Cuenta y caja leídas de Webull Sandbox Trading API. No acredita permisos para transmitir órdenes.' };
    } catch (err: any) {
      if (err?.message?.includes('IP_NOT_ALLOWED')) {
        throw new WebullMarketDataError('DATA_INCOMPLETE', 'Webull rechazó la verificación por IP no autorizada (IP_NOT_ALLOWED). Asegúrate de registrar tu IP pública en la consola de desarrollador de Webull OpenAPI.');
      }
      throw new WebullMarketDataError('DATA_INCOMPLETE', 'La cuenta Webull no pudo verificarse mediante Trading API; no se inventan cuenta ni saldo.');
    }
  }

  /**
   * Cotización spot de datos de mercado en Webull Sandbox. Devuelve únicamente lo que el proveedor publica:
   * sin precio utilizable no hay precio; bid y ask, solo si ambos vienen coherentes; la fecha de observación no
   * se interpreta ni se sustituye por la hora del equipo (`timestamp: null`). Un rechazo o un fallo es una
   * indisponibilidad explícita con motivo (`WebullMarketDataError`): nunca otro proveedor ni datos de ejemplo.
   */
  public async getSpotQuote(symbol: string, appKey?: string, appSecret?: string): Promise<WebullSpotQuote> {
    const sym = symbol.toUpperCase().trim();
    const data = await this.getMarketJson('/market-data/stocks/snapshots/list', { symbols: sym, category: 'US_STOCK' }, appKey, appSecret);
    const item = Array.isArray(data) ? data[0] : (Array.isArray(data?.data) ? data.data[0] : data);
    const price = finitePositive(item?.price ?? item?.latestPrice ?? item?.p);
    if (price === null) throw new WebullMarketDataError('DATA_INCOMPLETE', 'Webull no publicó un precio utilizable para la cotización.');
    const bid = finitePositive(item?.bid), ask = finitePositive(item?.ask);
    const coherent = bid !== null && ask !== null && ask >= bid;
    return {
      spotPriceCents: Math.round(price * 100),
      bidCents: coherent ? Math.round(bid * 100) : null,
      askCents: coherent ? Math.round(ask * 100) : null,
      timestamp: webullEpochMs(item?.last_trade_time),
    };
  }

  /**
   * Contratos de la cadena de opciones en Webull Sandbox, tal como los publicó el proveedor. Un rechazo, un fallo o
   * un cuerpo que no es una lista de contratos es una indisponibilidad explícita con motivo; no se crean strikes de
   * ejemplo ni se consulta a otro proveedor.
   */
  public async getOptionChain(
    symbol: string,
    appKey?: string,
    appSecret?: string,
    targetExpiration?: string,
    range?: { from?: string; to?: string }
  ): Promise<any[]> {
    const sym = symbol.toUpperCase().trim();
    const data = await this.getMarketJson('/trading/instruments/options/contracts/list', {
      category: 'US_OPTION',
      underlying_symbols: sym,
    }, appKey, appSecret);

    const rawList: any[] = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : null);
    if (!rawList) {
      throw new WebullMarketDataError('DATA_INCOMPLETE', 'Webull respondió sin una lista de contratos de opciones.');
    }

    const isAlreadyQuoted = rawList.some((c: any) => c.bid !== undefined || c.ask !== undefined);
    if (isAlreadyQuoted || rawList.length === 0) {
      return rawList;
    }

    let targetList: any[] = [];
    if (targetExpiration) {
      targetList = rawList.filter((c: any) => c.expiration_date === targetExpiration || c.expireDate === targetExpiration);
      if (targetList.length === 0) {
        return [];
      }
    } else if (range && (range.from || range.to)) {
      targetList = rawList.filter((c: any) => {
        const d = c.expiration_date || c.expireDate;
        if (!d) return false;
        if (range.from && d < range.from) return false;
        if (range.to && d > range.to) return false;
        return true;
      });
    } else {
      const expirations = [...new Set(rawList.map((c: any) => c.expiration_date || c.expireDate).filter(Boolean))].sort();
      const nearest = expirations[0];
      targetList = nearest ? rawList.filter((c: any) => (c.expiration_date || c.expireDate) === nearest) : rawList;
    }

    const chunks: string[][] = [];
    const maxContracts = 200;
    const contractsToFetch = targetList.slice(0, maxContracts);
    for (let i = 0; i < contractsToFetch.length; i += 20) {
      const batch = contractsToFetch.slice(i, i + 20).map((c: any) => c.symbol).filter(Boolean);
      if (batch.length > 0) chunks.push(batch);
    }

    if (chunks.length === 0) return [];

    const requestedSymbols = chunks.flat();
    let anyBatchFailed = false;
    const snapshotBatches = await Promise.all(
      chunks.map(async (symbolsChunk) => {
        try {
          const snapRes = await this.getMarketJson('/market-data/options/snapshots/list', {
            category: 'US_OPTION',
            symbols: symbolsChunk.join(','),
          }, appKey, appSecret);
          const list = Array.isArray(snapRes) ? snapRes : (Array.isArray(snapRes?.data) ? snapRes.data : []);
          if (list.length === 0) {
            anyBatchFailed = true;
          }
          return list;
        } catch {
          anyBatchFailed = true;
          return [];
        }
      })
    );

    if (anyBatchFailed) {
      throw new WebullMarketDataError('DATA_INCOMPLETE', 'No se pudieron recuperar las cotizaciones completas de la cadena de opciones (falló la consulta de snapshots).');
    }

    const allSnapshots = snapshotBatches.flat();
    if (allSnapshots.length === 0) {
      throw new WebullMarketDataError('DATA_INCOMPLETE', 'Webull no devolvió snapshots de cotización para los contratos seleccionados.');
    }

    const receivedSymbols = new Set(allSnapshots.map((snap: any) => snap.symbol).filter(Boolean));
    const missingSymbols = requestedSymbols.filter((sym) => !receivedSymbols.has(sym));
    if (missingSymbols.length > 0) {
      throw new WebullMarketDataError(
        'DATA_INCOMPLETE',
        `Webull devolvió una cadena incompleta: faltan cotizaciones para ${missingSymbols.length} contratos de ${requestedSymbols.length} solicitados.`
      );
    }

    const contractMap = new Map<string, any>(rawList.map((c: any) => [c.symbol, c]));
    return allSnapshots.map((snap: any) => {
      const meta = contractMap.get(snap.symbol);
      return {
        ...meta,
        ...snap,
        strike_price: snap.strike_price ?? meta?.strike_price,
        expiration_date: snap.expiration_date ?? meta?.expiration_date,
        option_type: snap.option_type ?? meta?.option_type,
      };
    });
  }

  /** GET firmado de solo lectura a un endpoint de datos de mercado. Sin credenciales por defecto ni respaldo. */
  private async getMarketJson(pathname: string, query: Record<string, string>, appKey?: string, appSecret?: string): Promise<any> {
    const key = appKey || this.runtimeSettings.get('WEBULL_APP_KEY');
    const secret = appSecret || this.runtimeSettings.get('WEBULL_APP_SECRET');
    if (!key || !secret) throw new WebullMarketDataError('CREDENTIALS_MISSING', 'Credenciales de Webull no configuradas.');

    const signed = signWebullRequest({
      appKey: key, appSecret: secret, host: WEBULL_SANDBOX_HOST, path: pathname, query,
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), nonce: randomUUID(),
    });
    const url = new URL(pathname, 'https://' + WEBULL_SANDBOX_HOST);
    url.search = new URLSearchParams(query).toString();

    let res: Response;
    try {
      res = await fetch(url, { method: 'GET', headers: signed.headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
    } catch {
      throw new WebullMarketDataError('PROVIDER_UNREACHABLE', 'No se pudo conectar con Webull.');
    }
    if (res.status === 401 || res.status === 403) throw new WebullMarketDataError('PROVIDER_REJECTED', `Webull rechazó la solicitud (HTTP ${res.status}).`, res.status);
    if (res.status === 429) throw new WebullMarketDataError('RATE_LIMITED', 'Webull respondió con límite de tasa (HTTP 429).', res.status);
    if (!res.ok) throw new WebullMarketDataError('PROVIDER_UNREACHABLE', `Webull respondió con error (HTTP ${res.status}).`, res.status);
    try {
      return await res.json();
    } catch {
      throw new WebullMarketDataError('DATA_INCOMPLETE', 'Webull respondió con un cuerpo que no es JSON.', res.status);
    }
  }
}
