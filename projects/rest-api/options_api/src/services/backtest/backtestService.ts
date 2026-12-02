import {
  BacktestAutoRequestSchema,
  BacktestContractsQuerySchema,
  BacktestRequestSchema,
  type BacktestAutoRequestInput,
  type BacktestAutoResult,
  type BacktestContractsQueryInput,
  type BacktestContractsResponse,
  type BacktestReasonCode,
  type BacktestRequestInput,
  type BacktestResult,
} from '@sixseven/contracts';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  checkUnderlyingCoverage,
  isMonthlyExpiration,
  listEntryContracts,
  requiredWarmupSessions,
  runAutomaticBacktest,
  simulateHistoricalPosition,
  type HistoricalDataset,
  type OptionBar,
  type OptionContractInfo,
  type UnderlyingBar,
  type CoverageInput,
} from '@sixseven/quant-core';
import { isAlpacaHost, PROCESS_QUOTA, QuotaRegistry, quotaKey } from '../f2a/providerQuota.js';
import type { Datastore, FeedCredentials, Fetcher, ProviderResolution } from '../f2a/coreFeeds.js';

/**
 * Servicio de solo lectura de la simulación histórica (D9, D15; BKT-16, BKT-17, BKT-19, BKT-20).
 * Descarga un superconjunto de datos y delega toda decisión al motor puro de quant-core, que decide con datos `<= D`.
 * No escribe en bases, no crea órdenes y no llama a endpoints de trading.
 */
export type BacktestCapability = 'BARS' | 'OPTION_CHAIN' | 'OPTION_VOLUME_HISTORY';
export interface BacktestProviderPort {
  resolve(capability: BacktestCapability, datastore: Datastore): Promise<ProviderResolution>;
}

export interface BacktestServiceOptions {
  providers: BacktestProviderPort;
  fetcher?: Fetcher | undefined;
  now?: (() => Date) | undefined;
  quota?: QuotaRegistry | undefined;
  /** Feed de acciones de Alpaca (`iex` o `sip`); se declara en el resultado. */
  stockFeed?: string | undefined;
  /** Plazo total de una ejecución automática, descargas incluidas (por defecto 120 s). */
  maxAutoRunMs?: number | undefined;
  /** Cede el control al bucle de eventos durante el cálculo automático (por defecto `setImmediate`). */
  yieldToEventLoop?: (() => Promise<void>) | undefined;
}

/** Ya hay una ejecución automática en curso en este proceso (se responde 429 para no bloquear la API). */
export class BacktestBusyError extends Error {
  constructor() {
    super('Ya hay una simulación automática en curso; inténtalo de nuevo en unos segundos.');
    this.name = 'BacktestBusyError';
  }
}

export class BacktestValidationError extends Error {
  constructor(readonly issues: { path: string; message: string }[]) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.name = 'BacktestValidationError';
  }
}

class BacktestUnavailable extends Error {
  constructor(readonly reasonCode: BacktestReasonCode, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
  }
}

const SUPPORTED_PROVIDER = 'ALPACA';
const DATA_HOST = 'https://data.alpaca.markets';
const TRADING_HOST = 'https://paper-api.alpaca.markets';
const MAX_PAGES = 60;
const MAX_ENTRY_CONTRACTS = 2000;
const ENTRY_HORIZON_DAYS = 120;
/** Días naturales que cubren las 10 sesiones previas de existencia (D2) con festivos. */
const EXISTENCE_LOOKBACK_DAYS = 20;
const CHART_MARGIN_DAYS = 20;
const DAY_MS = 86_400_000;

const NY_PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

