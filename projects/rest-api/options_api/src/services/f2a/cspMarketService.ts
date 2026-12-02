import { finite, isoInstant, mapAlpacaSnapshot, mapWebullContract, mapYahooContract, pairWithUnpaired } from './chainMapping.js';
import { marketDay, type FeedReason } from './coreFeeds.js';
import { isAlpacaHost, PROCESS_QUOTA, ProviderQuotaError, quotaKey } from './providerQuota.js';
import { defaultExpiration, upcomingExpirations, compactExpiration } from './expirations.js';
import {UNCONFIGURED_SHARED_PERSISTENCE,type SharedPersistencePort,type ListedOrder} from './sharedPersistencePort.js';
import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../../config/runtimeSettings.js';
import { getDesignatedSecContact } from '../../config/envLoader.js';
import crypto from 'node:crypto';
import { calculateCspSimulationMetrics } from '@sixseven/quant-core/f2a';
import type { CspSimulationInput, SimulationSnapshot } from '@sixseven/contracts';
import type { F2ASimulationRepositoryPort } from '../../repositories/f2a/ports.js';
import { DualDatabaseManager } from '../../persistence/dualDatabaseManager.js';
import { getMarketCredentialsRepository, type IMarketCredentialsRepository, type MarketCredentials } from '../../persistence/marketCredentialsRepository.js';
import { safeDiagnostic } from '../../persistence/safeErrors.js';
import { SecEdgarAdapter } from './secEdgarAdapter.js';

export type { MarketOptionQuote, MarketChainStrike } from './chainMapping.js';
import type { MarketOptionQuote, MarketChainStrike } from './chainMapping.js';

export type SpotPriceBasis = 'LAST_TRADE' | 'QUOTE_MID' | 'DAILY_CLOSE';
export type MarketReason = FeedReason | 'OBSERVATION_AFTER_CUTOFF' | 'OBSERVATION_TIME_UNKNOWN' | 'NO_CURRENT_PRICE';

/**
 * bid/ask `null` = el proveedor no los publicó (no se inventa un diferencial alrededor del último precio).
 * Procedencia (MDS-05): `priceBasis`, `feed`, los instantes originales y `capturedAt` (corte de la lectura) solo se
 * entregan cuando el proveedor publica la fecha del dato; `timestamp` es alias de `observedAt` durante la transición.
 */
export interface SpotQuote {
  symbol: string; spotPriceCents: number; bidCents: number | null; askCents: number | null; timestamp: string; source: string;
  provider?: string;
  priceBasis?: SpotPriceBasis;
  feed?: string;
  observedAt?: string;
  tradeObservedAt?: string | null;
  quoteObservedAt?: string | null;
  capturedAt?: string;
}

/** Dato de mercado no disponible con motivo verificable; nunca se sustituye por otro proveedor. */
export class MarketUnavailableError extends Error {
  constructor(message: string, public readonly reasonCode: MarketReason, public readonly provider: string, public readonly retryAt?: string) {
    super(message);
  }
}

export interface ChainFilters { expiration?: string; expirationFrom?: string; expirationTo?: string }

/** COMPLETE = token agotado dentro del máximo para los filtros declarados; no significa que todos los contratos coticen. */
export interface ChainCoverage {
  status: 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN';
  reason?: 'PAGE_LIMIT_REACHED';
  pagesFetched: number; maxPages: number;
  /** 0 = el proveedor no pagina por tamaño. */
  pageSize: number;
  contractsReceived: number;
  withoutQuote: number;
  withoutGreeks: number;
  unpaired: number;
  filters: ChainFilters;
}

export const CHAIN_PAGE_SIZE = 1000;
export const CHAIN_MAX_PAGES = 2;
const YAHOO_MAX_EXPIRATIONS = 4;

export interface OptionChainOutcome {
  strikes: MarketChainStrike[];
  source: string;
  /** Vencimientos publicados por el proveedor u observados en sus contratos (YYYY-MM-DD). Nunca calculados para uso negociable. */
  expirations?: string[];
  expirationsSource?: 'PROVIDER_PUBLISHED' | 'OBSERVED_IN_CHAIN' | 'EDUCATIONAL_MODEL';
  /** Referencia educativa calculada (viernes/tercer viernes); NO son contratos listados. */
  educationalCalendar?: string[];
  /** Contratos cotizados cuya pata opuesta no cotiza. La pata ausente no se crea. */
  unpaired: MarketOptionQuote[];
  coverage: ChainCoverage;
  provider: string;
}

export interface SpotSelection {
  spotPriceCents: number; priceBasis: SpotPriceBasis; observedAt: string;
  tradeObservedAt: string | null; quoteObservedAt: string | null; bidCents: number | null; askCents: number | null;
}

/**
 * Precedencia determinista del spot (P-1a): depende solo de las fechas publicadas y del corte `capturedAt`.
 * Elegible = precio válido y fecha publicada no posterior al corte. Mismo día de mercado → LAST_TRADE; cotización de
 * un día posterior → QUOTE_MID. Los cierres de barra y el bid o el ask aislados no son fuente del spot.
 */
export function selectSpot(snap: any, capturedAt: string): SpotSelection | { unavailable: 'OBSERVATION_AFTER_CUTOFF' | 'OBSERVATION_TIME_UNKNOWN' | 'NO_CURRENT_PRICE' } {
  const cutoff = Date.parse(capturedAt);
  const tp = finite(snap?.latestTrade?.p), bp = finite(snap?.latestQuote?.bp), ap = finite(snap?.latestQuote?.ap);
  const tradeAt = isoInstant(snap?.latestTrade?.t), quoteAt = isoInstant(snap?.latestQuote?.t);
  const state = (priced: boolean, at: string | null) => (!priced ? 'NONE' : at === null ? 'UNDATED' : Date.parse(at) > cutoff ? 'AFTER' : 'ELIGIBLE');
  const trade = state(tp !== null && tp > 0, tradeAt);
  const quote = state(bp !== null && ap !== null && bp > 0 && ap > 0 && ap >= bp, quoteAt);
  let basis: SpotPriceBasis;
  if (trade === 'ELIGIBLE' && quote === 'ELIGIBLE') basis = marketDay(new Date(quoteAt!)) > marketDay(new Date(tradeAt!)) ? 'QUOTE_MID' : 'LAST_TRADE';
  else if (trade === 'ELIGIBLE') basis = 'LAST_TRADE';
  else if (quote === 'ELIGIBLE') basis = 'QUOTE_MID';
  else return { unavailable: trade === 'AFTER' || quote === 'AFTER' ? 'OBSERVATION_AFTER_CUTOFF' : trade === 'UNDATED' || quote === 'UNDATED' ? 'OBSERVATION_TIME_UNKNOWN' : 'NO_CURRENT_PRICE' };
  return {
    spotPriceCents: basis === 'LAST_TRADE' ? Math.round(tp! * 100) : Math.round(((bp! + ap!) / 2) * 100),
    priceBasis: basis,
    observedAt: basis === 'LAST_TRADE' ? tradeAt! : quoteAt!,
    tradeObservedAt: tradeAt, quoteObservedAt: quoteAt,
    bidCents: bp !== null && bp > 0 ? Math.round(bp * 100) : null,
    askCents: ap !== null && ap > 0 ? Math.round(ap * 100) : null,
  };
}

const SPOT_UNAVAILABLE_TEXT = {
  OBSERVATION_AFTER_CUTOFF: 'los únicos datos utilizables están fechados después del corte de la lectura; no se recortan',
  OBSERVATION_TIME_UNKNOWN: 'el proveedor no publicó la fecha de observación del precio; no se le asigna la hora actual',
  NO_CURRENT_PRICE: 'el proveedor no publicó última operación ni cotización bid/ask coherente; un cierre de barra no es precio actual',
} as const;

