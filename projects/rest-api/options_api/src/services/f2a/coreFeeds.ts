// Datos GENERALES para los cores sin fuente. NO hay un registro de proveedores propio: el proveedor activo de cada
// capacidad (FUNDAMENTALS, NEWS, CORPORATE_ACTIONS, OPTION_VOLUME_HISTORY) y sus credenciales generales salen del
// catálogo global de proveedores de mercado vía `FeedProviderPort`. Aquí solo se mapea «código de proveedor →
// adaptador implementado»; un proveedor activo sin adaptador devuelve UNAVAILABLE (sin fallback automático).
// Cada feed produce exactamente lo que el core espera; sin credencial, permiso o dato: UNAVAILABLE con motivo.
// NO verificado contra los servicios reales (sin credenciales): los mapeos siguen la documentación pública.

import { isAlpacaHost, PROCESS_QUOTA, QuotaRegistry, quotaKey, ProviderQuotaError } from './providerQuota.js';

import { SecEdgarAdapter } from './secEdgarAdapter.js';
import { FinnhubAdapter } from './finnhubAdapter.js';
import { AlphaVantageAdapter } from './alphaVantageAdapter.js';
import { FmpAdapter } from './fmpAdapter.js';

export type Datastore = 'POSTGRES_SUPABASE' | 'MONGODB';
/** `BARS` solo lo resuelve la simulación histórica (backtesting); los feeds de cores no lo usan. */
export type FeedCapability = 'FUNDAMENTALS' | 'NEWS' | 'CORPORATE_ACTIONS' | 'OPTION_VOLUME_HISTORY' | 'OPTION_CHAIN' | 'BARS';
export interface FeedCredentials {
  apiKey?: string | undefined;
  secretKey?: string | undefined;
  baseUrl?: string | undefined;
  contact?: string | undefined;
  userAgent?: string | undefined;
}
export type ProviderResolution =
  | { ok: true; providerCode: string; credentials: FeedCredentials }
  | { ok: false; reason: 'NOT_CONFIGURED' | 'STORE_UNAVAILABLE' };
/** Puerto hacia el catálogo global (preferencia activa por capacidad + credenciales generales). */
export interface FeedProviderPort { resolve(capability: FeedCapability, datastore: Datastore): Promise<ProviderResolution> }

export type Fetcher = (url: string, init?: RequestInit | undefined) => Promise<Response>;

export type FeedResult<T> =
  | { status: 'OK'; source: string; observedAt: string; payload: T }
  | { status: 'UNAVAILABLE'; reasonCode: FeedReason; message: string; /** Instante de reanudación si el proveedor está bloqueado por cuota. */ retryAt?: string };

export type FeedReason =
  | 'CREDENTIALS_MISSING' | 'PROVIDER_REJECTED' | 'PROVIDER_UNREACHABLE' | 'DATA_INCOMPLETE'
  | 'DATA_NOT_PUBLISHED' | 'INVALID_REQUEST' | 'PROVIDER_NOT_CONFIGURED' | 'PROVIDER_NOT_SUPPORTED' | 'STORE_UNAVAILABLE'
  /** 429 en esta solicitud (sin reintento) / proveedor bloqueado por cuota: la solicitud no se emitió (P-9). */
  | 'RATE_LIMITED' | 'PROVIDER_QUOTA_EXHAUSTED';

interface ChainRow { symbol: string; strike: number; side: 'C' | 'P'; oi: number | null; volume: number | null }

/** Sesiones previas que INS-04 solicita para la línea base del contrato. Es el DENOMINADOR de la cobertura (INS-11). */
const REQUESTED_SESSIONS = 20;

/**
 * Política de cobertura del calendario de earnings (REQ-MFU-06/07). La fija el llamador: el servicio NO define
 * valores por defecto. Sin ella no se certifica ausencia y el snapshot conserva UNKNOWN.
 */
export interface EarningsCoveragePolicy {
  /** Horizonte máximo, inclusivo, en días entre la fecha UTC del corte y el vencimiento. */
  readonly maxHorizonDays: number;
  /** Días que la consulta retrocede desde el corte para obtener prueba de cobertura del símbolo. */
  readonly probeLookbackDays: number;
}
/** Parámetros del modelo de noticias; ninguno es dato del proveedor. */
export interface NoticiasParams {
  readonly lookbackHours: number;
  readonly freshnessLimitSeconds: number;
  readonly earningsCoverage?: EarningsCoveragePolicy | undefined;
}
/** Motivo por el que una ausencia de earnings no se certifica. */
type EarningsReason = 'EXPIRATION_NOT_SPECIFIED' | 'COVERAGE_UNPROVEN' | 'HORIZON_EXCEEDED' | 'COVERAGE_POLICY_MISSING' | 'EXPIRATION_ELAPSED';
interface ChainData { rows: ChainRow[]; openInterestDate?: string; quoteAsOf?: string; volumeSessionDate?: string }

/**
 * Sesiones hacia atrás que la consulta de barras abarca para encontrar la última con datos (INS-14). No es un umbral
 * de política: solo acota la ventana de la petición. Siete días naturales cubren un fin de semana con festivo.
 */
const VOLUME_WINDOW_DAYS = 7;

const NY_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Fecha de mercado (America/New_York) de un instante: la sesión a la que pertenece, no la fecha UTC. */
export const marketDay = (d: Date): string => NY_DAY.format(d);
const unavailable = (reasonCode: FeedReason, message: string, retryAt?: string): FeedResult<never> => ({ status: 'UNAVAILABLE', reasonCode, message, ...(retryAt ? { retryAt } : {}) });
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const isoDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
/** Proveedores que el contrato de NOTICIAS admite como fuente declarada (ver `sourceKindOf` en quant-core). */
const NEWS_SOURCE_NAMES: ReadonlySet<string> = new Set(['ALPACA', 'FINNHUB', 'FMP', 'RSS']);
/** Credencial general ausente en el catálogo de la base ACTIVA: las credenciales son por base, no se copian entre ellas. */
const credentialMissing = (provider: string, datastore: string) => unavailable('CREDENTIALS_MISSING',
  `El proveedor ${provider} no tiene credencial general configurada en la base activa (${datastore}). Regístrala en Conexiones → proveedores, o elige otro proveedor activo para esta capacidad.`);

export interface CoreFeedOptions {
  providers: FeedProviderPort;
  fetcher?: Fetcher | undefined;
  now?: (() => Date) | undefined;
  /** Registro de bloqueos de cuota. Por defecto el del proceso; con `fetcher` inyectado, uno propio. */
  quota?: QuotaRegistry | undefined;
  /** Sesión (cookie + crumb) de Yahoo para la cadena pública; solo la usa el adaptador YAHOO_FINANCE de INSTITUCIONAL. */
  yahooSession?: ((refresh?: boolean) => Promise<{ cookie: string; crumb: string }>) | undefined;
  secEdgarAdapter?: SecEdgarAdapter | undefined;
  finnhubAdapter?: FinnhubAdapter | undefined;
  alphaVantageAdapter?: AlphaVantageAdapter | undefined;
  fmpAdapter?: FmpAdapter | undefined;
}