function nyParts(instant: Date): { date: string; hour: number } {
  const parts = Object.fromEntries(NY_PARTS.formatToParts(instant).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** Fecha de la sesión en Nueva York de una vela diaria. */
const sessionDate = (timestamp: string) => nyParts(new Date(timestamp)).date;

/** Última fecha cuya sesión ya cerró (16:00 Nueva York). */
export function lastClosedSessionDate(now: Date): string {
  const { date, hour } = nyParts(now);
  return hour >= 16 ? date : addDays(date, -1);
}

/** Calentamiento en días naturales para reunir `sessions` sesiones con margen de festivos (D4, BKT-25-C). */
const warmupCalendarDays = (sessions: number) => Math.ceil((sessions * 7) / 5) + 30;


type OptionType = 'CALL' | 'PUT';
interface Credentials { apiKey: string; secretKey: string }

export class BacktestService {
  private readonly fetcher: Fetcher;
  private readonly now: () => Date;
  private readonly quota: QuotaRegistry;
  private readonly stockFeed: string;
  private readonly maxAutoRunMs: number;
  private readonly yieldToEventLoop: () => Promise<void>;
  /** Plazo de la ejecución automática en curso, visible solo dentro de su contexto asíncrono. */
  private readonly deadline = new AsyncLocalStorage<number>();
  private autoRunning = false;

  constructor(private readonly o: BacktestServiceOptions) {
    this.quota = o.quota ?? (o.fetcher ? new QuotaRegistry() : PROCESS_QUOTA);
    this.fetcher = o.fetcher ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }));
    this.now = o.now ?? (() => new Date());
    this.stockFeed = o.stockFeed ?? 'iex';
    this.maxAutoRunMs = o.maxAutoRunMs ?? 120_000;
    this.yieldToEventLoop = o.yieldToEventLoop ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  }

  /** Lanza `LIMIT_EXCEEDED` si la ejecución automática en curso superó su plazo. */
  private checkDeadline(): void {
    const until = this.deadline.getStore();
    if (until !== undefined && this.now().getTime() > until) {
      throw new BacktestUnavailable('LIMIT_EXCEEDED', 'La simulación automática superó el tiempo máximo por ejecución.', { maxRunMs: this.maxAutoRunMs });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Endpoints
  // ---------------------------------------------------------------------------------------------

  /** `GET /api/v2/backtests/contracts` (BKT-05). */
  async contracts(input: BacktestContractsQueryInput, datastore: Datastore): Promise<BacktestContractsResponse> {
    const query = BacktestContractsQuerySchema.parse(input);
    this.assertConcluded(query.entryDate, 'entryDate');
    return this.guard(async (provider) => {
      const creds = await this.resolveAll(query.premiumPolicy, datastore);
      provider.value = SUPPORTED_PROVIDER;
      const optionType: OptionType = query.strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
      const warmupStart = addDays(query.entryDate, -warmupCalendarDays(query.realizedVolSessions + 1 + 10));
      const underlying = await this.underlying(query.symbol, warmupStart, minDate(addDays(query.entryDate, 7), this.lastClosed()), creds.bars);
      this.assertCoverage({ underlying, start: query.entryDate, warmupSessions: query.realizedVolSessions + 1, end: query.entryDate, strictEnd: true });
      const entry = underlying.find((b) => b.date >= query.entryDate);
      await this.assertNoSplits(query.symbol, warmupStart, entry?.date ?? query.entryDate, creds.bars);
      const options = entry && query.premiumPolicy !== 'ESTIMATED_ONLY'
        ? await this.entryView(query.symbol, optionType, entry, query.strikeBand, creds.options!)
        : { contracts: [], bars: {} };
      return listEntryContracts(query, this.dataset(query.symbol, underlying, options.contracts, options.bars));
    });
  }

  /** `POST /api/v2/backtests/run` (BKT-01 a BKT-18). */
  async run(input: BacktestRequestInput, datastore: Datastore): Promise<BacktestResult> {
    const request = BacktestRequestSchema.parse(input);
    // BKT-01-C: tanto el vencimiento como el cierre anticipado deben haber concluido (el cierre es anterior al vencimiento).
    this.assertConcluded(request.expiration, 'expiration');
    return this.guard(async (provider) => {
      const creds = await this.resolveAll(request.premiumPolicy, datastore);
      provider.value = SUPPORTED_PROVIDER;
      const optionType: OptionType = request.strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
      const warmupStart = addDays(request.entryDate, -warmupCalendarDays(request.realizedVolSessions + 1 + 10));
      const underlying = await this.underlying(request.symbol, warmupStart, minDate(addDays(request.expiration, CHART_MARGIN_DAYS), this.lastClosed()), creds.bars);
      this.assertCoverage({ underlying, start: request.entryDate, warmupSessions: request.realizedVolSessions + 1, end: request.expiration, strictEnd: true, gapEnd: request.exitDate ?? request.expiration });
      const entry = underlying.find((b) => b.date >= request.entryDate);
      // BKT-15: splits entre el inicio del calentamiento y el fin real del periodo (salida o vencimiento).
      await this.assertNoSplits(request.symbol, warmupStart, request.exitDate ?? request.expiration, creds.bars);
      let contracts: OptionContractInfo[] = [];
      let bars: Record<string, OptionBar[]> = {};
      if (entry && request.premiumPolicy !== 'ESTIMATED_ONLY') {
        // D9.5: la misma vista de entrada que `/contracts`, para BKT-01-D y la precedencia de BKT-29.
        const view = await this.entryView(request.symbol, optionType, entry, request.strikeBand, creds.options!);
        contracts = view.contracts;
        bars = view.bars;
        const chosen = await this.listContracts(request.symbol, optionType, { expiration: request.expiration, strikeGte: request.strike, strikeLte: request.strike }, creds.options!.chain);
        for (const c of chosen) {
          if (!contracts.some((x) => x.contractSymbol === c.contractSymbol)) contracts.push(c);
          const extra = await this.optionBars([c.contractSymbol], addDays(entry.date, -EXISTENCE_LOOKBACK_DAYS), minDate(request.exitDate ?? request.expiration, this.lastClosed()), creds.options!.bars);
          bars[c.contractSymbol] = extra[c.contractSymbol] ?? [];
        }
      }
      return simulateHistoricalPosition(request, this.dataset(request.symbol, underlying, contracts, bars));
    });
  }

  /** `POST /api/v2/backtests/auto` (BKT-19 a BKT-27). */
  async auto(input: BacktestAutoRequestInput, datastore: Datastore): Promise<BacktestAutoResult> {
    const request = BacktestAutoRequestSchema.parse(input);
    this.assertConcluded(request.end, 'end');
    // Una sola ejecución automática a la vez por proceso: el cálculo es intensivo y no debe dejar sin servicio al resto de la API.
    if (this.autoRunning) throw new BacktestBusyError();
    this.autoRunning = true;
    try {
      return await this.deadline.run(this.now().getTime() + this.maxAutoRunMs, () => this.autoWork(request, datastore));
    } finally {
      this.autoRunning = false;
    }
  }

  private autoWork(request: ReturnType<typeof BacktestAutoRequestSchema.parse>, datastore: Datastore): Promise<BacktestAutoResult> {
    return this.guard(async (provider) => {
      const creds = await this.resolveAll(request.premiumPolicy, datastore);
      provider.value = SUPPORTED_PROVIDER;
      const optionType: OptionType = request.strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
      const warmupSessions = requiredWarmupSessions(request);
      const warmupStart = addDays(request.start, -warmupCalendarDays(warmupSessions));
      const underlying = await this.underlying(request.symbol, warmupStart, minDate(addDays(request.end, CHART_MARGIN_DAYS), this.lastClosed()), creds.bars);
      this.assertCoverage({ underlying, start: request.start, warmupSessions, end: request.end, strictEnd: false, reachLastMonthlyExpiration: true });
      await this.assertNoSplits(request.symbol, warmupStart, request.end, creds.bars);
      let contracts: OptionContractInfo[] = [];
      let bars: Record<string, OptionBar[]> = {};
      if (request.premiumPolicy !== 'ESTIMATED_ONLY') {
        const universe = await this.automaticUniverse(request, optionType, underlying, creds.options!);
        contracts = universe.contracts;
        bars = universe.bars;
      }
      return runAutomaticBacktest(request, this.dataset(request.symbol, underlying, contracts, bars), {
        yieldEverySessions: 10,
        yieldControl: async () => {
          await this.yieldToEventLoop();
          this.checkDeadline();
        },
      });
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Proveedores (BKT-17, BKT-20)
  // ---------------------------------------------------------------------------------------------

  private async resolveAll(policy: string, datastore: Datastore) {
    const bars = await this.credentialsFor('BARS', datastore);
    if (policy === 'ESTIMATED_ONLY') return { bars, options: undefined };
    const chain = await this.credentialsFor('OPTION_CHAIN', datastore);
    const optionBars = await this.credentialsFor('OPTION_VOLUME_HISTORY', datastore);
    return { bars, options: { chain, bars: optionBars } };
  }

  private async credentialsFor(capability: BacktestCapability, datastore: Datastore): Promise<Credentials> {
    let resolution: ProviderResolution;
    try {
      resolution = await this.o.providers.resolve(capability, datastore);
    } catch {
      throw new BacktestUnavailable('PROVIDER_ERROR', 'No se pudo leer el catálogo de proveedores de la base activa.', { capability });
    }
    if (!resolution.ok) {
      if (resolution.reason === 'NOT_CONFIGURED') throw new BacktestUnavailable('PROVIDER_NOT_CONFIGURED', `La capacidad ${capability} no tiene proveedor activo configurado.`, { capability });
      throw new BacktestUnavailable('PROVIDER_ERROR', 'No se pudo leer el catálogo de proveedores de la base activa.', { capability });
    }
    if (resolution.providerCode !== SUPPORTED_PROVIDER) {
      throw new BacktestUnavailable('PROVIDER_NOT_SUPPORTED', `El proveedor activo de ${capability} (${resolution.providerCode}) no tiene adaptador de simulación histórica; solo ${SUPPORTED_PROVIDER}.`, { capability, provider: resolution.providerCode });
    }
    const c: FeedCredentials = resolution.credentials;
    if (!c.apiKey || !c.secretKey) throw new BacktestUnavailable('CREDENTIALS_MISSING', `El proveedor ${SUPPORTED_PROVIDER} de ${capability} no tiene credenciales generales configuradas.`, { capability });
    return { apiKey: c.apiKey, secretKey: c.secretKey };
  }

  private async getJson(url: string, creds: Credentials): Promise<any> {
    this.checkDeadline();
    const host = new URL(url).host;
    const key = quotaKey(host, creds.apiKey);
    const blocked = this.quota.bloqueadoHasta(key, this.now().getTime());
    if (blocked !== null) throw new BacktestUnavailable('RATE_LIMITED', 'El proveedor está bloqueado por cuota.', { retryAt: new Date(blocked).toISOString() });
    let res: Response;
    try {
      res = await this.fetcher(url, { headers: { 'APCA-API-KEY-ID': creds.apiKey, 'APCA-API-SECRET-KEY': creds.secretKey } });
    } catch {
      throw new BacktestUnavailable('PROVIDER_ERROR', 'El proveedor no respondió.', { host });
    }
    if (res.status === 429) {
      const retryAt = new Date(this.quota.registrar429(key, isAlpacaHost(host), res.headers, this.now().getTime())).toISOString();
      throw new BacktestUnavailable('RATE_LIMITED', 'El proveedor respondió 429 (cuota agotada).', { retryAt });
    }
    if (res.status === 401 || res.status === 403) throw new BacktestUnavailable('PROVIDER_ERROR', 'El proveedor rechazó las credenciales.', { host, status: res.status });
    if (!res.ok) throw new BacktestUnavailable('PROVIDER_ERROR', 'El proveedor devolvió un error.', { host, status: res.status });
    try {
      return await res.json();
    } catch {
      throw new BacktestUnavailable('PROVIDER_ERROR', 'Respuesta no válida del proveedor.', { host });
    }
  }

  private async paged(base: string, creds: Credentials, collect: (data: any) => void, onOverflow: BacktestReasonCode = 'DATA_INCOMPLETE'): Promise<void> {
    let token: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await this.getJson(`${base}${token ? `&page_token=${encodeURIComponent(token)}` : ''}`, creds);
      collect(data);
      token = typeof data?.next_page_token === 'string' && data.next_page_token ? data.next_page_token : null;
      if (!token) return;
    }
    throw new BacktestUnavailable(onOverflow, 'La respuesta del proveedor excede el máximo de páginas.', { url: base.split('?')[0] });
  }

  // ---------------------------------------------------------------------------------------------
  // Datos
  // ---------------------------------------------------------------------------------------------

  private async underlying(symbol: string, start: string, end: string, creds: Credentials): Promise<UnderlyingBar[]> {
    const out = new Map<string, UnderlyingBar>();
    const url = `${DATA_HOST}/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=1Day&start=${start}&end=${end}&limit=1000&adjustment=raw&feed=${encodeURIComponent(this.stockFeed)}&sort=asc`;
    await this.paged(url, creds, (data) => {
      for (const b of Array.isArray(data?.bars) ? data.bars : []) {
        const values = [b?.o, b?.h, b?.l, b?.c].map(Number);
        if (typeof b?.t !== 'string' || !values.every((v) => Number.isFinite(v) && v > 0)) continue;
        const [open, high, low, close] = values as [number, number, number, number];
        out.set(sessionDate(b.t), { date: sessionDate(b.t), open, high: Math.max(high, open, close), low: Math.min(low, open, close), close, volume: Math.max(0, Number(b.v) || 0) });
      }
    });
    return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  /** Splits entre `start` y `end` (BKT-15-B, D9.2): con alguno no se simula. */
  private async assertNoSplits(symbol: string, start: string, end: string, creds: Credentials): Promise<void> {
    const found: { type: string; exDate: string; oldRate: unknown; newRate: unknown }[] = [];
    const url = `${DATA_HOST}/v1/corporate-actions?symbols=${encodeURIComponent(symbol)}&types=forward_split,reverse_split&start=${start}&end=${end}&limit=1000`;
    await this.paged(url, creds, (data) => {
      for (const [key, type] of [['forward_splits', 'forward_split'], ['reverse_splits', 'reverse_split']] as const) {
        for (const s of Array.isArray(data?.corporate_actions?.[key]) ? data.corporate_actions[key] : []) {
          const exDate = typeof s?.ex_date === 'string' ? s.ex_date : typeof s?.process_date === 'string' ? s.process_date : null;
          if (exDate && exDate >= start && exDate <= end) found.push({ type, exDate, oldRate: s.old_rate, newRate: s.new_rate });
        }
      }
    });
    if (found.length > 0) {
      found.sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
      throw new BacktestUnavailable('CORPORATE_ACTION_IN_WINDOW', `El símbolo tuvo un split el ${found[0]!.exDate}; no se simula sobre precios discontinuos.`, { splits: found });
    }
  }

  /** Contratos activos e inactivos (D9.4). Solo se conservan campos que no describen el presente (BKT-02-B). */
  private async listContracts(
    symbol: string,
    optionType: OptionType,
    range: { expiration?: string; expirationGte?: string; expirationLte?: string; strikeGte?: number; strikeLte?: number },
    creds: Credentials,
  ): Promise<OptionContractInfo[]> {
    const out = new Map<string, OptionContractInfo>();
    for (const status of ['active', 'inactive']) {
      const params = new URLSearchParams({ underlying_symbols: symbol, type: optionType === 'CALL' ? 'call' : 'put', status, limit: '10000' });
      if (range.expiration) params.set('expiration_date', range.expiration);
      if (range.expirationGte) params.set('expiration_date_gte', range.expirationGte);
      if (range.expirationLte) params.set('expiration_date_lte', range.expirationLte);
      if (range.strikeGte !== undefined) params.set('strike_price_gte', String(range.strikeGte));
      if (range.strikeLte !== undefined) params.set('strike_price_lte', String(range.strikeLte));
      await this.paged(`${TRADING_HOST}/v2/options/contracts?${params.toString()}`, creds, (data) => {
        for (const k of Array.isArray(data?.option_contracts) ? data.option_contracts : []) {
          const strike = Number(k?.strike_price);
          const type = k?.type === 'call' ? 'CALL' : k?.type === 'put' ? 'PUT' : null;
          if (typeof k?.symbol !== 'string' || type !== optionType || !(strike > 0) || typeof k?.expiration_date !== 'string') continue;
          out.set(k.symbol, { contractSymbol: k.symbol, optionType: type, strike, expiration: k.expiration_date });
        }
      }, 'LIMIT_EXCEEDED');
    }
    return [...out.values()];
  }

  /** Velas diarias de contratos, en lotes de 100 símbolos. */
  private async optionBars(symbols: readonly string[], start: string, end: string, creds: Credentials): Promise<Record<string, OptionBar[]>> {
    const out: Record<string, OptionBar[]> = {};
    if (start > end) return out;
    for (let i = 0; i < symbols.length; i += 100) {
      const batch = symbols.slice(i, i + 100);
      const url = `${DATA_HOST}/v1beta1/options/bars?symbols=${encodeURIComponent(batch.join(','))}&timeframe=1Day&start=${start}&end=${end}&limit=10000&sort=asc`;
      await this.paged(url, creds, (data) => {
        for (const [symbol, list] of Object.entries<any>(data?.bars ?? {})) {
          for (const b of Array.isArray(list) ? list : []) {
            const close = Number(b?.c);
            if (typeof b?.t === 'string' && Number.isFinite(close) && close >= 0) (out[symbol] ??= []).push({ date: sessionDate(b.t), close });
          }
        }
      });
    }
    return out;
  }

  /** Vista de entrada de `/contracts` y `/run`: tipo, hasta 120 días, OTM y banda del cierre de la entrada (BKT-05, D9.4). */
  private async entryView(symbol: string, optionType: OptionType, entry: UnderlyingBar, band: number, creds: { chain: Credentials; bars: Credentials }) {
    const close = entry.close;
    const range = optionType === 'PUT'
      ? { strikeGte: Number((close * (1 - band)).toFixed(2)), strikeLte: close }
      : { strikeGte: close, strikeLte: Number((close * (1 + band)).toFixed(2)) };
    const contracts = await this.listContracts(symbol, optionType, { expirationGte: addDays(entry.date, 1), expirationLte: addDays(entry.date, ENTRY_HORIZON_DAYS), ...range }, creds.chain);
    if (contracts.length > MAX_ENTRY_CONTRACTS) throw new BacktestUnavailable('LIMIT_EXCEEDED', 'La vista de entrada supera el máximo de contratos.', { contracts: contracts.length, max: MAX_ENTRY_CONTRACTS });
    const bars = await this.optionBars(contracts.map((c) => c.contractSymbol), addDays(entry.date, -EXISTENCE_LOOKBACK_DAYS), entry.date, creds.bars);
    return { contracts, bars };
  }

  /**
   * Superconjunto del modo automático (D15): vencimientos mensuales del tipo de la estrategia en `[start + DTE mínimo, end]`;
   * por vencimiento, strikes OTM en la unión de bandas de los `D` en que ese vencimiento cae en la banda de DTE.
   * El motor vuelve a filtrar con la banda del propio `D`.
   */
  private async automaticUniverse(
    request: ReturnType<typeof BacktestAutoRequestSchema.parse>,
    optionType: OptionType,
    underlying: readonly UnderlyingBar[],
    creds: { chain: Credentials; bars: Credentials },
  ) {
    // Rango de strikes de la unión de bandas de la ventana: acota el listado sin perder candidatos (el motor vuelve a filtrar por día).
    const windowCloses = underlying.filter((b) => b.date >= request.start && b.date <= request.end).map((b) => b.close);
    if (windowCloses.length === 0) return { contracts: [], bars: {} };
    const low = Math.min(...windowCloses);
    const high = Math.max(...windowCloses);
    const strikeRange = optionType === 'PUT'
      ? { strikeGte: Math.floor(low * (1 - request.strikeBand) * 100) / 100, strikeLte: Math.ceil(high * 100) / 100 }
      : { strikeGte: Math.floor(low * 100) / 100, strikeLte: Math.ceil(high * (1 + request.strikeBand) * 100) / 100 };
    const listed = await this.listContracts(request.symbol, optionType, { expirationGte: addDays(request.start, request.dteMin), expirationLte: request.end, ...strikeRange }, creds.chain);
    const byExpiration = new Map<string, OptionContractInfo[]>();
    for (const c of listed) if (isMonthlyExpiration(c.expiration)) byExpiration.set(c.expiration, [...(byExpiration.get(c.expiration) ?? []), c]);
    const contracts: OptionContractInfo[] = [];
    const ranges: { symbols: string[]; from: string; to: string }[] = [];
    for (const [expiration, list] of byExpiration) {
      const from = maxDate(request.start, addDays(expiration, -request.dteMax));
      const to = minDate(request.end, addDays(expiration, -request.dteMin));
      const closes = underlying.filter((b) => b.date >= from && b.date <= to).map((b) => b.close);
      if (closes.length === 0) continue;
      const keep = list.filter((c) => closes.some((close) =>
        (optionType === 'PUT' ? c.strike < close : c.strike > close) && Math.abs(c.strike / close - 1) <= request.strikeBand + 1e-12));
      if (keep.length === 0) continue;
      contracts.push(...keep);
      ranges.push({ symbols: keep.map((c) => c.contractSymbol), from: addDays(from, -EXISTENCE_LOOKBACK_DAYS), to: minDate(minDate(expiration, request.end), this.lastClosed()) });
    }
    if (contracts.length > request.maxContractsPerRun) {
      throw new BacktestUnavailable('LIMIT_EXCEEDED', 'El universo de contratos supera el máximo por ejecución.', { contracts: contracts.length, max: request.maxContractsPerRun });
    }
    const bars: Record<string, OptionBar[]> = {};
    for (const r of ranges) Object.assign(bars, await this.optionBars(r.symbols, r.from, r.to, creds.bars));
    return { contracts, bars };
  }

  private dataset(symbol: string, underlying: UnderlyingBar[], contracts: OptionContractInfo[], optionBars: Record<string, OptionBar[]>): HistoricalDataset {
    return { symbol, underlying, contracts, optionBars, candlesSource: 'ALPACA', provider: SUPPORTED_PROVIDER, stockFeed: this.stockFeed };
  }

  // ---------------------------------------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------------------------------------

  /**
   * BKT-29: la cobertura del subyacente (calentamiento, huecos, llegada al final) es la primera causa de datos;
   * se comprueba antes que splits, límite de contratos e historia de opciones.
   */
  private assertCoverage(input: CoverageInput): void {
    const issue = checkUnderlyingCoverage(input);
    if (issue) throw new BacktestUnavailable(issue.reasonCode, issue.message, issue.details);
  }

  private lastClosed(): string {
    return lastClosedSessionDate(this.now());
  }

  /** BKT-01-C y BKT-19-B: el periodo debe haber concluido (reloj inyectable). */
  private assertConcluded(date: string, path: string): void {
    const last = this.lastClosed();
    if (date > last) throw new BacktestValidationError([{ path, message: `El periodo debe haber concluido: ${date} es posterior a la última sesión cerrada (${last}).` }]);
  }

  private async guard<T>(work: (provider: { value: string | null }) => Promise<T>): Promise<T | { status: 'UNAVAILABLE'; reasonCode: BacktestReasonCode; message: string; details: Record<string, unknown>; provider: string | null }> {
    const provider = { value: null as string | null };
    try {
      return await work(provider);
    } catch (error) {
      if (error instanceof BacktestUnavailable) return { status: 'UNAVAILABLE', reasonCode: error.reasonCode, message: error.message, details: error.details, provider: provider.value };
      throw error;
    }
  }
}