const httpReason = (status: number): MarketReason => (status === 401 || status === 403 ? 'PROVIDER_REJECTED' : 'PROVIDER_UNREACHABLE');
const YAHOO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Yahoo Finance Crumb/Cookie Cache
let cachedYahooCookie: string | null = null;
let cachedYahooCrumb: string | null = null;
let cachedYahooTimestamp = 0;

export async function getYahooCrumb(forceRefresh = false): Promise<{ cookie: string; crumb: string }> {
  const now = Date.now();
  if (!forceRefresh && cachedYahooCookie && cachedYahooCrumb && now - cachedYahooTimestamp < 3600000) {
    return { cookie: cachedYahooCookie, crumb: cachedYahooCrumb };
  }
  try {
    const cookieRes = await fetch('https://fc.yahoo.com', {
      headers: {
        'User-Agent': YAHOO_UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'manual',
    });
    const getSetCookie = (cookieRes.headers as any)?.getSetCookie?.bind(cookieRes.headers);
    const rawCookies: string[] = getSetCookie
      ? getSetCookie()
      : [cookieRes.headers?.get('set-cookie') ?? ''];
    const cookie = rawCookies.map((c: string) => (c ? (c.split(';')[0] ?? '') : '').trim()).filter(Boolean).join('; ');
    if (!cookie) {
      throw new Error('[YAHOO_FINANCE] No se pudo obtener cookie de sesión.');
    }
    let crumb = '';
    const endpoints = [
      'https://query2.finance.yahoo.com/v1/test/getcrumb',
      'https://query1.finance.yahoo.com/v1/test/getcrumb',
    ];
    for (const ep of endpoints) {
      try {
        const crumbRes = await fetch(ep, {
          headers: {
            'User-Agent': YAHOO_UA,
            'Cookie': cookie,
            'Accept': 'text/plain, */*',
            'Referer': 'https://finance.yahoo.com/',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        if (crumbRes.ok) {
          const txt = (await crumbRes.text()).trim();
          if (txt && !txt.includes('Unauthorized') && !txt.includes('error') && !txt.includes('{')) {
            crumb = txt;
            break;
          }
        }
      } catch {}
    }
    if (!crumb) {
      throw new Error('[YAHOO_FINANCE] No se pudo validar crumb de acceso.');
    }
    cachedYahooCookie = cookie;
    cachedYahooCrumb = crumb;
    cachedYahooTimestamp = now;
    return { cookie, crumb };
  } catch (err: any) {
    cachedYahooCookie = null;
    cachedYahooCrumb = null;
    throw err;
  }
}

export class CspMarketService {
  constructor(
    private readonly simulationRepo: F2ASimulationRepositoryPort,
    private readonly runtimeSettings: RuntimeSettings = EMPTY_RUNTIME_SETTINGS,
    private readonly persistence: SharedPersistencePort = UNCONFIGURED_SHARED_PERSISTENCE,
    private readonly clock: () => Date = () => new Date(),
    private readonly credentialsRepo?: IMarketCredentialsRepository
  ) {}

  private getCredsRepo(): IMarketCredentialsRepository {
    return this.credentialsRepo ?? getMarketCredentialsRepository();
  }

  /** `fetch` global con bloqueo de cuota por host y credencial (P-9). No reintenta. */
  private async providerFetch(provider: string, credential: string | undefined, url: string, init?: RequestInit): Promise<Response> {
    const host = new URL(url).host;
    const clave = quotaKey(host, credential);
    const blocked = PROCESS_QUOTA.bloqueadoHasta(clave, this.clock().getTime());
    if (blocked !== null) throw new ProviderQuotaError('PROVIDER_QUOTA_EXHAUSTED', provider, new Date(blocked).toISOString());
    const res = await fetch(url, init);
    if (res.status === 429) {
      const until = PROCESS_QUOTA.registrar429(clave, isAlpacaHost(host), res.headers, this.clock().getTime());
      throw new ProviderQuotaError('RATE_LIMITED', provider, new Date(until).toISOString());
    }
    return res;
  }

  /** Convierte cualquier fallo en «no disponible» con motivo, conservando el texto y el motivo original si lo hay. */
  private unavailable(provider: string, prefix: string, err: any): MarketUnavailableError {
    // Motivo propio del error (indisponibilidad tipificada, cuota o adaptador de Webull); cualquier otro fallo es PROVIDER_UNREACHABLE.
    const typed = typeof err?.reasonCode === 'string';
    return new MarketUnavailableError(`[${provider}] ${prefix}: ${err?.message ?? err}. Sin fallback silencioso (D05).`,
      typed ? err.reasonCode : 'PROVIDER_UNREACHABLE', provider, typed ? err.retryAt : undefined);
  }

  getMarketDataProviders(...args: Parameters<SharedPersistencePort['getMarketDataProviders']>) { return this.persistence.getMarketDataProviders(...args); }
  getMarketCapabilities(...args: Parameters<SharedPersistencePort['getMarketCapabilities']>) { return this.persistence.getMarketCapabilities(...args); }
  setActiveMarketProvider(...args: Parameters<SharedPersistencePort['setActiveMarketProvider']>) { return this.persistence.setActiveMarketProvider(...args); }
  getCatalogByKey(...args: Parameters<SharedPersistencePort['getCatalogByKey']>) { return this.persistence.getCatalogByKey(...args); }
  getAllCatalogs(...args: Parameters<SharedPersistencePort['getAllCatalogs']>) { return this.persistence.getAllCatalogs(...args); }

  /**
   * Valida credenciales generales de mercado mediante una consulta de solo lectura
   * antes de persistirlas, y aplica PATCH parcial conservando valores omitidos (W-94-UPDATE-PARCIAL).
   * Rectificación de C-94-AUTH: No se requiere autenticación de usuario.
   */
  async validateAndUpdateProviderCredentials(
    providerCode: string,
    credentials: Record<string, unknown>,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<{
    success: boolean;
    saved?: boolean | undefined;
    configured?: boolean | undefined;
    verified?: boolean | undefined;
    keyVerified?: boolean | null | undefined;
    contactStatus?: 'OPERATOR_APPROVED' | 'DECLARED_NOT_ACCREDITED' | 'VALID_FORMAT_PENDING_OPERATOR_APPROVAL' | 'INVALID' | null | undefined;
    operatorAuthorized?: boolean | null | undefined;
    conflict?: boolean | undefined;
    statusCode?: number | undefined;
    reason?: string | undefined;
    message: string;
  }> {
    const code = providerCode.toUpperCase().trim();
    const repo = this.getCredsRepo();

    // 1. Obtener credenciales existentes para merge (PATCH parcial)
    // ESTRICTO W-94-PATCH-READ: Si falla la lectura previa de la BD activa, fallar cerrado de inmediato
    let existing: MarketCredentials = {};
    try {
      existing = await repo.getGeneralMarketCredentials(code, datastore);
    } catch (readErr: unknown) {
      console.warn('Error leyendo credenciales previas para validación y merge:', safeDiagnostic(readErr));
      return {
        success: false,
        saved: false,
        configured: false,
        verified: false,
        keyVerified: null,
        statusCode: 500,
        reason: 'STORE_UNAVAILABLE',
        message: 'No se pudo leer la configuración previa del almacén activo.',
      };
    }

    const merged: Record<string, unknown> = {
      ...existing,
      ...(typeof credentials['apiKey'] === 'string' && credentials['apiKey'].trim() ? { apiKey: credentials['apiKey'].trim() } : {}),
      ...(typeof credentials['secretKey'] === 'string' && credentials['secretKey'].trim() ? { secretKey: credentials['secretKey'].trim() } : {}),
      ...(typeof credentials['contact'] === 'string' && credentials['contact'].trim() ? { contact: credentials['contact'].trim() } : {}),
      ...(typeof credentials['baseUrl'] === 'string' && credentials['baseUrl'].trim() ? { baseUrl: credentials['baseUrl'].trim() } : {}),
      ...(typeof credentials['userAgent'] === 'string' && credentials['userAgent'].trim() ? { userAgent: credentials['userAgent'].trim() } : {}),
      ...(typeof credentials['authType'] === 'string' && credentials['authType'].trim() ? { authType: credentials['authType'].trim() } : {}),
      ...(typeof credentials['operatorAuthorized'] === 'boolean' ? { operatorAuthorized: credentials['operatorAuthorized'] } : {}),
      ...(typeof credentials['operatorApproved'] === 'boolean' ? { operatorAuthorized: credentials['operatorApproved'] } : {}),
    };

    // 2. Validación de credenciales según el proveedor
    // Para SEC_EDGAR: No usa API key (PUBLIC_NO_AUTH), pero exige contacto institucional real y autorizado (W-94-SEC-CONTACT y WARNING 1).
    if (code === 'SEC_EDGAR') {
      const contact = typeof merged['contact'] === 'string' ? merged['contact'].trim() : '';
      const secAdapter = new SecEdgarAdapter();
      const hasValidFormat = secAdapter.hasValidContactFormat(contact);

      if (!hasValidFormat) {
        return {
          success: false,
          saved: false,
          configured: false,
          verified: false,
          keyVerified: null,
          contactStatus: 'INVALID',
          operatorAuthorized: false,
          statusCode: 400,
          reason: 'INVALID_CONTACT',
          message: 'SEC EDGAR requiere un contacto institucional real autorizado (email corporativo válido configurado por el equipo).',
        };
      }

      // WARNING 1: La ruta de credenciales generales no requiere autenticación de usuario;
      // por tanto, una llamada anónima con operatorAuthorized:true NO acredita aprobación.
      // La acreditación exige designación explícita mediante canal de configuración del equipo (SEC_EDGAR_DESIGNATED_CONTACT).
      const designatedContact = getDesignatedSecContact().toLowerCase();
      const isDesignatedByTeam = Boolean(
        designatedContact &&
        contact.toLowerCase() === designatedContact
      );

      const operatorAuthorized = isDesignatedByTeam;
      const contactStatus = operatorAuthorized ? 'OPERATOR_APPROVED' : 'DECLARED_NOT_ACCREDITED';

      merged['contact'] = contact;
      merged['authType'] = 'PUBLIC_NO_AUTH';
      merged['operatorAuthorized'] = operatorAuthorized;
      merged['contactStatus'] = contactStatus;
      delete merged['operatorApproved'];

      const saveRes = await repo.updateProviderCredentials(code, merged, datastore);
      if (!saveRes.success) {
        return {
          success: false,
          saved: false,
          configured: false,
          verified: false,
          keyVerified: null,
          contactStatus,
          operatorAuthorized,
          conflict: saveRes.conflict,
          statusCode: saveRes.conflict ? 409 : 400,
          reason: saveRes.reasonCode || 'UPDATE_FAILED',
          message: saveRes.message || 'Error guardando configuración de SEC EDGAR en la base de datos activa.',
        };
      }
      return {
        success: true,
        saved: true,
        configured: true,
        verified: false, // WARNING 2: No se ejecutó sondeo de API key en vivo
        keyVerified: null,
        contactStatus,
        operatorAuthorized,
        message: operatorAuthorized
          ? 'Contacto institucional de SEC EDGAR formalmente acreditado mediante designación del equipo.'
          : 'Contacto de SEC EDGAR guardado como declarado (no acreditado). Tráfico externo hacia la SEC permanece bloqueado sin designación explícita del equipo.',
      };
    }

    const apiKey = typeof merged['apiKey'] === 'string' ? merged['apiKey'].trim() : '';
    const secretKey = typeof merged['secretKey'] === 'string' ? merged['secretKey'].trim() : '';

    if (!apiKey) {
      return {
        success: false,
        saved: false,
        configured: false,
        verified: false,
        keyVerified: null,
        statusCode: 400,
        reason: 'CREDENTIALS_MISSING',
        message: `Se requiere API Key para configurar ${code}.`,
      };
    }

    // Comprobar si se trata de un alta o sustitución de clave frente a una actualización exclusiva de metadatos (W-94-FIRST-SAVE)
    const existingApiKey = typeof existing['apiKey'] === 'string' && existing['apiKey'].trim() ? existing['apiKey'].trim() : undefined;
    const existingSecretKey = typeof existing['secretKey'] === 'string' && existing['secretKey'].trim() ? existing['secretKey'].trim() : undefined;

    const incomingApiKey = typeof credentials['apiKey'] === 'string' && credentials['apiKey'].trim()
      ? credentials['apiKey'].trim()
      : typeof credentials['appKey'] === 'string' && credentials['appKey'].trim()
        ? credentials['appKey'].trim()
        : undefined;

    const incomingSecretKey = typeof credentials['secretKey'] === 'string' && credentials['secretKey'].trim()
      ? credentials['secretKey'].trim()
      : typeof credentials['appSecret'] === 'string' && credentials['appSecret'].trim()
        ? credentials['appSecret'].trim()
        : undefined;

    const isApiKeyChanged = incomingApiKey !== undefined && incomingApiKey !== existingApiKey;
    const isSecretKeyChanged = incomingSecretKey !== undefined && incomingSecretKey !== existingSecretKey;
    const isKeyAddedOrChanged = isApiKeyChanged || isSecretKeyChanged;

    const isMetadataOnly = !isKeyAddedOrChanged && existingApiKey !== undefined;

    if (isMetadataOnly) {
      // Modificación exclusiva de metadatos (ej. baseUrl) con clave preexistente:
      // Se guarda directamente sin realizar sondeo externo innecesario (W-94-FIRST-SAVE).
      const saveRes = await repo.updateProviderCredentials(code, merged, datastore);
      if (!saveRes.success) {
        return {
          success: false,
          saved: false,
          configured: false,
          verified: false,
          keyVerified: null,
          conflict: saveRes.conflict,
          statusCode: saveRes.conflict ? 409 : 400,
          reason: saveRes.reasonCode || 'UPDATE_FAILED',
          message: saveRes.message || 'Error guardando metadatos en la base de datos activa.',
        };
      }
      return {
        success: true,
        saved: true,
        configured: true,
        verified: false, // WARNING 2: Sondeo live omitido por modificación exclusiva de metadatos
        keyVerified: null,
        message: `Metadatos de ${code} actualizados en ${datastore} (sin re-validación de clave existente).`,
      };
    }

    // 3. Verificación de solo lectura contra el proveedor (Read-only live validation de primer guardado o sustitución)
    let verified = false;
    try {
      if (code === 'ALPACA') {
        if (!secretKey) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'CREDENTIALS_MISSING',
            message: 'Alpaca requiere tanto API Key como Secret Key.',
          };
        }
        const res = await this.providerFetch(
          'ALPACA',
          apiKey,
          'https://data.alpaca.markets/v1beta1/options/snapshots/AAPL?limit=1',
          {
            headers: {
              'APCA-API-KEY-ID': apiKey,
              'APCA-API-SECRET-KEY': secretKey,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(5000),
          }
        );
        if (res.status === 401 || res.status === 403) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'INVALID_CREDENTIALS',
            message: 'Alpaca rechazó las credenciales ingresadas (401/403).',
          };
        }
        if (res.status === 429) {
          return {
            success: false,
            verified: false,
            statusCode: 429,
            reason: 'RATE_LIMITED',
            message: 'Límite de tasa excedido en verificación con Alpaca (429).',
          };
        }
        if (!res.ok) {
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: `Alpaca respondió con código de error ${res.status}.`,
          };
        }
        let alpacaBody: any;
        try {
          alpacaBody = await res.json();
        } catch {
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: 'Respuesta no estructurada de Alpaca.',
          };
        }
        // Examen positivo genuino: descartar 200 con error semántico
        if (alpacaBody?.error || (typeof alpacaBody?.code === 'number' && alpacaBody.code >= 400)) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'INVALID_CREDENTIALS',
            message: 'Alpaca devolvió un error semántico de credenciales en la respuesta.',
          };
        }
        if (!alpacaBody?.snapshots && !alpacaBody?.snapshot && !alpacaBody?.latestTrade && !alpacaBody?.bars) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'VERIFICATION_FAILED',
            message: 'Alpaca no entregó los datos mínimos esperados en la prueba de solo lectura.',
          };
        }
        verified = true;
      } else if (code === 'FINNHUB') {
        const res = await this.providerFetch(
          'FINNHUB',
          apiKey,
          `https://finnhub.io/api/v1/quote?symbol=AAPL&token=${encodeURIComponent(apiKey)}`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (res.status === 401 || res.status === 403) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'INVALID_CREDENTIALS',
            message: 'Finnhub rechazó la clave de API ingresada (401/403).',
          };
        }
        if (res.status === 429) {
          return {
            success: false,
            verified: false,
            statusCode: 429,
            reason: 'RATE_LIMITED',
            message: 'Límite de tasa excedido en verificación con Finnhub (429).',
          };
        }
        if (!res.ok) {
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: `Finnhub respondió con código de error ${res.status}.`,
          };
        }
        let finnhubBody: any;
        try {
          finnhubBody = await res.json();
        } catch {
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: 'Respuesta no estructurada de Finnhub.',
          };
        }
        // Examen positivo genuino: cotización numérica válida y sin objeto error
        if (finnhubBody?.error || typeof finnhubBody?.c !== 'number' || finnhubBody.c <= 0) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'INVALID_CREDENTIALS',
            message: 'Finnhub devolvió una cotización nula o error semántico de clave API.',
          };
        }
        verified = true;
      } else if (code === 'FRED') {
        const res = await this.providerFetch(
          'FRED',
          apiKey,
          `https://api.stlouisfed.org/fred/series/observations?series_id=DGS10&api_key=${encodeURIComponent(apiKey)}&file_type=json&limit=1`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'INVALID_CREDENTIALS',
            message: 'FRED rechazó la clave de API ingresada.',
          };
        }
        if (res.status === 429) {
          return {
            success: false,
            verified: false,
            statusCode: 429,
            reason: 'RATE_LIMITED',
            message: 'Límite de tasa en FRED.',
          };
        }
        if (!res.ok) {
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: `FRED respondió con código de error ${res.status}.`,
          };
        }
        let fredBody: any;
        try {
          fredBody = await res.json();
        } catch {
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: 'Respuesta no estructurada de FRED.',
          };
        }
        // Examen positivo genuino: array de observaciones no vacío y sin error_code
        if (fredBody?.error_code || fredBody?.error_message || !Array.isArray(fredBody?.observations) || fredBody.observations.length === 0) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'INVALID_CREDENTIALS',
            message: 'FRED devolvió un error semántico o ninguna observación válida.',
          };
        }
        verified = true;
      } else if (code === 'WEBULL') {
        if (!secretKey) {
          return {
            success: false,
            verified: false,
            statusCode: 400,
            reason: 'CREDENTIALS_MISSING',
            message: 'Webull requiere tanto App Key como App Secret.',
          };
        }
        const { WebullSandboxService } = await import('../../adapters/brokers/webull/webullSandboxService.js');
        const webullService = WebullSandboxService.getInstance();
        try {
          const quote = await webullService.getSpotQuote('AAPL', apiKey, secretKey);
          if (!quote || typeof quote.spotPriceCents !== 'number' || quote.spotPriceCents <= 0) {
            return {
              success: false,
              verified: false,
              statusCode: 400,
              reason: 'INVALID_CREDENTIALS',
              message: 'Webull no devolvió una cotización válida en la prueba de solo lectura.',
            };
          }
          verified = true;
        } catch (webullErr: any) {
          if (webullErr.reasonCode === 'PROVIDER_REJECTED' || webullErr.status === 401 || webullErr.status === 403) {
            return {
              success: false,
              verified: false,
              statusCode: 400,
              reason: 'INVALID_CREDENTIALS',
              message: 'Webull rechazó las credenciales ingresadas.',
            };
          }
          if (webullErr.reasonCode === 'RATE_LIMITED' || webullErr.status === 429) {
            return {
              success: false,
              verified: false,
              statusCode: 429,
              reason: 'RATE_LIMITED',
              message: 'Límite de tasa en Webull.',
            };
          }
          return {
            success: false,
            verified: false,
            statusCode: 502,
            reason: 'PROVIDER_UNREACHABLE',
            message: 'Error de comunicación con Webull durante la verificación.',
          };
        }
      } else {
        return {
          success: false,
          verified: false,
          statusCode: 400,
          reason: 'PROVIDER_NOT_SUPPORTED',
          message: `Proveedor ${code} no encontrado o no soportado en el almacén.`,
        };
      }
    } catch (verifErr: any) {
      if (verifErr instanceof ProviderQuotaError) {
        return {
          success: false,
          verified: false,
          statusCode: 429,
          reason: verifErr.reasonCode,
          message: `Proveedor ${code} bloqueado por cuota.`,
        };
      }
      return {
        success: false,
        verified: false,
        statusCode: 502,
        reason: 'PROVIDER_UNREACHABLE',
        message: `No se pudo contactar al proveedor ${code} para verificar credenciales.`,
      };
    }

    if (!verified) {
      return {
        success: false,
        saved: false,
        configured: false,
        verified: false,
        keyVerified: false,
        statusCode: 400,
        reason: 'VERIFICATION_FAILED',
        message: `La verificación de credenciales con ${code} no fue exitosa.`,
      };
    }

    const saveRes = await repo.updateProviderCredentials(code, merged, datastore);
    if (!saveRes.success) {
      return {
        success: false,
        saved: false,
        configured: false,
        verified: false,
        keyVerified: true,
        conflict: saveRes.conflict,
        statusCode: saveRes.conflict ? 409 : 400,
        reason: saveRes.reasonCode || 'UPDATE_FAILED',
        message: saveRes.message || `Error al guardar credenciales de ${code} en ${datastore}.`,
      };
    }
    return {
      success: true,
      saved: true,
      configured: true,
      verified: true,
      keyVerified: true,
      message: `Credenciales de ${code} validadas y guardadas en ${datastore}.`,
    };
  }

  calculateCsp(input: CspSimulationInput) {
    return calculateCspSimulationMetrics(input);
  }

  async saveSnapshot(ownerRef: string, input: CspSimulationInput, note?: string): Promise<SimulationSnapshot> {
    const result = this.calculateCsp(input);
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const snapshot: SimulationSnapshot = {
      id,
      ownerRef,
      strategyType: 'CASH_SECURED_PUT',
      symbol: input.symbol,
      input: { ...input },
      result: { ...result },
      note,
      createdAt,
    };

    return this.simulationRepo.saveSnapshot(snapshot);
  }

  async getSnapshotById(id: string): Promise<SimulationSnapshot | null> {
    return this.simulationRepo.findById(id);
  }

  async getOptionChain(
    underlying: string,
    spotPriceCents: number = 22423,
    preferLive: boolean = true,
    provider: string = 'ALPACA',
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB' = 'POSTGRES_SUPABASE',
    injectedCreds?: { apiKey?: string; secretKey?: string },
    expiration?: string,
    range?: { from: string; to: string }
  ): Promise<OptionChainOutcome> {
    const outcome = await this.fetchOptionChain(underlying, spotPriceCents, preferLive, provider, datastore, injectedCreds, expiration, range);
    // Solo vencimientos publicados por el proveedor (o presentes en los contratos recibidos). El calendario
    // calculado (`upcomingExpirations`) es referencia educativa y se entrega aparte; no genera contratos negociables.
    const published = outcome.expirations?.length ? outcome.expirations : undefined;
    const seen = new Set<string>();
    for (const r of outcome.strikes) { seen.add(r.call.expirationDate); seen.add(r.put.expirationDate); }
    for (const q of outcome.unpaired) seen.add(q.expirationDate);
    const expirations = published ?? [...seen].sort();
    return {
      ...outcome, expirations,
      expirationsSource: outcome.source === 'BENCHMARK_MODEL' ? 'EDUCATIONAL_MODEL' : published ? 'PROVIDER_PUBLISHED' : 'OBSERVED_IN_CHAIN',
      educationalCalendar: upcomingExpirations(),
    };
  }

  /** Modelo educativo calculado (no live); se rotula BENCHMARK_MODEL y no es una cadena de proveedor. */
  private benchmarkChain(sym: string, spotPriceCents: number, expDate: string, filters: ChainFilters): OptionChainOutcome {
    const spot = spotPriceCents / 100;
    const baseK = Math.round(spot / 5) * 5;
    const strikes = [baseK - 20, baseK - 15, baseK - 10, baseK - 5, baseK, baseK + 5, baseK + 10, baseK + 15, baseK + 20];
    const expClean = compactExpiration(expDate);
    const benchmarkRows: MarketChainStrike[] = strikes.map((k) => {
      const strikeCents = k * 100;
      const strikeStr = String(k * 1000).padStart(8, '0');
      const callMid = Math.max(100, Math.round((Math.max(0, spot - k) + 4.5) * 100));
      const putMid = Math.max(100, Math.round((Math.max(0, k - spot) + 4.2) * 100));
      return {
        strikeCents,
        call: {
          symbol: `${sym}${expClean}C${strikeStr}`, underlying: sym, strikeCents, expirationDate: expDate, optionType: 'CALL',
          bidCents: callMid - 5, askCents: callMid + 5, midCents: callMid, impliedVolatility: 0.265, delta: spot > k ? 0.65 : 0.35, quoteObservedAt: null,
        },
        put: {
          symbol: `${sym}${expClean}P${strikeStr}`, underlying: sym, strikeCents, expirationDate: expDate, optionType: 'PUT',
          bidCents: putMid - 5, askCents: putMid + 5, midCents: putMid, impliedVolatility: 0.275, delta: spot < k ? -0.68 : -0.32, quoteObservedAt: null,
        },
      };
    });
    return {
      strikes: benchmarkRows, source: 'BENCHMARK_MODEL', unpaired: [], provider: 'BENCHMARK_MODEL',
      coverage: { status: 'UNKNOWN', pagesFetched: 0, maxPages: 0, pageSize: 0, contractsReceived: 0, withoutQuote: 0, withoutGreeks: 0, unpaired: 0, filters },
    };
  }

  /** Empareja lo cotizado, aplica el rango pedido y arma la cobertura declarada. */
  private chainOutcome(
    provider: string, source: string, received: number, quoted: MarketOptionQuote[], filters: ChainFilters, range: { from: string; to: string } | undefined,
    pages: { status: ChainCoverage['status']; reason?: 'PAGE_LIMIT_REACHED'; pagesFetched: number; maxPages: number; pageSize: number },
    expirations?: string[],
  ): OptionChainOutcome {
    // MDS-01: solo contratos cuyo vencimiento esté en el rango pedido, aunque el proveedor no lo filtre.
    const inRange = range ? quoted.filter((q) => q.expirationDate >= range.from && q.expirationDate <= range.to) : quoted;
    const { rows, unpaired } = pairWithUnpaired(inRange);
    return {
      strikes: rows, unpaired, source, provider,
      expirations: expirations ?? [...new Set(inRange.map((q) => q.expirationDate))].sort(),
      coverage: {
        ...pages,
        contractsReceived: received,
        withoutQuote: received - quoted.length,
        withoutGreeks: inRange.filter((q) => q.impliedVolatility === null || q.delta === null).length,
        unpaired: unpaired.length,
        filters,
      },
    };
  }

  private async fetchOptionChain(
    underlying: string,
    spotPriceCents: number,
    preferLive: boolean,
    provider: string,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB',
    injectedCreds: { apiKey?: string; secretKey?: string } | undefined,
    expiration: string | undefined,
    range: { from: string; to: string } | undefined
  ): Promise<OptionChainOutcome> {
    const sym = underlying.toUpperCase().trim();
    const activeProvider = provider.toUpperCase().trim();
    const filters: ChainFilters = range ? { expirationFrom: range.from, expirationTo: range.to } : expiration ? { expiration } : {};

    // Vencimiento por defecto calculado (antes fijo); el solicitado, si es válido, tiene prioridad.
    if (!preferLive) return this.benchmarkChain(sym, spotPriceCents, expiration ?? defaultExpiration(), filters);

    // 1. YAHOO FINANCE (Sin claves requeridas, datos públicos)
    if (activeProvider === 'YAHOO_FINANCE') {
      try {
        let { cookie, crumb } = await getYahooCrumb();
        const get = async (date: string | undefined) => {
          const dateParam = date ? `&date=${Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000)}` : '';
          const url = () => `https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(sym)}?crumb=${encodeURIComponent(crumb)}${dateParam}`;
          const yahooHeaders = {
            'User-Agent': YAHOO_UA,
            'Cookie': cookie,
            'Accept': '*/*',
            'Referer': 'https://finance.yahoo.com/',
            'Accept-Language': 'en-US,en;q=0.9',
          };
          let res = await this.providerFetch('YAHOO_FINANCE', undefined, url(), { headers: yahooHeaders });
          if (res.status === 401) {
            // Si el crumb expiró, forzar refresco de cookie y crumb una vez
            ({ cookie, crumb } = await getYahooCrumb(true));
            const refreshedHeaders = { ...yahooHeaders, 'Cookie': cookie };
            res = await this.providerFetch('YAHOO_FINANCE', undefined, url(), { headers: refreshedHeaders });
          }
          if (!res.ok) {
            throw new MarketUnavailableError(res.status === 401
              ? `Acceso no autorizado (HTTP 401: Invalid Crumb / Cookie bloqueada por Yahoo). Seleccione 'ALPACA' en Conexiones D05 para datos oficiales en tiempo real.`
              : `Error HTTP ${res.status}: ${res.statusText}`, httpReason(res.status), 'YAHOO_FINANCE');
          }
          const result = ((await res.json()) as any)?.optionChain?.result?.[0];
          if (!result || !result.options || result.options.length === 0) {
            throw new MarketUnavailableError(`El símbolo ${sym} no tiene contratos de opciones disponibles.`, 'DATA_INCOMPLETE', 'YAHOO_FINANCE');
          }
          return result;
        };
        const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
        const first = await get(range ? undefined : expiration);
        const yahooExpirations = Array.isArray(first.expirationDates) ? (first.expirationDates as number[]).map(day) : undefined;
        const results = [first];
        let truncated = false;
        if (range) {
          // Yahoo entrega un vencimiento por solicitud: se consulta cada vencimiento publicado del rango, máximo 4.
          const firstDay = typeof first.options[0]?.expirationDate === 'number' ? day(first.options[0].expirationDate) : null;
          const inRange = (yahooExpirations ?? []).filter((d) => d >= range.from && d <= range.to);
          truncated = inRange.length > YAHOO_MAX_EXPIRATIONS;
          for (const d of inRange.slice(0, YAHOO_MAX_EXPIRATIONS)) if (d !== firstDay) results.push(await get(d));
        }
        let received = 0;
        const observed: MarketOptionQuote[] = [];
        for (const result of results) {
          const opt = result.options[0];
          const calls = opt.calls || [], puts = opt.puts || [];
          received += calls.length + puts.length;
          observed.push(...[
            ...calls.map((c: any) => mapYahooContract(c, sym, 'CALL')),
            ...puts.map((c: any) => mapYahooContract(c, sym, 'PUT')),
          ].filter((q): q is MarketOptionQuote => q !== null));
        }
        // Sin paginación certificable: la cobertura de Yahoo es UNKNOWN. Si el rango tiene más vencimientos publicados que
        // el tope, el recorte se declara (INCOMPLETE, PAGE_LIMIT_REACHED). Máximo: el listado inicial más el tope.
        const out = this.chainOutcome('YAHOO_FINANCE', 'YAHOO_FINANCE_LIVE', received, observed, filters, range,
          { status: truncated ? 'INCOMPLETE' : 'UNKNOWN', ...(truncated ? { reason: 'PAGE_LIMIT_REACHED' as const } : {}), pagesFetched: results.length, maxPages: range ? YAHOO_MAX_EXPIRATIONS + 1 : 1, pageSize: 0 }, yahooExpirations);
        if (!range && out.strikes.length === 0) throw new MarketUnavailableError(`Yahoo no publicó contratos con bid/ask utilizables para ${sym}.`, 'DATA_INCOMPLETE', 'YAHOO_FINANCE');
        return out;
      } catch (err: any) {
        // D05: sin cadena sintética ni respaldo. Un bloqueo (401) o una cadena vacía se informan tal cual.
        throw this.unavailable('YAHOO_FINANCE', 'Error al obtener cadena de opciones', err);
      }
    }

    // 2. ALPACA MARKET DATA
    if (activeProvider === 'ALPACA') {
      const creds = await this.getCredsRepo().getGeneralMarketCredentials('ALPACA', datastore);
      const apiKey = injectedCreds?.apiKey || creds.apiKey;
      const secretKey = injectedCreds?.secretKey || creds.secretKey;

      if (!apiKey || !secretKey) {
        throw new MarketUnavailableError('[ALPACA] Credenciales de Alpaca Market Data no configuradas en la base de datos activa. Sin fallback silencioso (D05).', 'CREDENTIALS_MISSING', 'ALPACA');
      }

      try {
        const query = range ? `&expiration_date_gte=${range.from}&expiration_date_lte=${range.to}` : expiration ? `&expiration_date=${expiration}` : '';
        const snapshots: Record<string, unknown> = {};
        let token: string | null = null;
        let pagesFetched = 0;
        // P-2: páginas de 1000, máximo 2. Un fallo en cualquier página deja la cadena no disponible (no se entrega la parcial).
        do {
          const res = await this.providerFetch('ALPACA', apiKey,
            `https://data.alpaca.markets/v1beta1/options/snapshots/${sym}?limit=${CHAIN_PAGE_SIZE}${query}${token ? `&page_token=${encodeURIComponent(token)}` : ''}`,
            { headers: { 'APCA-API-KEY-ID': apiKey, 'APCA-API-SECRET-KEY': secretKey, Accept: 'application/json' } });
          if (!res.ok) throw new MarketUnavailableError(`Error Alpaca (${res.status}): ${await res.text()}`, httpReason(res.status), 'ALPACA');
          const data = (await res.json()) as any;
          Object.assign(snapshots, data?.snapshots || {});
          pagesFetched += 1;
          token = typeof data?.next_page_token === 'string' && data.next_page_token ? data.next_page_token : null;
        } while (token && pagesFetched < CHAIN_MAX_PAGES);

        const keys = Object.keys(snapshots);
        if (!range && keys.length === 0) throw new MarketUnavailableError(`Alpaca no devolvió contratos de opciones para ${sym}.`, 'DATA_INCOMPLETE', 'ALPACA');
        const quoted = keys.map((occ) => mapAlpacaSnapshot(occ, snapshots[occ], sym)).filter((q): q is MarketOptionQuote => q !== null);
        const out = this.chainOutcome('ALPACA', 'ALPACA_LIVE_FEED', keys.length, quoted, filters, range,
          { status: token ? 'INCOMPLETE' : 'COMPLETE', ...(token ? { reason: 'PAGE_LIMIT_REACHED' as const } : {}), pagesFetched, maxPages: CHAIN_MAX_PAGES, pageSize: CHAIN_PAGE_SIZE });
        // Consulta por un vencimiento (ChainView): sin cotización utilizable se informa como error, igual que antes.
        // Consulta por rango (escáner): una cadena vacía con su cobertura es un resultado válido (MDS-01).
        if (!range && out.strikes.length === 0) {
          throw new MarketUnavailableError(`Alpaca no publicó contratos con bid/ask para ${sym} (los símbolos sin cotización no se inventan).`, 'DATA_INCOMPLETE', 'ALPACA');
        }
        return out;
      } catch (err: any) {
        // En cumplimiento estricto con D05 (Sin fallback silencioso)
        throw this.unavailable('ALPACA', 'Error al consultar Alpaca Market Data', err);
      }
    }

    // 3. WEBULL OPENAPI SANDBOX
    if (activeProvider === 'WEBULL') {
      try {
        const creds = await this.getCredsRepo().getGeneralMarketCredentials('WEBULL', datastore);
        const { WebullSandboxService } = await import('../../adapters/brokers/webull/webullSandboxService.js');
        const webullService = WebullSandboxService.getInstance();
        const rawKey = injectedCreds?.apiKey;
        const isValidWebullKey = rawKey && !rawKey.startsWith('PK') && !rawKey.startsWith('AK');
        const appKey = (isValidWebullKey ? rawKey : undefined) || creds.apiKey;
        const appSecret = (isValidWebullKey ? injectedCreds?.secretKey : undefined) || creds.secretKey;
        if (!appKey || !appSecret) {
          throw new MarketUnavailableError('Credenciales generales de Webull no configuradas en la base activa; no se consulta el adaptador.', 'CREDENTIALS_MISSING', 'WEBULL');
        }
        const contracts = await webullService.getOptionChain(sym, appKey, appSecret, expiration, range);
        const list: any[] = Array.isArray(contracts) ? contracts : [];
        const quoted = list.map((item: any) => mapWebullContract(item, sym)).filter((q): q is MarketOptionQuote => q !== null);
        // El adaptador de Webull no filtra por vencimiento ni certifica paginación: se filtra lo recibido y la cobertura es UNKNOWN.
        const out = this.chainOutcome('WEBULL', 'WEBULL_OPENAPI_SANDBOX', list.length, quoted, filters, range,
          { status: 'UNKNOWN', pagesFetched: 1, maxPages: 1, pageSize: 0 });
        if (!range && out.strikes.length === 0) throw new MarketUnavailableError('Webull OpenAPI Sandbox no devolvió contratos activos para ' + sym, 'DATA_INCOMPLETE', 'WEBULL');
        return out;
      } catch (err: any) {
        throw this.unavailable('WEBULL', 'Error consultando Webull OpenAPI Sandbox (https://api.sandbox.webull.com)', err);
      }
    }

    // 4. Sin adaptador: nunca el modelo educativo como sustituto silencioso de un proveedor en modo LIVE.
    throw new MarketUnavailableError(`Proveedor de opciones no soportado: ${activeProvider}. Sin fallback silencioso (D05).`, 'PROVIDER_NOT_SUPPORTED', activeProvider);
  }

  async getSpotQuote(
    symbol: string,
    preferLive: boolean = true,
    provider: string = 'ALPACA',
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB' = 'POSTGRES_SUPABASE',
    injectedCreds?: { apiKey?: string; secretKey?: string }
  ): Promise<SpotQuote> {
    const sym = symbol.toUpperCase().trim();
    const activeProvider = provider.toUpperCase().trim();

    if (!preferLive) {
      const spot = 22423;
      return {
        symbol: sym,
        spotPriceCents: spot,
        bidCents: spot - 5,
        askCents: spot + 5,
        timestamp: this.clock().toISOString(),
        source: 'BENCHMARK_MODEL',
        provider: 'BENCHMARK_MODEL',
      };
    }

    // 1. YAHOO FINANCE
    if (activeProvider === 'YAHOO_FINANCE') {
      try {
        // Precio regular con su fecha publicada (`regularMarketTime`). Sin fecha publicada no hay precio fechado (MDS-06).
        const dated = (price: unknown, time: unknown, bid: number | null, ask: number | null): SpotQuote | null => {
          const p = finite(price), t = finite(time);
          if (p === null || p <= 0) return null;
          if (t === null || t <= 0) throw new MarketUnavailableError(SPOT_UNAVAILABLE_TEXT.OBSERVATION_TIME_UNKNOWN, 'OBSERVATION_TIME_UNKNOWN', 'YAHOO_FINANCE');
          const capturedAt = this.clock().toISOString();
          const observedAt = new Date(t * 1000).toISOString();
          if (Date.parse(observedAt) > Date.parse(capturedAt)) throw new MarketUnavailableError(SPOT_UNAVAILABLE_TEXT.OBSERVATION_AFTER_CUTOFF, 'OBSERVATION_AFTER_CUTOFF', 'YAHOO_FINANCE');
          return {
            symbol: sym, spotPriceCents: Math.round(p * 100), bidCents: bid, askCents: ask, timestamp: observedAt, source: 'YAHOO_FINANCE_LIVE',
            provider: 'YAHOO_FINANCE', priceBasis: 'LAST_TRADE', feed: 'YAHOO_FINANCE', observedAt, tradeObservedAt: observedAt, quoteObservedAt: null, capturedAt,
          };
        };
        // Primero consultar chart endpoint (altamente disponible sin cookies ni crumbs)
        let chartMeta: any = null;
        try {
          const chartRes = await this.providerFetch('YAHOO_FINANCE', undefined, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=1d`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
          });
          if (chartRes.ok) chartMeta = ((await chartRes.json()) as any)?.chart?.result?.[0]?.meta ?? null;
        } catch (err) {
          if (err instanceof ProviderQuotaError) throw err;
          // Continuar con options quote
        }
        const fromChart = chartMeta ? dated(chartMeta.regularMarketPrice, chartMeta.regularMarketTime, null, null) : null;
        if (fromChart) return fromChart;

        const { cookie, crumb } = await getYahooCrumb();
        const url = `https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(sym)}?crumb=${encodeURIComponent(crumb)}`;
        const res = await this.providerFetch('YAHOO_FINANCE', undefined, url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Cookie': cookie,
          },
        });
        if (!res.ok) throw new MarketUnavailableError(`HTTP ${res.status}: ${res.statusText}`, httpReason(res.status), 'YAHOO_FINANCE');
        const data = (await res.json()) as any;
        const q = data?.optionChain?.result?.[0]?.quote;
        const quote = q ? dated(q.regularMarketPrice, q.regularMarketTime, q.bid > 0 ? Math.round(q.bid * 100) : null, q.ask > 0 ? Math.round(q.ask * 100) : null) : null;
        if (!quote) throw new MarketUnavailableError(`No se encontró precio regular de mercado para ${sym}`, 'NO_CURRENT_PRICE', 'YAHOO_FINANCE');
        return quote;
      } catch (err: any) {
        // D05: sin precio de respaldo. Un bloqueo de Yahoo (401) se informa como no disponible.
        throw this.unavailable('YAHOO_FINANCE', 'Cotización spot no disponible', err);
      }
    }

    // 2. ALPACA MARKET DATA
    if (activeProvider === 'ALPACA') {
      const creds = await this.getCredsRepo().getGeneralMarketCredentials('ALPACA', datastore);
      const apiKey = injectedCreds?.apiKey || creds.apiKey;
      const secretKey = injectedCreds?.secretKey || creds.secretKey;

      if (!apiKey || !secretKey) {
        throw new MarketUnavailableError('[ALPACA] Credenciales de Alpaca no configuradas en la base de datos activa. Sin fallback silencioso (D05).', 'CREDENTIALS_MISSING', 'ALPACA');
      }

      try {
        // MDS-12: una sola solicitud con el feed de acciones configurado (el mismo de las velas). Sin cambio de feed ni de endpoint.
        const feed = (typeof creds.stockFeed === 'string' && creds.stockFeed) || (typeof creds.feed === 'string' && creds.feed) || this.runtimeSettings.get('ALPACA_STOCK_FEED') || 'iex';
        const res = await this.providerFetch('ALPACA', apiKey, `https://data.alpaca.markets/v2/stocks/${sym}/snapshot?feed=${feed}`, {
          headers: {
            'APCA-API-KEY-ID': apiKey,
            'APCA-API-SECRET-KEY': secretKey,
            Accept: 'application/json',
          },
        });
        if (!res.ok) throw new MarketUnavailableError(`Error Alpaca (${res.status}) con feed=${feed}: ${await res.text()}`, httpReason(res.status), 'ALPACA');
        const snap = (await res.json()) as any;
        const capturedAt = this.clock().toISOString();
        const chosen = selectSpot(snap, capturedAt);
        if ('unavailable' in chosen) throw new MarketUnavailableError(SPOT_UNAVAILABLE_TEXT[chosen.unavailable], chosen.unavailable, 'ALPACA');
        return { symbol: sym, ...chosen, timestamp: chosen.observedAt, source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', feed, capturedAt };
      } catch (err: any) {
        throw this.unavailable('ALPACA', 'Cotización spot no disponible', err);
      }
    }

    // 3. FINNHUB SPOT
    if (activeProvider === 'FINNHUB') {
      const creds = await this.getCredsRepo().getGeneralMarketCredentials('FINNHUB', datastore);
      const apiKey = injectedCreds?.apiKey || creds.apiKey;
      if (!apiKey) {
        throw new MarketUnavailableError('[FINNHUB] Credenciales de Finnhub no configuradas en la base de datos activa. Sin fallback silencioso (D05).', 'CREDENTIALS_MISSING', 'FINNHUB');
      }

      try {
        const res = await this.providerFetch('FINNHUB', apiKey, `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}`, {
          headers: { 'X-Finnhub-Token': apiKey, Accept: 'application/json' },
        });
        if (res.status === 429) {
          throw new MarketUnavailableError('Finnhub rate limited (429)', 'RATE_LIMITED', 'FINNHUB');
        }
        if (!res.ok) throw new MarketUnavailableError(`Error Finnhub (${res.status}): ${await res.text()}`, httpReason(res.status), 'FINNHUB');
        const data = (await res.json()) as any;
        const currentPrice = typeof data?.c === 'number' && Number.isFinite(data.c) ? data.c : null;
        if (currentPrice === null || currentPrice <= 0) {
          throw new MarketUnavailableError(`Finnhub no entregó cotización válida para ${sym}`, 'NO_CURRENT_PRICE', 'FINNHUB');
        }
        const capturedAt = this.clock().toISOString();
        const cutoff = Date.parse(capturedAt);
        const t = typeof data?.t === 'number' && Number.isFinite(data.t) && data.t > 0 ? data.t * 1000 : null;
        if (t === null) {
          throw new MarketUnavailableError(`[FINNHUB] Cotización spot no disponible: ${SPOT_UNAVAILABLE_TEXT.OBSERVATION_TIME_UNKNOWN}. Sin fallback silencioso (D05).`, 'OBSERVATION_TIME_UNKNOWN', 'FINNHUB');
        }
        if (t > cutoff) {
          throw new MarketUnavailableError(`[FINNHUB] Cotización spot no disponible: ${SPOT_UNAVAILABLE_TEXT.OBSERVATION_AFTER_CUTOFF}.`, 'OBSERVATION_AFTER_CUTOFF', 'FINNHUB');
        }
        const observedAt = new Date(t).toISOString();
        const prevClose = typeof data?.pc === 'number' && Number.isFinite(data.pc) ? data.pc : currentPrice;
        const change = typeof data?.d === 'number' && Number.isFinite(data.d) ? data.d : (currentPrice - prevClose);
        const changePercent = typeof data?.dp === 'number' && Number.isFinite(data.dp) ? data.dp : (prevClose > 0 ? (change / prevClose) * 100 : 0);
        return {
          symbol: sym,
          spotPriceCents: Math.round(currentPrice * 100),
          priceBasis: 'LAST_TRADE',
          observedAt,
          tradeObservedAt: observedAt,
          quoteObservedAt: null,
          bidCents: null,
          askCents: null,
          timestamp: observedAt,
          source: 'FINNHUB_LIVE_FEED',
          provider: 'FINNHUB',
          capturedAt,
        };
      } catch (err: any) {
        throw this.unavailable('FINNHUB', 'Cotización spot no disponible en Finnhub', err);
      }
    }

    // WEBULL: use only the source timestamp the stock snapshot actually publishes.
    if (activeProvider === 'WEBULL') {
      try {
        const creds = await this.getCredsRepo().getGeneralMarketCredentials('WEBULL', datastore);
        const key = injectedCreds?.apiKey || creds.apiKey;
        const secret = injectedCreds?.secretKey || creds.secretKey;
        if (!key || !secret) throw new MarketUnavailableError('Credenciales generales de Webull no configuradas.', 'CREDENTIALS_MISSING', 'WEBULL');
        const { WebullSandboxService } = await import('../../adapters/brokers/webull/webullSandboxService.js');
        const quote = await WebullSandboxService.getInstance().getSpotQuote(sym, key, secret);
        const observedAt = isoInstant(quote.timestamp);
        if (!observedAt) throw new MarketUnavailableError(SPOT_UNAVAILABLE_TEXT.OBSERVATION_TIME_UNKNOWN, 'OBSERVATION_TIME_UNKNOWN', 'WEBULL');
        const capturedAt = this.clock().toISOString();
        if (Date.parse(observedAt) > Date.parse(capturedAt)) throw new MarketUnavailableError(SPOT_UNAVAILABLE_TEXT.OBSERVATION_AFTER_CUTOFF, 'OBSERVATION_AFTER_CUTOFF', 'WEBULL');
        return {
          symbol: sym, spotPriceCents: quote.spotPriceCents, bidCents: quote.bidCents, askCents: quote.askCents,
          timestamp: observedAt, priceBasis: 'LAST_TRADE', feed: 'WEBULL_SANDBOX',
          observedAt, tradeObservedAt: observedAt, quoteObservedAt: null, capturedAt,
          source: 'WEBULL_OPENAPI_SANDBOX', provider: 'WEBULL',
        };
      } catch (err: unknown) {
        throw this.unavailable('WEBULL', 'Cotización spot no disponible en Webull', err);
      }
    }

    // ALPHA VANTAGE
    if (activeProvider === 'ALPHA_VANTAGE') {
      try {
        const creds = await this.getCredsRepo().getGeneralMarketCredentials('ALPHA_VANTAGE', datastore);
        const apiKey = injectedCreds?.apiKey || creds.apiKey;
        if (!apiKey) throw new MarketUnavailableError('[ALPHA_VANTAGE] Credenciales no configuradas en la base activa.', 'CREDENTIALS_MISSING', 'ALPHA_VANTAGE');
        const { AlphaVantageAdapter } = await import('./alphaVantageAdapter.js');
        const adapter = new AlphaVantageAdapter({
          clientTransport: (url, init) => this.providerFetch('ALPHA_VANTAGE', apiKey, url, init),
          clock: () => this.clock(),
        });
        const res = await adapter.getSpotQuote(sym, apiKey);
        if (!res.ok) throw new MarketUnavailableError(`[ALPHA_VANTAGE] ${res.message}`, (res.reason as any) || 'PROVIDER_UNREACHABLE', 'ALPHA_VANTAGE', res.retryAt);
        const q = res.data;
        const capturedAt = q.capturedAt || this.clock().toISOString();
        const observedAt = q.timestamp || (q.latestTradingDay ? `${q.latestTradingDay}T00:00:00.000Z` : undefined);
        if (!observedAt) {
          throw new MarketUnavailableError(`[ALPHA_VANTAGE] Cotización spot no disponible: ${SPOT_UNAVAILABLE_TEXT.OBSERVATION_TIME_UNKNOWN}. Sin fallback silencioso (D05).`, 'OBSERVATION_TIME_UNKNOWN', 'ALPHA_VANTAGE');
        }
        return {
          symbol: sym, spotPriceCents: Math.round(q.currentPrice * 100), priceBasis: 'DAILY_CLOSE',
          feed: 'ALPHA_VANTAGE_GLOBAL_QUOTE',
          observedAt,
          tradeObservedAt: null, quoteObservedAt: null, bidCents: null, askCents: null,
          timestamp: observedAt, source: 'ALPHA_VANTAGE_QUOTE', provider: 'ALPHA_VANTAGE', capturedAt,
        };
      } catch (err: any) {
        throw this.unavailable('ALPHA_VANTAGE', 'Cotización spot no disponible en Alpha Vantage', err);
      }
    }

    // FMP (FINANCIAL MODELING PREP)
    if (activeProvider === 'FMP') {
      try {
        const creds = await this.getCredsRepo().getGeneralMarketCredentials('FMP', datastore);
        const apiKey = injectedCreds?.apiKey || creds.apiKey;
        if (!apiKey) throw new MarketUnavailableError('[FMP] Credenciales no configuradas en la base activa.', 'CREDENTIALS_MISSING', 'FMP');
        const { FmpAdapter } = await import('./fmpAdapter.js');
        const adapter = new FmpAdapter({
          clientTransport: (url, init) => this.providerFetch('FMP', apiKey, url, init),
          clock: () => this.clock(),
        });
        const res = await adapter.getSpotQuote(sym, apiKey);
        if (!res.ok) throw new MarketUnavailableError(`[FMP] ${res.message}`, (res.reason as any) || 'PROVIDER_UNREACHABLE', 'FMP', res.retryAt);
        const q = res.data;
        const capturedAt = q.capturedAt || this.clock().toISOString();
        const observedAt = q.tradeObservedAt || q.timestamp || undefined;
        if (!observedAt) {
          throw new MarketUnavailableError(`[FMP] Cotización spot no disponible: ${SPOT_UNAVAILABLE_TEXT.OBSERVATION_TIME_UNKNOWN}. Sin fallback silencioso (D05).`, 'OBSERVATION_TIME_UNKNOWN', 'FMP');
        }
        return {
          symbol: sym, spotPriceCents: Math.round(q.currentPrice * 100), priceBasis: 'LAST_TRADE',
          feed: 'FMP_REALTIME_QUOTE',
          observedAt,
          tradeObservedAt: q.tradeObservedAt ?? null, quoteObservedAt: null, bidCents: null, askCents: null,
          timestamp: observedAt, source: 'FMP_QUOTE', provider: 'FMP', capturedAt,
        };
      } catch (err: any) {
        throw this.unavailable('FMP', 'Cotización spot no disponible en Financial Modeling Prep', err);
      }
    }

    // Sin adaptador de cotización (incluido TRADINGVIEW, P-5): no disponible; nunca otro proveedor ni un precio de tabla fija.
    throw new MarketUnavailableError(`Proveedor de cotizaciones no soportado: ${activeProvider}. Sin fallback silencioso (D05).`, 'PROVIDER_NOT_SUPPORTED', activeProvider);
  }
}