export class CoreFeedService {
  private readonly fetcher: Fetcher;
  private readonly now: () => Date;
  private readonly quota: QuotaRegistry;
  private readonly secEdgarAdapter?: SecEdgarAdapter | undefined;
  private readonly finnhubAdapter?: FinnhubAdapter | undefined;
  private readonly alphaVantageAdapter?: AlphaVantageAdapter | undefined;
  private readonly fmpAdapter?: FmpAdapter | undefined;
  constructor(private readonly o: CoreFeedOptions) {
    this.quota = o.quota ?? (o.fetcher ? new QuotaRegistry() : PROCESS_QUOTA);
    this.fetcher = o.fetcher ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }));
    this.now = o.now ?? (() => new Date());
    this.secEdgarAdapter = o.secEdgarAdapter;
    this.finnhubAdapter = o.finnhubAdapter;
    this.alphaVantageAdapter = o.alphaVantageAdapter;
    this.fmpAdapter = o.fmpAdapter;
  }

  private createQuotaFetcher(provider: string, credential?: string): Fetcher {
    return async (url: string, init?: RequestInit): Promise<Response> => {
      const host = new URL(url).host;
      const clave = quotaKey(host, credential);
      const blocked = this.quota.bloqueadoHasta(clave, this.now().getTime());
      if (blocked !== null) {
        throw new ProviderQuotaError('PROVIDER_QUOTA_EXHAUSTED', provider, new Date(blocked).toISOString());
      }
      const res = await this.fetcher(url, init);
      if (res.status === 429) {
        const until = this.quota.registrar429(clave, isAlpacaHost(host), res.headers, this.now().getTime());
        throw new ProviderQuotaError('RATE_LIMITED', provider, new Date(until).toISOString());
      }
      return res;
    };
  }

  private async getJson(url: string, headers: Record<string, string>): Promise<{ ok: true; data: any } | { ok: false; reason: FeedReason; retryAt?: string }> {
    try {
      // Bloqueo de cuota por host y credencial (P-9): con bloqueo vigente la solicitud no se emite; un 429 lo registra. Sin reintento.
      const host = new URL(url).host;
      // Misma identidad de credencial que cotización, cadena y velas (el identificador de clave de Alpaca).
      const clave = quotaKey(host, headers['APCA-API-KEY-ID'] ?? Object.values(headers).join('|'));
      const blocked = this.quota.bloqueadoHasta(clave, this.now().getTime());
      if (blocked !== null) return { ok: false, reason: 'PROVIDER_QUOTA_EXHAUSTED', retryAt: new Date(blocked).toISOString() };
      const res = await this.fetcher(url, { headers });
      if (res.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', retryAt: new Date(this.quota.registrar429(clave, isAlpacaHost(host), res.headers, this.now().getTime())).toISOString() };
      }
      if (res.status === 401 || res.status === 403) return { ok: false, reason: 'PROVIDER_REJECTED' };
      if (!res.ok) return { ok: false, reason: 'PROVIDER_UNREACHABLE' };
      return { ok: true, data: await res.json() };
    } catch {
      return { ok: false, reason: 'PROVIDER_UNREACHABLE' };
    }
  }

  /** Resuelve el proveedor activo del catálogo; devuelve el motivo UNAVAILABLE si no hay uno utilizable. */
  private async active(capability: FeedCapability, datastore: Datastore, adapters: readonly string[]): Promise<
    { ok: true; code: string; credentials: FeedCredentials } | { ok: false; failure: FeedResult<never>; providerCode?: string }> {
    const r = await this.o.providers.resolve(capability, datastore);
    if (!r.ok) {
      return { ok: false, failure: r.reason === 'STORE_UNAVAILABLE'
        ? unavailable('STORE_UNAVAILABLE', 'No se pudo leer el catálogo de proveedores de la base activa.')
        : unavailable('PROVIDER_NOT_CONFIGURED', `La capacidad ${capability} no tiene proveedor activo configurado («No configurado»).`) };
    }
    if (!adapters.includes(r.providerCode)) {
      return { ok: false, providerCode: r.providerCode, failure: unavailable('PROVIDER_NOT_SUPPORTED', `El proveedor activo de ${capability} (${r.providerCode}) no tiene adaptador implementado; adaptadores disponibles: ${adapters.join(', ')}.`) };
    }
    return { ok: true, code: r.providerCode, credentials: r.credentials };
  }

  /** FUNDAMENTAL — Finnhub `stock/metric`, SEC EDGAR, Alpha Vantage u FMP. Porcentajes de Finnhub → fracciones. Sin política: los umbrales los fija el llamador. */
  async fundamental(symbol: string, datastore: Datastore): Promise<FeedResult<{ fundamentalInput: Record<string, unknown> }>> {
    if (!SYMBOL.test(symbol)) return unavailable('INVALID_REQUEST', 'Símbolo inválido.');
    const p = await this.active('FUNDAMENTALS', datastore, ['FINNHUB', 'SEC_EDGAR', 'ALPHA_VANTAGE', 'FMP']);
    if (!p.ok) return p.failure;

    if (p.code === 'ALPHA_VANTAGE') {
      const key = p.credentials.apiKey;
      if (!key) return credentialMissing('ALPHA_VANTAGE', datastore);
      const quotaFetcher = this.createQuotaFetcher('ALPHA_VANTAGE', key);
      const adapter = this.alphaVantageAdapter ?? new AlphaVantageAdapter({ clientTransport: quotaFetcher, clock: this.now });
      const res = await adapter.getOverview(symbol, key);
      if (!res.ok) {
        return unavailable(
          (res.reason as FeedReason) || 'PROVIDER_UNREACHABLE',
          res.message || 'Alpha Vantage no entregó métricas fundamentales.',
          res.retryAt
        );
      }
      const observedAt = this.now().toISOString();
      const ov = res.data;
      const metrics = {
        eps: ov.eps,
        revenueGrowthYoY: ov.quarterlyRevenueGrowthYOY,
        debtToEquity: null,
        operatingMargin: ov.operatingMargin,
        currentRatio: null,
        quickRatio: null,
        peRatio: ov.peRatio,
      };
      return {
        status: 'OK',
        source: 'ALPHA_VANTAGE',
        observedAt,
        payload: {
          fundamentalInput: {
            observedAt,
            metrics,
            ...ov,
          },
        },
      };
    }

    if (p.code === 'FMP') {
      const key = p.credentials.apiKey;
      if (!key) return credentialMissing('FMP', datastore);
      const quotaFetcher = this.createQuotaFetcher('FMP', key);
      const adapter = this.fmpAdapter ?? new FmpAdapter({ clientTransport: quotaFetcher, clock: this.now });
      const [profRes, metricsRes] = await Promise.all([
        adapter.getCompanyProfile(symbol, key),
        adapter.getKeyMetrics(symbol, key),
      ]);
      if (!profRes.ok && !metricsRes.ok) {
        const failReason = (profRes.reason || metricsRes.reason || 'PROVIDER_UNREACHABLE') as FeedReason;
        const retryAt = profRes.retryAt || metricsRes.retryAt;
        return unavailable(failReason, profRes.message || metricsRes.message || 'FMP no entregó métricas fundamentales.', retryAt);
      }
      const observedAt = this.now().toISOString();
      const km = metricsRes.ok ? metricsRes.data : null;
      const prof = profRes.ok ? profRes.data : null;
      const metrics = {
        eps: null,
        revenueGrowthYoY: null,
        debtToEquity: km?.debtToEquityTTM ?? null,
        operatingMargin: null,
        currentRatio: null,
        quickRatio: null,
        peRatio: km?.peRatioTTM ?? null,
      };
      return {
        status: 'OK',
        source: 'FMP',
        observedAt,
        payload: {
          fundamentalInput: {
            observedAt,
            metrics,
            ...(prof ?? {}),
            ...(km ?? {}),
          },
        },
      };
    }

    if (p.code === 'SEC_EDGAR') {
      const operatorAuthorized = (p.credentials as any).operatorAuthorized === true;
      const adapter = this.secEdgarAdapter ?? new SecEdgarAdapter({
        fetcher: this.fetcher,
        clock: this.now,
        contact: p.credentials.contact,
        operatorAuthorized,
      });
      const res = await adapter.getFundamentalMetrics(symbol, p.credentials.contact, operatorAuthorized);
      if (!res.ok) {
        const reason: FeedReason =
          res.reason === 'NOT_CONFIGURED' ? 'PROVIDER_NOT_CONFIGURED' :
          res.reason === 'RATE_LIMITED' ? 'RATE_LIMITED' :
          res.reason === 'DATA_INCOMPLETE' ? 'DATA_INCOMPLETE' :
          res.reason === 'INVALID_REQUEST' ? 'INVALID_REQUEST' :
          'PROVIDER_UNREACHABLE';
        return unavailable(
          reason,
          res.message ?? 'SEC EDGAR no entregó métricas fundamentales.',
          res.retryAt
        );
      }
      return {
        status: 'OK',
        source: 'SEC_EDGAR',
        observedAt: res.data!.observedAt,
        payload: {
          fundamentalInput: {
            ...res.data,
            source: 'SEC_EDGAR',
          },
        },
      };
    }

    const key = p.credentials.apiKey;
    if (!key) return credentialMissing('FINNHUB', datastore);
    const r = await this.getJson(`https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`, { 'X-Finnhub-Token': key });
    if (!r.ok) return unavailable(r.reason, 'Finnhub no entregó métricas fundamentales.', r.retryAt);
    const m = r.data?.metric ?? {};
    const pct = (x: unknown) => { const n = num(x); return n === null ? null : n / 100; };
    // Se prefiere el valor TRIMESTRAL (coherente con el último 10-Q y con `periodEnd`); el anual solo como respaldo.
    const metrics = {
      eps: num(m.epsTTM ?? m.epsAnnual),
      revenueGrowthYoY: pct(m.revenueGrowthTTMYoy),
      debtToEquity: num(m['totalDebt/totalEquityQuarterly'] ?? m['totalDebt/totalEquityAnnual']),
      operatingMargin: pct(m.operatingMarginTTM ?? m.operatingMarginAnnual),
      currentRatio: num(m.currentRatioQuarterly ?? m.currentRatioAnnual),
      quickRatio: num(m.quickRatioQuarterly ?? m.quickRatioAnnual),
      peRatio: num(m.peTTM ?? m.peBasicExclExtraTTM),
    };
    const missing = Object.entries(metrics).filter(([k, v]) => v === null && k !== 'peRatio').map(([k]) => k);
    if (missing.length > 0) return unavailable('DATA_INCOMPLETE', `Finnhub no publicó: ${missing.join(', ')}.`);
    const observedAt = this.now().toISOString();
    // Fechas separadas: obtención (observedAt) ≠ publicación (último 10-Q/10-K presentado, de /stock/filings) ≠ período (series trimestral).
    // Sin fecha de publicación fiable NO se inventa: el core no podrá evaluar frescura por fuente (UNAVAILABLE).
    const filings = await this.getJson(`https://finnhub.io/api/v1/stock/filings?symbol=${encodeURIComponent(symbol)}`, { 'X-Finnhub-Token': key });
    const filed = (filings.ok && Array.isArray(filings.data) ? filings.data : [])
      .filter((f: any) => ['10-Q', '10-K', '20-F', '40-F'].includes(f?.form) && typeof f?.filedDate === 'string' && isoDay(f.filedDate.slice(0, 10)))
      .map((f: any) => f.filedDate.slice(0, 10) as string).sort();
    // Medianoche UTC de la fecha de presentación: nunca posterior a la presentación real, de modo que la antigüedad no se subestima.
    const publishedAt = filed.length > 0 ? `${filed[filed.length - 1]}T00:00:00.000Z` : undefined;
    const period = r.data?.series?.quarterly?.currentRatio?.[0]?.period;
    const periodEnd = typeof period === 'string' && isoDay(period) ? period : undefined;
    return { status: 'OK', source: 'FINNHUB', observedAt, payload: { fundamentalInput: { observedAt, ...(publishedAt ? { publishedAt } : {}), ...(periodEnd ? { periodEnd } : {}), source: 'FINNHUB', metrics } } };
  }

  /** Sin contrato OCC seleccionado o sin spot no hay strike ni cadena que evaluar. */
  institucionalNotRequested(): FeedResult<never> {
    return unavailable('INVALID_REQUEST', 'INSTITUCIONAL requiere el contrato OCC seleccionado y el spot observado.');
  }

  /**
   * INSTITUCIONAL. Interés abierto (OI) y volumen por strike del vencimiento del contrato seleccionado, del proveedor activo de
   * OPTION_CHAIN (ALPACA: contratos + barras + snapshot del contrato; YAHOO_FINANCE: cadena pública, alternativa configurable no
   * verificada; WEBULL sin adaptador). INTEGRIDAD: la cadena se entrega solo si es COMPLETA y coherente (todas las páginas, OI
   * publicado en cada contrato, misma fecha oficial de OI, ambas patas por strike); si no → UNAVAILABLE, nunca un Max Pain de una
   * cadena parcial. El volumen agregado (PCR) solo se entrega con cobertura total: la ausencia de barra no es un cero observado.
   * Fechas separadas y de la fuente: `openInterestDate` (oficial del OI) y `quoteAsOf` (cotización del contrato); no se infieren
   * de la captura. INS-04 por contrato usa la línea base y el volumen de la sesión de OPTION_VOLUME_HISTORY (misma fuente).
   * NO verificado contra los servicios reales (sin credenciales): los mapeos siguen la documentación oficial publicada.
   */
  async institucional(symbol: string, expirationDate: string, contractSymbol: string, spot: number, datastore: Datastore): Promise<FeedResult<{ institutionalInput: Record<string, unknown> }>> {
    const occ = /^([A-Z]{1,6})(\d{6})([CP])(\d{8})$/.exec(contractSymbol);
    if (!SYMBOL.test(symbol) || !isoDay(expirationDate) || !occ || !(spot > 0)) {
      return unavailable('INVALID_REQUEST', 'INSTITUCIONAL requiere símbolo, vencimiento, contrato OCC seleccionado y spot.');
    }
    const ymd = occ[2] ?? '';
    if (`20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}` !== expirationDate) return unavailable('INVALID_REQUEST', 'El contrato seleccionado no pertenece al vencimiento indicado.');
    const selectedStrike = Number(occ[4]) / 1000;
    const selectedSide = occ[3] as 'C' | 'P';
    const p = await this.active('OPTION_CHAIN', datastore, ['ALPACA', 'YAHOO_FINANCE']);
    if (!p.ok) return p.failure;
    const asOf = this.now();
    const today = marketDay(asOf);
    const chain = p.code === 'ALPACA'
      ? await this.alpacaChain(symbol, expirationDate, contractSymbol, selectedSide, selectedStrike, today, p.credentials)
      : await this.yahooChain(symbol, expirationDate);
    if ('status' in chain) return chain;

    // Cobertura DECLARADA por métrica (INS-06-C/D, INS-08): la cobertura parcial no rechaza la cadena; se mide y se
    // declara. Un valor no publicado NUNCA se completa con cero. Los rechazos que sí se conservan son los de
    // incoherencia estructural (INS-06-B), resueltos antes de llegar aquí, y el del strike seleccionado (INS-09-C).
    const byStrike = new Map<number, { strike: number; callOi?: number; putOi?: number; callVolume?: number; putVolume?: number }>();
    for (const r of chain.rows) {
      const e = byStrike.get(r.strike) ?? { strike: r.strike };
      if (r.side === 'C') { if (r.oi !== null) e.callOi = r.oi; if (r.volume !== null) e.callVolume = r.volume; }
      else { if (r.oi !== null) e.putOi = r.oi; if (r.volume !== null) e.putVolume = r.volume; }
      byStrike.set(r.strike, e);
    }
    const all = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
    type Strike = { strike: number; callOi: number; putOi: number; callVolume?: number; putVolume?: number };
    // Un strike es utilizable para las métricas de interés abierto solo con AMBAS patas publicadas: media pata no
    // permite liquidación teórica por strike y declararla completa seria inventar la ausente.
    const strikes = all.filter((e): e is Strike => e.callOi !== undefined && e.putOi !== undefined);
    if (strikes.length < 3) return unavailable('DATA_INCOMPLETE', `El proveedor publicó ${strikes.length} strikes con ambas patas; se requieren al menos 3.`);
    if (!strikes.some((e) => e.strike === selectedStrike)) return unavailable('DATA_INCOMPLETE', 'La cadena no publica interés abierto del strike seleccionado.');
    const sum = (f: (e: Strike) => number | undefined) => strikes.reduce((a, e) => a + (f(e) ?? 0), 0);
    const oiCoverage = {
      publishedContracts: chain.rows.filter((r) => r.oi !== null).length,
      totalContracts: chain.rows.length,
      usableStrikes: strikes.length,
      totalStrikes: all.length,
    };
    // Cobertura de volumen INDEPENDIENTE de la de interés abierto: un contrato sin negociar hoy no tiene barra, pero
    // puede tener interés abierto del cierre anterior. El agregado se suma sobre lo publicado, declarando cuánto es.
    const volumeCoverage = {
      publishedContracts: chain.rows.filter((r) => r.volume !== null).length,
      totalContracts: chain.rows.length,
      // INS-14: la sesión de la que proceden TODAS las barras del agregado. Sin barras no hay sesión que declarar.
      ...(chain.volumeSessionDate ? { sessionDate: chain.volumeSessionDate } : {}),
    };
    const observedAt = asOf.toISOString();
    const history = await this.optionVolumeHistory(contractSymbol, observedAt, datastore);
    const hp = history.status === 'OK' ? history.payload : null;
    const contractVolume = hp
      ? { contractSymbol, avgDailyVolume20D: hp.avgDailyVolume20D, sessionCount: (hp.sessions as unknown[]).length,
          ...(hp.sessionCoverage ? { sessionCoverage: hp.sessionCoverage } : {}),
          ...(typeof hp.currentVolume === 'number' ? { currentVolume: hp.currentVolume, currentSessionDate: hp.currentVolumeDate } : {}) }
      : undefined;
    return {
      status: 'OK', source: p.code, observedAt,
      payload: { institutionalInput: {
        observedAt, source: p.code,
        market: {
          expirationDate, spotPrice: spot, selectedStrike, putOpenInterest: sum((e) => e.putOi), callOpenInterest: sum((e) => e.callOi), strikes,
          oiCoverage, volumeCoverage,
          // El agregado de volumen se entrega siempre que haya alguna barra publicada; su suficiencia la decide el
          // mínimo de política en el evaluador, no el feed, y la cobertura declarada permite juzgarla.
          ...(volumeCoverage.publishedContracts > 0
            ? { putVolume: sum((e) => e.putVolume), callVolume: sum((e) => e.callVolume), currentTotalVolume: sum((e) => e.putVolume) + sum((e) => e.callVolume) }
            : {}),
          ...(chain.openInterestDate ? { openInterestDate: chain.openInterestDate } : {}),
          ...(chain.quoteAsOf ? { quoteAsOf: chain.quoteAsOf } : {}),
        },
        ...(contractVolume ? { contractVolume } : {}),
      } },
    };
  }

  /** Sigue `next_page_token` hasta agotarlo; un tope alcanzado con token pendiente es una cadena incompleta (null). */
  private async paged(url: (token: string | null) => string, headers: Record<string, string>, collect: (data: any) => void): Promise<'OK' | 'INCOMPLETE' | { reason: FeedReason; retryAt?: string }> {
    let token: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const r = await this.getJson(url(token), headers);
      if (!r.ok) return { reason: r.reason, ...(r.retryAt ? { retryAt: r.retryAt } : {}) };
      collect(r.data);
      token = typeof r.data?.next_page_token === 'string' && r.data.next_page_token ? r.data.next_page_token : null;
      if (!token) return 'OK';
    }
    return 'INCOMPLETE';
  }

  private async alpacaChain(symbol: string, expiration: string, selected: string, side: 'C' | 'P', strike: number, today: string, c: FeedCredentials): Promise<ChainData | FeedResult<never>> {
    if (!c.apiKey || !c.secretKey) return unavailable('CREDENTIALS_MISSING', 'El proveedor ALPACA no tiene credenciales generales configuradas.');
    const headers = { 'APCA-API-KEY-ID': c.apiKey, 'APCA-API-SECRET-KEY': c.secretKey };
    const count = (x: unknown) => { const n = x === null || x === undefined || x === '' ? null : num(Number(x)); return n !== null && n >= 0 && Number.isInteger(n) ? n : null; };
    // 1) Contratos (Trading API, solo lectura): OI y su fecha oficial (`open_interest`, `open_interest_date`).
    const rows: ChainRow[] = [];
    const oiDates = new Set<string>();
    let undatedOi = 0;
    const contracts = await this.paged(
      (t) => `https://paper-api.alpaca.markets/v2/options/contracts?underlying_symbols=${encodeURIComponent(symbol)}&expiration_date=${expiration}&limit=10000${t ? `&page_token=${encodeURIComponent(t)}` : ''}`,
      headers,
      (d) => {
        for (const k of Array.isArray(d?.option_contracts) ? d.option_contracts : []) {
          const kStrike = num(Number(k?.strike_price));
          const kSide = k?.type === 'call' ? 'C' : k?.type === 'put' ? 'P' : null;
          if (kStrike === null || kStrike <= 0 || !kSide || typeof k?.symbol !== 'string' || k.expiration_date !== expiration) continue;
          const oi = count(k.open_interest);
          if (oi !== null) { if (typeof k.open_interest_date === 'string' && isoDay(k.open_interest_date)) oiDates.add(k.open_interest_date); else undatedOi += 1; }
          rows.push({ symbol: k.symbol, strike: kStrike, side: kSide, oi, volume: null });
        }
      },
    );
    if (contracts === 'INCOMPLETE') return unavailable('DATA_INCOMPLETE', 'La lista de contratos de Alpaca excede el máximo de páginas; la cadena sería incompleta.');
    if (contracts !== 'OK') return unavailable(contracts.reason, 'Alpaca no entregó los contratos del vencimiento.', contracts.retryAt);
    if (rows.length === 0) return unavailable('DATA_INCOMPLETE', 'Alpaca no publicó contratos para el vencimiento.');
    // Causas distintas, con su propio código y mensaje (antes «ninguna fecha» y «fechas distintas» compartían un único mensaje y
    // un vencimiento sin interés abierto publicado parecía un corte mezclado). Los requisitos no cambian: sin una única fecha oficial
    // coherente no hay evaluación, y ni la fecha ni el valor se inventan.
    if (undatedOi > 0) return unavailable('DATA_INCOMPLETE', `${undatedOi} contratos publican interés abierto sin fecha oficial (open_interest_date); no se les asigna una fecha.`);
    if (oiDates.size === 0) return unavailable('DATA_NOT_PUBLISHED', `Alpaca no publica interés abierto para este vencimiento: 0 de ${rows.length} contratos lo traen (open_interest nulo). Suele ocurrir con vencimientos de listado reciente; no se estima el dato.`);
    if (oiDates.size > 1) return unavailable('DATA_INCOMPLETE', `El interés abierto trae ${oiDates.size} fechas oficiales distintas (${[...oiDates].sort().join(', ')}); no se mezclan cortes.`);
    const openInterestDate = [...oiDates][0]!;
    // 2) Volumen de la sesión: barras diarias oficiales (`/v1beta1/options/bars`), de 100 símbolos por consulta. Sin barra = sin dato.
    // INS-14: la ventana retrocede varias sesiones y el agregado se construye con UNA de las fechas no posteriores
    // al corte que publiquen barras; cuál de ellas, lo decide la elección por cobertura de más abajo. Exigir la
    // fecha de mercado del corte dejaba la cobertura en cero desde la medianoche de Nueva York hasta la apertura
    // siguiente. La ventana evita además necesitar un calendario: un festivo simplemente no publica barras.
    const byDate = new Map<string, Map<string, number>>();
    const windowStart = new Date(Date.parse(`${today}T00:00:00.000Z`) - VOLUME_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (let i = 0; i < rows.length; i += 100) {
      const batchSymbols = new Set(rows.slice(i, i + 100).map((r) => r.symbol));
      const symbols = [...batchSymbols].join(',');
      const bars = await this.paged(
        // Sin `end` (Alpaca aplica el límite de la suscripción; en Basic, retraso de 15 min); se descarta después
        // cualquier barra posterior a la fecha de mercado del corte.
        (t) => `https://data.alpaca.markets/v1beta1/options/bars?symbols=${encodeURIComponent(symbols)}&timeframe=1Day&start=${windowStart}&limit=10000${t ? `&page_token=${encodeURIComponent(t)}` : ''}`,
        headers,
        (d) => {
          for (const [sym, list] of Object.entries<any>(d?.bars ?? {})) {
            if (!batchSymbols.has(sym)) continue;
            for (const b of Array.isArray(list) ? list : []) {
              const volume = count(b?.v);
              if (typeof b?.t !== 'string' || !Number.isFinite(Date.parse(b.t)) || volume === null) continue;
              const date = b.t.slice(0, 10);
              if (!isoDay(date) || date < windowStart || date > today) continue;
              const session = byDate.get(date) ?? new Map<string, number>();
              session.set(sym, volume);
              byDate.set(date, session);
            }
          }
        },
      );
      if (bars === 'INCOMPLETE') return unavailable('DATA_INCOMPLETE', 'Las barras de Alpaca exceden el máximo de páginas; el volumen sería parcial.');
      if (bars !== 'OK') return unavailable(bars.reason, 'Alpaca no entregó las barras de volumen del vencimiento.', bars.retryAt);
    }
    // INS-14-D: una ÚNICA sesión alimenta el agregado. La elección es global a la cadena, no por lote de 100
    // símbolos, para que un contrato que no negoció en la sesión elegida no arrastre la barra de otro día.
    // INS-14-B: se elige la sesión con MAYOR cobertura publicada y, a igualdad, la más reciente. Quedarse sin más con
    // la más reciente hundía la cobertura en los primeros compases de la sesión —cuando solo han negociado unos pocos
    // contratos— y devolvía el core a UNAVAILABLE justo después de abrir. El feed no puede comparar con el mínimo de
    // política porque no la conoce: por INS-09 la cobertura se declara aquí y el mínimo lo aplica el evaluador.
    const volumeSessionDate = [...byDate.entries()]
      .sort((a, b) => a[1].size - b[1].size || a[0].localeCompare(b[0]))
      .pop()?.[0];
    const volumes = volumeSessionDate ? byDate.get(volumeSessionDate)! : new Map<string, number>();
    for (const r of rows) r.volume = volumes.get(r.symbol) ?? null;
    // 3) Cotización del contrato seleccionado: instante fechado por la fuente (`latestQuote.t`), no la captura.
    let quoteAsOf: string | undefined;
    const snap = await this.getJson(
      `https://data.alpaca.markets/v1beta1/options/snapshots/${encodeURIComponent(symbol)}?expiration_date=${expiration}&type=${side === 'C' ? 'call' : 'put'}&strike_price_gte=${strike}&strike_price_lte=${strike}&limit=10`, headers);
    const t = snap.ok ? snap.data?.snapshots?.[selected]?.latestQuote?.t : undefined;
    if (typeof t === 'string' && !Number.isNaN(Date.parse(t))) quoteAsOf = new Date(t).toISOString();
    return { rows, openInterestDate, ...(quoteAsOf ? { quoteAsOf } : {}), ...(volumeSessionDate ? { volumeSessionDate } : {}) };
  }

  private async yahooChain(symbol: string, expiration: string): Promise<ChainData | FeedResult<never>> {
    const session = this.o.yahooSession;
    if (!session) return unavailable('PROVIDER_NOT_SUPPORTED', 'La sesión pública de Yahoo no está disponible en este servidor.');
    const date = Math.floor(Date.parse(`${expiration}T00:00:00Z`) / 1000);
    const fetchOnce = async (refresh: boolean) => {
      const { cookie, crumb } = await session(refresh);
      return this.fetcher(`https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol)}?crumb=${encodeURIComponent(crumb)}&date=${date}`, { headers: { 'User-Agent': 'Mozilla/5.0', Cookie: cookie } });
    };
    let data: any;
    try {
      let res = await fetchOnce(false);
      if (res.status === 401) res = await fetchOnce(true);
      if (res.status === 401 || res.status === 403) return unavailable('PROVIDER_REJECTED', 'Yahoo rechazó la consulta de la cadena.');
      if (!res.ok) return unavailable('PROVIDER_UNREACHABLE', 'Yahoo no entregó la cadena.');
      data = await res.json();
    } catch {
      return unavailable('PROVIDER_UNREACHABLE', 'Yahoo no entregó la cadena.');
    }
    const opt = data?.optionChain?.result?.[0]?.options?.[0];
    if (!opt) return unavailable('DATA_INCOMPLETE', 'Yahoo no publicó contratos para el vencimiento.');
    const count = (x: unknown) => { const n = num(x); return n !== null && n >= 0 && Number.isInteger(n) ? n : null; };
    const pick = (list: unknown, side: 'C' | 'P'): ChainRow[] => (Array.isArray(list) ? list : []).flatMap((k): ChainRow[] => {
      const strike = num(k?.strike);
      return strike !== null && strike > 0 && typeof k?.contractSymbol === 'string' ? [{ symbol: k.contractSymbol, strike, side, oi: count(k.openInterest), volume: count(k.volume) }] : [];
    });
    // Yahoo no publica la fecha oficial del OI ni la hora de la cotización: no se inventan (el core, con política por fuente, queda UNAVAILABLE).
    return { rows: [...pick(opt.calls, 'C'), ...pick(opt.puts, 'P')] };
  }

  /**
   * INS-04 por contrato individual: volumen de hasta 20 sesiones bursátiles ANTERIORES al corte, del proveedor activo de
   * OPTION_VOLUME_HISTORY (Tradier `markets/history` o Alpaca `options/bars`). Solo cuentan observaciones diarias
   * REALES: una sesión sin barra nunca se completa con cero. Se entregan las publicadas con su cobertura declarada
   * (INS-11) y su rango de fechas; sin ninguna, UNAVAILABLE. El mínimo lo aplica el evaluador, no el feed.
   */
  async optionVolumeHistory(contractSymbol: string, asOf: string, datastore: Datastore): Promise<FeedResult<Record<string, unknown>>> {
    if (!/^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(contractSymbol) || Number.isNaN(Date.parse(asOf))) return unavailable('INVALID_REQUEST', 'Símbolo OCC o corte inválidos.');
    const p = await this.active('OPTION_VOLUME_HISTORY', datastore, ['TRADIER', 'ALPACA']);
    if (!p.ok) return p.failure;
    const asOfDay = marketDay(new Date(asOf));
    const start = new Date(Date.parse(asOf) - 45 * 86_400_000).toISOString().slice(0, 10);
    let bars: Array<{ date: string; volume: number }>;
    if (p.code === 'TRADIER') {
      const token = p.credentials.apiKey;
      if (!token) return unavailable('CREDENTIALS_MISSING', 'El proveedor TRADIER no tiene credencial general configurada.');
      const r = await this.getJson(`https://api.tradier.com/v1/markets/history?symbol=${encodeURIComponent(contractSymbol)}&interval=daily&start=${start}&end=${asOfDay}`,
        { Authorization: `Bearer ${token}`, Accept: 'application/json' });
      if (!r.ok) return unavailable(r.reason, 'Tradier no entregó el historial del contrato.', r.retryAt);
      const raw = r.data?.history?.day;
      const days: any[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
      bars = days.filter((d) => typeof d?.date === 'string' && isoDay(d.date) && num(d.volume) !== null).map((d) => ({ date: d.date as string, volume: d.volume as number }));
    } else {
      const { apiKey, secretKey } = p.credentials;
      if (!apiKey || !secretKey) return unavailable('CREDENTIALS_MISSING', 'El proveedor ALPACA no tiene credenciales generales configuradas.');
      // Corte actual (±5 min del reloj): sin `end`, para que Basic aplique su límite; corte histórico explícito: se conserva `end`.
      // En ambos casos solo cuentan barras con fecha ≤ corte (`prior` < día de corte; `todayBar` = día de corte).
      const current = Math.abs(this.now().getTime() - Date.parse(asOf)) <= 300_000;
      const r = await this.getJson(`https://data.alpaca.markets/v1beta1/options/bars?symbols=${encodeURIComponent(contractSymbol)}&timeframe=1Day&start=${start}${current ? '' : `&end=${asOfDay}`}&limit=100&sort=asc`,
        { 'APCA-API-KEY-ID': apiKey, 'APCA-API-SECRET-KEY': secretKey });
      if (!r.ok) return unavailable(r.reason, 'Alpaca no entregó el historial del contrato.', r.retryAt);
      const list = r.data?.bars?.[contractSymbol];
      if (!Array.isArray(list)) return unavailable('DATA_INCOMPLETE', 'Alpaca no publicó barras para el contrato.');
      bars = list.filter((b: any) => typeof b?.t === 'string' && num(b.v) !== null).map((b: any) => ({ date: String(b.t).slice(0, 10), volume: b.v as number }));
    }
    const prior = [...new Map(bars.filter((b) => b.date < asOfDay).map((b) => [b.date, b])).values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-REQUESTED_SESSIONS);
    // INS-11: un historial más corto que las 20 sesiones solicitadas ya NO se rechaza; se entrega con su cobertura
    // declarada y es el evaluador quien decide, contra el mínimo de política, si sostiene la alerta. Sin ninguna
    // sesión no hay nada que promediar ni que declarar, y eso sí sigue siendo un historial ausente.
    if (prior.length === 0) return unavailable('DATA_INCOMPLETE', `El proveedor no publicó ninguna de las ${REQUESTED_SESSIONS} sesiones previas de ${contractSymbol}.`);
    const todayBar = bars.find((b) => b.date === asOfDay);
    // La media se divide entre las sesiones PUBLICADAS, no entre 20: dividir entre 20 un historial de 9 sesiones
    // equivaldría a rellenar once con ceros, que es justo lo que INS-06 e INS-08 prohíben.
    const average = prior.reduce((acc, b) => acc + b.volume, 0) / prior.length;
    return {
      status: 'OK', source: p.code, observedAt: this.now().toISOString(),
      payload: {
        scope: 'PER_CONTRACT', contractSymbol, sessions: prior, avgDailyVolume20D: average,
        // INS-11: la ventana de consulta abarca mas sesiones que las solicitadas, de modo que `publishedSessions`
        // puede llegar a 20 sin ser las 20 ANTERIORES al corte. El rango real se declara para que el universo sea
        // auditable y nadie lea una media de seis semanas como si fuera la de las ultimas cuatro.
        sessionCoverage: { publishedSessions: prior.length, requestedSessions: REQUESTED_SESSIONS,
          firstSessionDate: prior[0]!.date, lastSessionDate: prior[prior.length - 1]!.date },
        currentVolume: todayBar ? todayBar.volume : null, currentVolumeDate: todayBar ? asOfDay : null,
        ratio: todayBar && average > 0 ? todayBar.volume / average : null,
      },
    };
  }

  /**
   * NOTICIAS — Alpaca News (primaria) + earnings de Finnhub. Las fuentes se declaran con su estado: una caída de
   * una no inventa artículos. RSS: sin feeds configurados, no se declara. `lookbackHours`/`freshnessLimitSeconds`
   * los fija el llamador (parámetros del modelo, no datos del proveedor).
   * Si `expirationDate` es undefined, se entregan las noticias generales y earnings queda UNKNOWN con motivo
   * EXPIRATION_NOT_SPECIFIED (sin consultar el calendario de vencimiento).
   *
   * Calendario de earnings (REQ-MFU-06 a 10): la consulta abarca desde `probeLookbackDays` antes del corte hasta el
   * vencimiento, en UNA sola solicitud, y se clasifica por pertenencia a la ventana del contrato
   * `[fecha UTC del corte, vencimiento]`. Una fecha en ventana produce SCHEDULED y decide el veto ANTES de mirar
   * horizonte o cobertura. Sin fechas en ventana, la ausencia se certifica como NONE_SCHEDULED solo si alguna fecha
   * válida del símbolo prueba que el proveedor lo cubre y el horizonte no excede `maxHorizonDays` (inclusivo); la
   * prueba viaja en `coverageProvenBy` porque el esquema del core no admite `dates` fuera de SCHEDULED. En cualquier
   * otro caso se conserva UNKNOWN con motivo: COVERAGE_UNPROVEN, HORIZON_EXCEEDED o COVERAGE_POLICY_MISSING. Un fallo
   * del proveedor, un rechazo o un bloqueo de cuota nunca certifican ausencia ni se leen como lista vacía observada.
   */
  async noticias(symbol: string, expirationDate: string | undefined, params: NoticiasParams, datastore: Datastore): Promise<FeedResult<Record<string, unknown>>> {
    if (!SYMBOL.test(symbol) || (expirationDate !== undefined && !isoDay(expirationDate))) return unavailable('INVALID_REQUEST', 'Símbolo o vencimiento inválidos.');
    const now = this.now();
    const observedAt = now.toISOString();
    const sources: Array<Record<string, unknown>> = [];
    const articles: Array<Record<string, unknown>> = [];
    // Una capacidad sin proveedor utilizable NO es una fuente (el contrato del core solo admite proveedores): si el catálogo
    // nombra un proveedor admitido sin adaptador (p. ej. RSS) se declara con ese nombre; si no, queda como brecha explícita.
    const gaps: Array<Record<string, unknown>> = [];
    const declareUnusable = (capability: string, r: { failure: FeedResult<never>; providerCode?: string }) => {
      const errorCode = r.failure.status === 'UNAVAILABLE' ? r.failure.reasonCode : 'UNKNOWN';
      if (r.providerCode && NEWS_SOURCE_NAMES.has(r.providerCode)) sources.push({ source: r.providerCode, status: 'UNAVAILABLE', observedAt, errorCode });
      else gaps.push({ capability, errorCode, ...(r.providerCode ? { providerCode: r.providerCode } : {}) });
    };

    const news = await this.active('NEWS', datastore, ['ALPACA', 'FINNHUB']);
    if (!news.ok) {
      declareUnusable('NEWS', news);
    } else if (news.code === 'ALPACA') {
      const alpacaKey = news.credentials.apiKey, alpacaSecret = news.credentials.secretKey;
      if (alpacaKey && alpacaSecret) {
        const start = new Date(now.getTime() - params.lookbackHours * 3600_000).toISOString();
        const r = await this.getJson(
          `https://data.alpaca.markets/v1beta1/news?symbols=${encodeURIComponent(symbol)}&start=${encodeURIComponent(start)}&limit=50&sort=desc`,
          { 'APCA-API-KEY-ID': alpacaKey, 'APCA-API-SECRET-KEY': alpacaSecret },
        );
        if (r.ok && Array.isArray(r.data?.news)) {
          sources.push({ source: 'ALPACA', status: 'OK', observedAt });
          for (const n of r.data.news) {
            if (n?.id === undefined || typeof n.headline !== 'string' || typeof n.created_at !== 'string') continue;
            articles.push({
              id: String(n.id), source: 'ALPACA', headline: n.headline, symbols: Array.isArray(n.symbols) ? n.symbols : [symbol],
              publishedAt: new Date(n.created_at).toISOString(),
              ...(typeof n.url === 'string' ? { url: n.url } : {}), ...(typeof n.summary === 'string' && n.summary ? { summary: n.summary } : {}),
            });
          }
        } else {
          sources.push({ source: 'ALPACA', status: 'UNAVAILABLE', observedAt, errorCode: r.ok ? 'INVALID_RESPONSE' : r.reason });
        }
      } else {
        sources.push({ source: 'ALPACA', status: 'UNAVAILABLE', observedAt, errorCode: 'CREDENTIALS_MISSING' });
      }
    } else if (news.code === 'FINNHUB') {
      const finnhubKey = news.credentials.apiKey;
      if (finnhubKey) {
        const from = new Date(now.getTime() - params.lookbackHours * 3600_000).toISOString().slice(0, 10);
        const to = now.toISOString().slice(0, 10);
        const adapter = this.finnhubAdapter ?? new FinnhubAdapter({ fetcher: this.fetcher, clock: this.now });
        const res = await adapter.getCompanyNews(symbol, finnhubKey, from, to);
        if (res.ok) {
          sources.push({ source: 'FINNHUB', status: 'OK', observedAt });
          for (const a of res.data) {
            articles.push({
              id: a.id, source: 'FINNHUB', headline: a.headline, symbols: a.symbols,
              publishedAt: a.publishedAt,
              ...(a.url ? { url: a.url } : {}), ...(a.summary ? { summary: a.summary } : {}),
            });
          }
        } else {
          sources.push({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt, errorCode: res.reason });
        }
      } else {
        sources.push({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt, errorCode: 'CREDENTIALS_MISSING' });
      }
    }

    // Earnings de Finnhub: sin fecha de vencimiento no hay ventana de contrato ni horizonte; no se consulta el
    // calendario y se entrega UNKNOWN con motivo explícito (REQ-MFU-10).
    let earnings: Record<string, unknown>;
    if (expirationDate === undefined) {
      earnings = { status: 'UNKNOWN', dates: [], source: 'NONE', observedAt, reason: 'EXPIRATION_NOT_SPECIFIED' };
    } else {
      const policy = params.earningsCoverage;
      // La fuente del calendario es el proveedor activo REAL (FINNHUB o FMP); sin proveedor utilizable, NONE (no se consultó ninguno).
      let calendarSource = 'NONE';
      const unknown = (reason: EarningsReason): Record<string, unknown> =>
        ({ status: 'UNKNOWN', dates: [], source: calendarSource, observedAt, reason });
      // Sin política explícita no se certifica nada; el veto por fechas en ventana sí sigue vigente (REQ-MFU-08).
      earnings = unknown(policy === undefined ? 'COVERAGE_POLICY_MISSING' : 'COVERAGE_UNPROVEN');
      const corp = await this.active('CORPORATE_ACTIONS', datastore, ['FINNHUB', 'FMP']);
      if (corp.ok) {
        calendarSource = corp.code;
        earnings = unknown(policy === undefined ? 'COVERAGE_POLICY_MISSING' : 'COVERAGE_UNPROVEN');
      }
      if (!corp.ok) {
        declareUnusable('CORPORATE_ACTIONS', corp);
      } else if (corp.code === 'FMP') {
        const fmpKey = corp.credentials.apiKey;
        if (!fmpKey) {
          sources.push({ source: 'FMP', status: 'UNAVAILABLE', observedAt, errorCode: 'CREDENTIALS_MISSING' });
        } else {
          const windowStart = observedAt.slice(0, 10);
          const lookbackDays = policy?.probeLookbackDays ?? 0;
          const from = new Date(Date.parse(`${windowStart}T00:00:00Z`) - lookbackDays * 86_400_000).toISOString().slice(0, 10);
          const quotaFetcher = this.createQuotaFetcher('FMP', fmpKey);
          const adapter = this.fmpAdapter ?? new FmpAdapter({ clientTransport: quotaFetcher, clock: this.now });
          const res = await adapter.getEarningsCalendar(symbol, from, expirationDate, fmpKey);
          if (res.ok) {
            sources.push({ source: 'FMP', status: 'OK', observedAt });
            const valid = res.data.filter((e) => typeof e?.date === 'string' && isoDay(e.date) && !Number.isNaN(Date.parse(`${e.date}T00:00:00Z`)))
              .map((e) => ({ date: e.date, timing: e.timing }));
            const unique = [...new Map(valid.map((d: { date: string }) => [d.date, d])).values()] as Array<{ date: string; timing: string }>;
            const inWindow = unique.filter((d) => d.date >= windowStart && d.date <= expirationDate);
            const outside = unique.filter((d) => d.date < windowStart || d.date > expirationDate);
            if (inWindow.length > 0) {
              earnings = { status: 'SCHEDULED', dates: inWindow, source: 'FMP', observedAt, coverageEnd: expirationDate };
            } else if (policy !== undefined && outside.length > 0) {
              const horizonDays = (Date.parse(`${expirationDate}T00:00:00Z`) - Date.parse(`${windowStart}T00:00:00Z`)) / 86_400_000;
              if (horizonDays < 0) {
                earnings = unknown('EXPIRATION_ELAPSED');
              } else if (horizonDays > policy.maxHorizonDays) {
                earnings = unknown('HORIZON_EXCEEDED');
              } else {
                earnings = { status: 'NONE_SCHEDULED', dates: [], source: 'FMP', observedAt, coverageEnd: expirationDate,
                  coverageProvenBy: outside.map((d) => d.date).sort().at(-1) };
              }
            }
          } else {
            sources.push({ source: 'FMP', status: 'UNAVAILABLE', observedAt, errorCode: res.reason, ...(res.retryAt ? { retryAt: res.retryAt } : {}) });
            earnings = unknown(policy === undefined ? 'COVERAGE_POLICY_MISSING' : 'COVERAGE_UNPROVEN');
          }
        }
      } else if (corp.code === 'FINNHUB') {
        const finKey = corp.credentials.apiKey;
        if (finKey) {
        // Ventana ampliada hacia atrás (design D-1): una sola solicitud entrega el veto y la prueba de cobertura.
        const windowStart = observedAt.slice(0, 10);
        const lookbackDays = policy?.probeLookbackDays ?? 0;
        const from = new Date(Date.parse(`${windowStart}T00:00:00Z`) - lookbackDays * 86_400_000).toISOString().slice(0, 10);
        const r = await this.getJson(
          `https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${expirationDate}&symbol=${encodeURIComponent(symbol)}`,
          { 'X-Finnhub-Token': finKey },
        );
        const cal = r.ok ? r.data?.earningsCalendar : undefined;
        if (r.ok && Array.isArray(cal)) {
          sources.push({ source: 'FINNHUB', status: 'OK', observedAt });
          const valid = cal.filter((e: any) => typeof e?.date === 'string' && isoDay(e.date) && !Number.isNaN(Date.parse(`${e.date}T00:00:00Z`)) && new Date(`${e.date}T00:00:00Z`).toISOString().startsWith(e.date))
            .map((e: any) => ({ date: e.date as string, timing: e.hour === 'bmo' ? 'BMO' : e.hour === 'amc' ? 'AMC' : 'UNKNOWN' }));
          const unique = [...new Map(valid.map((d: { date: string }) => [d.date, d])).values()] as Array<{ date: string; timing: string }>;
          // Clasificación por pertenencia a la ventana del contrato [fecha UTC del corte, vencimiento], inclusiva.
          const inWindow = unique.filter((d) => d.date >= windowStart && d.date <= expirationDate);
          const outside = unique.filter((d) => d.date < windowStart || d.date > expirationDate);
          if (inWindow.length > 0) {
            // El veto se decide primero y no lo suprimen el horizonte ni la prueba de cobertura (REQ-MFU-08).
            earnings = { status: 'SCHEDULED', dates: inWindow, source: 'FINNHUB', observedAt, coverageEnd: expirationDate };
          } else if (policy !== undefined && outside.length > 0) {
            // La ausencia solo se certifica con cobertura probada y dentro del horizonte inclusivo (REQ-MFU-06/07).
            const horizonDays = (Date.parse(`${expirationDate}T00:00:00Z`) - Date.parse(`${windowStart}T00:00:00Z`)) / 86_400_000;
            if (horizonDays < 0) {
              // Vencimiento ya transcurrido: la ventana del contrato está vacía y no hay ausencia que certificar.
              earnings = unknown('EXPIRATION_ELAPSED');
            } else if (horizonDays > policy.maxHorizonDays) {
              earnings = unknown('HORIZON_EXCEEDED');
            } else {
              // `dates` vacío: el esquema del core no admite fechas fuera de SCHEDULED; la prueba va aparte (design D-5).
              earnings = { status: 'NONE_SCHEDULED', dates: [], source: 'FINNHUB', observedAt, coverageEnd: expirationDate,
                coverageProvenBy: outside.map((d) => d.date).sort().at(-1) };
            }
          }
        } else {
          sources.push({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt, errorCode: r.ok ? 'INVALID_RESPONSE' : r.reason });
          // Un fallo de proveedor nunca certifica ni se confunde con una lista vacía observada (REQ-MFU-09).
          earnings = unknown(policy === undefined ? 'COVERAGE_POLICY_MISSING' : 'COVERAGE_UNPROVEN');
        }
      } else {
        sources.push({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt, errorCode: 'CREDENTIALS_MISSING' });
      }
    }
  }

    if (!sources.some((s) => s.status === 'OK')) return unavailable('CREDENTIALS_MISSING', 'Ninguna fuente de noticias o earnings está disponible (proveedor no configurado, credenciales o permisos).');
    const corpSource = sources.find((s) => (s.source === 'FINNHUB' || s.source === 'FMP') && s.status === 'OK')?.source ?? 'FINNHUB';
    return {
      status: 'OK', source: `ALPACA+${corpSource}`, observedAt,
      payload: { ...(expirationDate ? { expirationDate } : {}), articles, sources, earnings, ...(gaps.length > 0 ? { capabilityGaps: gaps } : {}),
        lookbackHours: params.lookbackHours, freshnessLimitSeconds: params.freshnessLimitSeconds },
    };
  }
}
