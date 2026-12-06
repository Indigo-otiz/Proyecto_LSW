import {
  ACADEMIC_POLICY_C05,
  fundamentalCore,
  observeCspSupport, observeFundamentalEligibility, observeCcTrendFromHistory,
  indicadoresPlugin,
  institucionalCore,
  monteCarloPlugin,
  noticiasPlugin,
  strategyPropiaCore,
  technicalCore,
  synthesizeDeterministicIaFallback,
  type CorePlugin,
} from '@sixseven/quant-core/cores';
import { CandleSchema, CoreResultDTOSchema, UtcInstantSchema, type AnalyticalCoreId, type Candle, type CoreEvaluationContext, type CoreEvidence, type CoreId, type CoreResultDTO, type CoreSignal, type CoreStrategy, type IaCoreEvaluationRequest } from '@sixseven/contracts';
import { CORE_IDS, USER_MODIFIED_METRIC } from './confluenceTypes';
import { CONFIGURABLE_CORES, DEFAULT_CORE_THRESHOLDS, changedThresholds, derivedPolicy, editableValues, type ConfigurableCoreId, type CoreThresholdConfig, type ThresholdChange } from './coreThresholds';

// ---------------------------------------------------------------------------------------------
// Datos de mercado que el proveedor transforma en contextos de core. Nada se inventa aquí:
// lo que falta se reporta como UNAVAILABLE por el propio core (o por el proveedor, con motivo).
// ---------------------------------------------------------------------------------------------

export type CandleTimeframe = '1Day' | '1Hour';

export interface CandleSeries {
  bars: readonly (Candle & { closedAt?: string })[];
  /** Inference applies only to the declared US equity/Alpaca profile. */
  closeProfile?: 'US_EQUITY_ALPACA' | 'UNSUPPORTED';
  timeframe: CandleTimeframe;
  /** `FALLBACK` indica datos no reales: los cores que dependen de velas pasan a UNAVAILABLE. Ausente = el backend no informó la fuente. */
  source?: 'ALPACA' | 'CACHE' | 'FALLBACK';
  /** Corte de la serie informado por el backend; ausente = no informado (no se sustituye por la fecha local de carga). */
  asOf?: string;
}

export interface SpotSnapshot {
  priceBasis?: 'LAST_TRADE' | 'QUOTE_MID' | 'DAILY_CLOSE';
  feed?: string;
  tradeObservedAt?: string | null;
  quoteObservedAt?: string | null;
  capturedAt?: string;
  price: number;
  source: string;
  observedAt: string;
}

export interface OptionContractSnapshot {
  symbol: string;
  optionType: 'CALL' | 'PUT';
  strike: number;
  /** YYYY-MM-DD */
  expirationDate: string;
  bid: number;
  ask: number;
  mid: number;
  /** Fracción anual (0.25 = 25 %). */
  iv: number;
  /** Delta de la posición larga (put negativo). */
  delta: number;
  source: string;
  observedAt: string | null;
}

/** Datos de cuenta suministrados por el usuario o por un broker conectado (nunca asumidos). */
export interface AccountSnapshot {
  /** Legacy inputs also require explicit symbol binding before adaptation. */
  symbol?: string;
  availableShares: number;
  averageCostPerShare: number;
  availableCash: number;
  willingToOwn: boolean;
  origin: 'EDUCATIONAL_SIMULATION' | 'CONNECTED_ACCOUNT';
  observedAt: string;
}


/** Each required component carries its original source/date; null means unknown. */
export interface AccountField<T> { value: T | null; source: string; observedAt: string }
export interface AccountEvidence {
  snapshotId: string;
  accountId: string;
  symbol: string;
  currency: 'USD';
  origin: 'EDUCATIONAL_SIMULATION' | 'CONNECTED_ACCOUNT';
  educationalAccepted?: boolean;
  cashBasis?: 'BROKER' | 'PLATFORM_LEDGER' | 'USER_INPUT' | 'DEFAULT';
  availableShares?: AccountField<number> | null;
  averageCostPerShare?: AccountField<number> | null;
  availableCash?: AccountField<number> | null;
  willingToOwn?: AccountField<boolean> | null;
  /**
   * [EPC-UI-01] Causa comprensible por la que los campos del broker no tienen valor (lectura fallida, broker sin lector o
   * limitaciones declaradas). No afecta a la declaración del usuario y nunca contiene tokens ni credenciales.
   */
  unavailableReason?: string;
}
export interface FeedDiagnostic {
  status: string; reasonCode?: string; message?: string; source?: string; observedAt?: string;
}
export interface StrategyObservations {
  // [D1-05] La tendencia CC ya no se declara: se deriva del historial diario verificado (observeCcTrendFromHistory).
  /** Reproducible C05 context fragment, never an eligibility boolean. */
  fundamentalEligibility?: Record<string, unknown>;
}

/**
 * Supuestos explícitos del modelo. Son parámetros EDUCATIVOS editables, no políticas financieras
 * aprobadas (los cores no admiten valores predeterminados: la UI los declara y los muestra).
 */
export interface ModelAssumptions {
  /** Tasa anual aritmética de GBM para Monte Carlo; es un supuesto, no una predicción. */
  annualDrift: number;
  minPoP: number;
  seed: number;
  maxQuoteAgeSeconds: number;
  maxHistoryAgeSeconds: number;
  maxObservationAgeSeconds: number;
  contractQuantity: number;
  totalFees: number;
}

export const DEFAULT_ASSUMPTIONS: Readonly<ModelAssumptions> = Object.freeze({
  annualDrift: 0,
  minPoP: 0.7,
  seed: 20261110,
  maxQuoteAgeSeconds: 4 * 86_400,
  maxHistoryAgeSeconds: 5 * 86_400,
  maxObservationAgeSeconds: 4 * 86_400,
  contractQuantity: 1,
  totalFees: 0,
});

export const UI_POLICY_REF = 'C08-UI-EDUCATIONAL-ASSUMPTIONS (no es una política financiera aprobada)';

export interface CoreEvaluationRequest {
  symbol: string;
  strategy: CoreStrategy;
  /** Corte temporal ISO-8601 con offset. El proveedor nunca consulta el reloj. */
  asOf: string;
  evaluatedAt: string;
  candles?: CandleSeries | null;
  spot?: SpotSnapshot | null;
  option?: OptionContractSnapshot | null;
  account?: AccountSnapshot | null;
  accountEvidence?: AccountEvidence | null;
  strategyObservations?: StrategyObservations;
  feedDiagnostics?: Partial<Record<CoreId, FeedDiagnostic>>;
  assumptions?: Partial<ModelAssumptions>;
  /** Fragmentos de contexto aportados por un proveedor de datos real (p. ej. fundamentales) por core. */
  supplementary?: Partial<Record<CoreId, Record<string, unknown>>>;
  /** Restringe la evaluación a estos cores (el escaneo escalonado omite Monte Carlo en la etapa 1). */
  only?: readonly CoreId[];
  /** Ponderaciones de cores analíticos activadas por el usuario. */
  coreWeights?: Partial<Record<AnalyticalCoreId, number>>;
  /** Cores analíticos activos explícitos para síntesis de IA. */
  activeCoreIds?: readonly AnalyticalCoreId[];
  /** Resultados analíticos pre-evaluados para síntesis de IA sin re-evaluación. */
  coreResults?: readonly CoreResultDTO[];
  /** Umbrales editados por el usuario ([UMB-ED-06]); sin configuración se conserva el comportamiento vigente. */
  coreConfig?: CoreThresholdConfig;
}

/** Interfaz que desacopla la UI de la ubicación física de los evaluadores (Decisión 1 del diseño). */
export interface ICoreEvaluationProvider {
  readonly id: string;
  evaluate(request: CoreEvaluationRequest): Promise<CoreResultDTO[]>;
}

const NOTICIAS_UNAVAILABLE_LIMITATION =
  'options_api no expone noticias ni calendario de earnings; no se inventan artículos ni fechas.';

type Envelope<T> =
  | { availability: 'AVAILABLE'; value: T; reason: null }
  | { availability: 'UNAVAILABLE'; value: null; reason: { code: 'NOT_PROVIDED' | 'INVALID_DATA' | 'DEPENDENCY_UNAVAILABLE' | 'STALE_DATA'; message: string } };

function avail<T>(value: T): Envelope<T> {
  return { availability: 'AVAILABLE', value, reason: null };
}
function missing(code: 'NOT_PROVIDED' | 'INVALID_DATA' | 'DEPENDENCY_UNAVAILABLE' | 'STALE_DATA', message: string): Envelope<never> {
  return { availability: 'UNAVAILABLE', value: null, reason: { code, message } };
}

const HOUR_MS = 3_600_000;

/** Validate the whole series before excluding future/incomplete bars. */
export function toClosedBars(series: CandleSeries, asOf: string): { candle: Candle; closedAt: string; closeBasis: 'PROVIDER_EXPLICIT' | 'INFERRED_FROM_TIMEFRAME' }[] {
  const cutoff = Date.parse(UtcInstantSchema.parse(asOf));
  const span = series.timeframe === '1Day' ? 24 * HOUR_MS : HOUR_MS;
  if (!['1Day', '1Hour'].includes(series.timeframe) || series.bars.length > 1000) throw new Error('Unsupported candle profile');
  let previousOpen = -Infinity, previousClose = -Infinity;
  return series.bars.map(raw => {
    const { closedAt: explicit, ...value } = raw;
    const candle = CandleSchema.parse(value);
    const open = Date.parse(candle.timestamp);
    if (candle.time !== Math.floor(open / 1000) || candle.low > Math.min(candle.open, candle.close)
      || candle.high < Math.max(candle.open, candle.close) || candle.low > candle.high)
      throw new Error('Invalid candle OHLC/timestamp');
    if (explicit === undefined && (series.closeProfile === 'UNSUPPORTED'
      // The Alpaca adapter returns its unchanged bars as CACHE on a cache hit.
      || (!(series.source !== undefined && ['ALPACA', 'CACHE'].includes(series.source)) && series.closeProfile !== 'US_EQUITY_ALPACA')))
      throw new Error('Inference requires US_EQUITY_ALPACA profile');
    const closedAt = explicit === undefined ? new Date(open + span).toISOString() : UtcInstantSchema.parse(explicit);
    const close = Date.parse(closedAt);
    if (open <= previousOpen || close <= previousClose || previousClose > open || close < open)
      throw new Error('Unordered or overlapping candle intervals');
    previousOpen = open; previousClose = close;
    return { candle, closedAt, closeBasis: explicit === undefined ? 'INFERRED_FROM_TIMEFRAME' as const : 'PROVIDER_EXPLICIT' as const };
  }).filter(bar => Date.parse(bar.closedAt) <= cutoff);
}

function evidence(metric: string, snapshot: unknown): CoreEvidence {
  return { metric, observedValue: JSON.stringify(snapshot) ?? 'null', thresholdValue: 'explicit source/date/asOf', interpretation: 'Original inputs; auxiliary observations do not vote' };
}
function dateIssue(date: unknown, asOf: string, maxAge: number): Envelope<never> | undefined {
  if (!UtcInstantSchema.safeParse(date).success || !Number.isFinite(maxAge) || maxAge < 0)
    return missing('INVALID_DATA', 'Fecha o política temporal inválida.');
  const age = (Date.parse(asOf) - Date.parse(date as string)) / 1000;
  if (!Number.isFinite(age) || age < 0) return missing('INVALID_DATA', 'Observación posterior a asOf.');
  if (age > maxAge) return missing('STALE_DATA', 'Observación más antigua que la política del consumidor.');
}
function spotIssue(spot: SpotSnapshot | null | undefined, asOf: string, age: number): Envelope<never> | undefined {
  if (!spot) return missing('NOT_PROVIDED', 'Sin cotización spot.');
  const dated = dateIssue(spot.observedAt, asOf, age);
  if (dated) return dated;
  if (!Number.isFinite(spot.price) || spot.price <= 0 || !spot.source.trim()) return missing('INVALID_DATA', 'Spot inválido.');
  if (spot.capturedAt !== undefined && (!UtcInstantSchema.safeParse(spot.capturedAt).success
    || Date.parse(spot.observedAt) > Date.parse(spot.capturedAt) || Date.parse(spot.capturedAt) > Date.parse(asOf)))
    return missing('INVALID_DATA', 'Procedencia spot incoherente: observedAt/capturedAt/asOf.');
}
function feedIssue(request: CoreEvaluationRequest, coreId: CoreId): string | undefined {
  const feed = request.feedDiagnostics?.[coreId];
  if (!feed) return;
  if (feed.status !== 'OK') return [feed.status, feed.reasonCode ?? 'NOT_PROVIDED', feed.message ?? 'Sin detalle recibido'].join(': ');
  if (!UtcInstantSchema.safeParse(feed.observedAt).success || Date.parse(feed.observedAt!) > Date.parse(request.asOf))
    return 'INVALID_DATA: captura del feed posterior al corte o fecha inválida; no se adelanta asOf.';
}

export function unavailableDto(
  request: Pick<CoreEvaluationRequest, 'symbol' | 'strategy' | 'asOf' | 'evaluatedAt'>,
  coreId: CoreId,
  explanation: string,
  limitation: string,
  version = 'ui-1.0.0',
): CoreResultDTO {
  return {
    coreId,
    version,
    symbol: request.symbol.toUpperCase(),
    strategy: request.strategy,
    timeframe: '1Day',
    evaluatedAt: request.evaluatedAt,
    asOf: request.asOf,
    source: 'SIXSEVEN_UI_ADAPTER',
    freshnessSeconds: 0,
    status: 'UNAVAILABLE',
    signal: 'NONE',
    score: 0,
    confidence: 0,
    explanation,
    limitations: [limitation],
    evidence: [],
  };
}

function withPolicy(input: unknown, policy: object): unknown {
  return input && typeof input === 'object' && !('policy' in input) ? { ...(input as Record<string, unknown>), policy: { ...policy } } : input;
}

export function buildDeterministicIaCoreFallbackLocal(req: IaCoreEvaluationRequest): CoreResultDTO {
  return synthesizeDeterministicIaFallback({
    symbol: req.symbol,
    strategy: req.strategy,
    timeframe: req.timeframe ?? '1Day',
    asOf: req.asOf,
    evaluatedAt: req.evaluatedAt,
    activeCoreIds: req.activeCoreIds,
    coreWeights: req.coreWeights,
    coreResults: req.coreResults ?? [],
    sourcePrefix: 'LOCAL_DETERMINISTIC_SYNTHESIS',
  });
}

export const iaCorePlugin: CorePlugin = Object.freeze({
  id: 'IA',
  name: 'Inteligencia Artificial (Gemini)',
  version: '1.0.0',
  defaultWeight: 1.0,
  evaluate(context: CoreEvaluationContext): CoreResultDTO {
    const evaluatedAt = (context as Record<string, any>).evaluatedAt ?? context.asOf ?? '2026-11-24T12:00:00.000Z';
    const asOf = context.asOf ?? evaluatedAt;
    const req: IaCoreEvaluationRequest = {
      symbol: context.symbol.toUpperCase(),
      strategy: context.strategy,
      timeframe: context.timeframe ?? '1Day',
      asOf,
      evaluatedAt,
      activeCoreIds: (context as any).activeCoreIds ?? [],
      coreWeights: (context as any).coreWeights ?? {},
      coreResults: (context as any).coreResults ?? [],
    };
    return buildDeterministicIaCoreFallbackLocal(req);
  },
});

/** La política derivada del usuario sustituye cualquier política del suministro ([UMB-ED-06]). */
function withUserPolicy(input: unknown, policy: object): unknown {
  return input && typeof input === 'object' ? { ...(input as Record<string, unknown>), policy: { ...policy } } : input;
}

export { USER_MODIFIED_METRIC };
const USER_MODIFIED_LIMITATION = 'Umbrales modificados por el usuario: el resultado no corresponde a la política predeterminada del proyecto ni a una política aprobada.';

/** Evidencia de política modificada por el usuario ([UMB-ED-08]); umbral sin comparador, sin marca ✓/✗. */
function userModifiedEvidence(changes: readonly ThresholdChange[]): CoreEvidence {
  return {
    metric: USER_MODIFIED_METRIC,
    observedValue: changes.map((c) => `${c.key}: ${c.used} (predeterminado ${c.defaultValue})`).join('; '),
    thresholdValue: 'Predeterminado del proyecto',
    interpretation: 'Umbrales editados por el usuario antes del análisis; no es la política aprobada del proyecto.',
  };
}

function markUserModified(dto: CoreResultDTO, changes: readonly ThresholdChange[]): CoreResultDTO {
  if (changes.length === 0) return dto;
  return CoreResultDTOSchema.parse({ ...dto, limitations: [...dto.limitations, USER_MODIFIED_LIMITATION],
    evidence: [...dto.evidence, userModifiedEvidence(changes)] });
}

export const DEFAULT_PLUGINS: Readonly<Record<CoreId, CorePlugin>> = Object.freeze({
  ESTRATEGIA_PROPIA: strategyPropiaCore,
  TECNICO: technicalCore,
  INDICADORES: indicadoresPlugin,
  FUNDAMENTAL: fundamentalCore,
  INSTITUCIONAL: institucionalCore,
  NOTICIAS: noticiasPlugin,
  MONTE_CARLO: monteCarloPlugin,
  IA: iaCorePlugin,
});

export class LocalCoreEvaluationProvider implements ICoreEvaluationProvider {
  readonly id = 'LOCAL_ISOMORPHIC_QUANT_CORE';

  constructor(
    private readonly plugins: Readonly<Record<CoreId, CorePlugin>> = DEFAULT_PLUGINS,
    private readonly remoteIaEvaluator?: (req: IaCoreEvaluationRequest) => Promise<CoreResultDTO>
  ) {}

  async evaluate(request: CoreEvaluationRequest): Promise<CoreResultDTO[]> {
    const wanted = request.only ?? CORE_IDS;
    if (wanted.length === 0) return [];
    const mcConfig = editableValues('MONTE_CARLO', request.coreConfig);
    const a: ModelAssumptions = { ...DEFAULT_ASSUMPTIONS, ...request.assumptions,
      ...(mcConfig.minPoP !== undefined ? { minPoP: mcConfig.minPoP } : {}),
      ...(mcConfig.annualDrift !== undefined ? { annualDrift: mcConfig.annualDrift } : {}) };
    const changes = Object.fromEntries(CONFIGURABLE_CORES.map((id) => [id, changedThresholds(id, request.coreConfig)])) as Record<ConfigurableCoreId, ThresholdChange[]>;
    let strategyUsedFundamental = false;
    const technicalEdited = changes.TECNICO.length > 0;
    const identity = { symbol: request.symbol.toUpperCase(), strategy: request.strategy,
      timeframe: request.candles?.timeframe ?? '1Day', asOf: request.asOf, evaluatedAt: request.evaluatedAt };
    const traces: CoreEvidence[] = [evidence('D1.SOURCE_DATES', { spot: request.spot, option: request.option, feeds: request.feedDiagnostics })];
    const contexts = new Map<string, Record<string, unknown>>();
    let closedBarsTraced = false;
    // `defaultTechnical`: política técnica del proyecto, sin los umbrales que el usuario editó en «Soportes y resistencias».
    const contextFor = (coreId: CoreId, defaultTechnical = false) => {
      const key = defaultTechnical ? `${coreId}:DEFAULT_POLICY` : coreId;
      const cached = contexts.get(key); if (cached) return cached;
      let base: Record<string, unknown> = {};
      if (coreId === 'TECNICO') base = this.technicalContext(request, a, !defaultTechnical);
      if (coreId === 'TECNICO' && !closedBarsTraced) { closedBarsTraced = true; traces.push(evidence('D1.CLOSED_BARS', base.closeProvenance)); }
      if (coreId === 'INDICADORES') base = this.indicatorsContext(request, a);
      if (coreId === 'MONTE_CARLO') base = this.monteCarloContext(request, a);
      const extra = coreId === 'FUNDAMENTAL' && request.strategyObservations?.fundamentalEligibility
        ? request.strategyObservations.fundamentalEligibility : request.supplementary?.[coreId];
      if (coreId === 'FUNDAMENTAL' && request.strategyObservations?.fundamentalEligibility && request.supplementary?.FUNDAMENTAL
        && JSON.stringify(request.strategyObservations.fundamentalEligibility) !== JSON.stringify(request.supplementary.FUNDAMENTAL))
        throw new Error('Conflicting fundamental observation providers');
      for (const key of Object.keys(identity) as (keyof typeof identity)[])
        if (extra && key in extra && extra[key] !== identity[key]) throw new Error('Supplementary identity/cutoff conflict: ' + key);
      if (coreId === 'ESTRATEGIA_PROPIA' && extra?.strategyInput) throw new Error('Strategy input cannot bypass domain observations');
      const context: Record<string, unknown> = { ...base, ...extra, ...identity };
      // [UMB-ED-06]: los parámetros de INDICADORES solo proceden de la configuración del usuario; un suministro no puede
      // fijarlos ni pisarlos, de modo que la marca [UMB-ED-08] siempre describe los valores usados.
      if (coreId === 'INDICADORES') {
        delete context.parameters;
        if (context.bars && changes.INDICADORES.length > 0) context.parameters = editableValues('INDICADORES', request.coreConfig);
      }
      if (coreId === 'NOTICIAS') {
        const news = editableValues('NOTICIAS', request.coreConfig);
        if (news.lookbackHours !== undefined) {
          const fetched = typeof context.lookbackHours === 'number' ? context.lookbackHours : news.lookbackHours;
          context.lookbackHours = Math.min(news.lookbackHours, fetched);
        }
        if (news.freshnessLimitHours !== undefined) context.freshnessLimitSeconds = news.freshnessLimitHours * 3600;
      }
      if (coreId === 'FUNDAMENTAL') context.fundamentalInput = changes.FUNDAMENTAL.length > 0
        ? withUserPolicy(context.fundamentalInput, derivedPolicy('FUNDAMENTAL', request.coreConfig))
        : withPolicy(context.fundamentalInput, ACADEMIC_POLICY_C05.fundamental);
      if (coreId === 'INSTITUCIONAL') context.institutionalInput = changes.INSTITUCIONAL.length > 0
        ? withUserPolicy(context.institutionalInput, derivedPolicy('INSTITUCIONAL', request.coreConfig))
        : withPolicy(context.institutionalInput, ACADEMIC_POLICY_C05.institucional);
      contexts.set(key, context); return context;
    };
    const byCore = new Map<CoreId, CoreResultDTO>();
    // [UMB-ED-08]: la marca se aplica al guardar cada resultado, en todas sus rutas, para que cualquier consumidor
    // posterior dentro de esta evaluación (p. ej. una síntesis sobre los resultados ya calculados) la vea.
    const store = (coreId: CoreId, dto: CoreResultDTO) => {
      const own = (CONFIGURABLE_CORES as readonly CoreId[]).includes(coreId) ? changes[coreId as ConfigurableCoreId] : [];
      const viaFundamental = coreId === 'ESTRATEGIA_PROPIA' && strategyUsedFundamental ? changes.FUNDAMENTAL : [];
      byCore.set(coreId, markUserModified(dto, [...own, ...viaFundamental]));
    };
    let support: ReturnType<typeof observeCspSupport> | undefined;
    let fundamental: Awaited<ReturnType<typeof observeFundamentalEligibility>> | undefined;
    let trend: ReturnType<typeof observeCcTrendFromHistory> | undefined;
      if (wanted.includes('ESTRATEGIA_PROPIA')) {
        if (request.strategy === 'CASH_SECURED_PUT') {
          try { support = observeCspSupport(contextFor('TECNICO', technicalEdited) as CoreEvaluationContext, a.maxObservationAgeSeconds); }
          catch (error) { support = { analysis: null, observation: missing('INVALID_DATA', String(error)), trace: [evidence('D1.INVALID_TECHNICAL', request.candles)] }; }
          traces.push(...support.trace);
          const issue = feedIssue(request, 'FUNDAMENTAL');
          if (issue) fundamental = { result: null, observation: missing('DEPENDENCY_UNAVAILABLE', issue), trace: [] };
          else {
            strategyUsedFundamental = true;
            try { fundamental = await observeFundamentalEligibility(contextFor('FUNDAMENTAL') as CoreEvaluationContext, a.maxObservationAgeSeconds); }
            catch (error) { fundamental = { result: null, observation: missing('INVALID_DATA', String(error)), trace: [evidence('D1.INVALID_FUNDAMENTAL', request.supplementary?.FUNDAMENTAL)] }; }
          }
          traces.push(...fundamental.trace);
          traces.push(evidence('D1.FUNDAMENTAL_OBSERVATION', fundamental.observation));
        } else {
          // [D1-05] Tendencia objetiva de ESTRATEGIA_PROPIA con las velas diarias verificadas; nunca el veredicto de TECNICO.
          try { trend = observeCcTrendFromHistory(contextFor('TECNICO', technicalEdited) as CoreEvaluationContext, a.maxObservationAgeSeconds); }
          catch (error) { trend = { observation: missing('INVALID_DATA', String(error)), trace: [evidence('D1.INVALID_TECHNICAL', request.candles)] }; }
          traces.push(...trend.trace);
        }
      }
      for (const coreId of CORE_IDS) {
        if (!wanted.includes(coreId)) continue;
        try {
        let result: CoreResultDTO;
        const issue = feedIssue(request, coreId);
        if (issue) result = unavailableDto(request, coreId, issue, 'Se conserva el motivo recibido y las fechas; no hay recaptura ni voto auxiliar.');
        else if (coreId === 'TECNICO' && !technicalEdited && this.plugins.TECNICO === technicalCore && support?.analysis) result = support.analysis.result;
        else if (coreId === 'FUNDAMENTAL' && this.plugins.FUNDAMENTAL === fundamentalCore && fundamental?.result) result = fundamental.result;
        else if (coreId === 'IA') {
          result = await this.evaluateIaSynthesis(request, wanted, byCore);
        }
        else {
          const context = coreId === 'ESTRATEGIA_PROPIA'
            ? { ...contextFor(coreId), ...this.strategyContext(request, a, support?.observation ?? trend?.observation, fundamental?.observation) }
            : contextFor(coreId);
          if (coreId === 'NOTICIAS' && request.option?.expirationDate && !context.expirationDate) {
            context.expirationDate = request.option.expirationDate;
          }
          if (coreId === 'NOTICIAS' && !request.supplementary?.NOTICIAS)
            result = unavailableDto(request, coreId, 'Sin proveedor de noticias ni earnings: el core no se evalúa.', NOTICIAS_UNAVAILABLE_LIMITATION);
          else if (coreId === 'NOTICIAS' && !context.expirationDate)
            result = unavailableDto(request, coreId, 'EXPIRATION_NOT_SPECIFIED: Sin fecha de vencimiento contractual; no se puede certificar el riesgo de earnings ni emitir voto para la opción.', NOTICIAS_UNAVAILABLE_LIMITATION);
          else if (coreId === 'INDICADORES' && !context.bars)
            result = unavailableDto(request, coreId, 'Sin velas reales disponibles para calcular indicadores.', 'Requiere velas OHLCV cerradas.');
          else result = await this.plugins[coreId].evaluate(context as CoreEvaluationContext);
        }
        store(coreId, CoreResultDTOSchema.parse({ ...result, evidence: [...result.evidence, ...traces,
          ...(coreId === 'ESTRATEGIA_PROPIA' ? [evidence('D1.ACCOUNT', request.accountEvidence ?? request.account)] : [])] }));
        } catch (error) {
          // An invalid core input must not invalidate unrelated selected cores.
          store(coreId, { ...unavailableDto(request, coreId,
        'INVALID_DATA: ' + (error instanceof Error ? `${error.name}: ${error.message}` : String(error)), 'Entrada de integración rechazada; datos originales conservados.'), evidence: traces });
        }
    }
    return CORE_IDS.flatMap(coreId => byCore.has(coreId) ? [byCore.get(coreId)!] : []);
  }

  private async evaluateIaSynthesis(
    request: CoreEvaluationRequest,
    wanted: readonly CoreId[],
    byCore: Map<CoreId, CoreResultDTO>
  ): Promise<CoreResultDTO> {
    const analyticalResults = request.coreResults
      ? request.coreResults.filter((r) => r.coreId !== 'IA')
      : Array.from(byCore.values()).filter((r) => r.coreId !== 'IA');

    const activeCoreIds: AnalyticalCoreId[] = Array.from(
      request.activeCoreIds
        ?? (wanted.filter((id) => id !== 'IA').length > 0
            ? wanted.filter((id): id is AnalyticalCoreId => id !== 'IA')
            : analyticalResults.map((r) => r.coreId as AnalyticalCoreId))
    );

    if (activeCoreIds.length === 0) {
      return unavailableDto(
        request,
        'IA',
        'El Core de Inteligencia Artificial requiere al menos un core analítico activo para sintetizar.',
        'Activa al menos un core analítico para habilitar la síntesis.'
      );
    }

    const evaluable = analyticalResults.filter((r) => r.status !== 'UNAVAILABLE' && r.confidence > 0);
    if (evaluable.length === 0) {
      return unavailableDto(
        request,
        'IA',
        'Todos los cores analíticos activos están sin datos disponibles (UNAVAILABLE o confianza 0); no es posible realizar la síntesis.',
        'Se requieren datos evaluables en al menos un core analítico activo.'
      );
    }

    const iaRequest: IaCoreEvaluationRequest = {
      symbol: request.symbol.toUpperCase(),
      strategy: request.strategy,
      timeframe: request.candles?.timeframe ?? '1Day',
      asOf: request.asOf,
      evaluatedAt: request.evaluatedAt,
      activeCoreIds,
      coreWeights: request.coreWeights,
      coreResults: analyticalResults,
    };

    if (this.remoteIaEvaluator) {
      try {
        return await this.remoteIaEvaluator(iaRequest);
      } catch (_err) {
        // En caso de fallo de red remoto, fallback determinista D05
      }
    }

    return buildDeterministicIaCoreFallbackLocal(iaRequest);
  }

  private realCandles(request: CoreEvaluationRequest): CandleSeries | null {
    const c = request.candles;
    return c && c.source !== 'FALLBACK' && c.bars.length > 0 ? c : null;
  }

  private technicalContext(request: CoreEvaluationRequest, a: ModelAssumptions, useConfig = true) {
    const tech = { ...DEFAULT_CORE_THRESHOLDS.TECNICO, ...(useConfig ? editableValues('TECNICO', request.coreConfig) : {}) };
    const series = this.realCandles(request);
    const symbol = request.symbol.toUpperCase();
    const bars = series ? toClosedBars(series, request.asOf) : [];
    const last = bars.at(-1);
    const first = bars[0];
    const history = series && first && last
      ? avail({
        seriesId: `${symbol}-${series.timeframe}-${series.source}`,
        symbol,
        timeframe: series.timeframe,
        source: series.source,
        // Alpaca entrega barras sin ajuste por defecto; si fuera distinto, el campo no sería válido.
        priceAdjustment: 'RAW',
        historicalRange: { from: first.candle.timestamp, to: last.closedAt },
        bars,
      })
      : missing('NOT_PROVIDED', series ? 'No hay velas cerradas al corte.' : 'Sin velas reales (FALLBACK o ausentes).');
    const quote = spotIssue(request.spot, request.asOf, a.maxQuoteAgeSeconds) ?? (request.spot
      ? avail({ symbol, source: request.spot.source, observedAt: request.spot.observedAt, spot: request.spot.price })
      : missing('NOT_PROVIDED', 'Sin cotización spot.'));
    return {
      closeProvenance: { profile: series?.closeProfile ?? series?.source, timeframe: series?.timeframe,
        bars: bars.map(b => ({ timestamp: b.candle.timestamp, closedAt: b.closedAt, closeBasis: b.closeBasis })) },
      technicalInput: {
        inputId: `c08-ui-${symbol}-${request.asOf}`,
        currency: 'USD',
        ...(request.option ? { contractRef: request.option.symbol } : {}),
        ...(request.option && request.strategy === 'CASH_SECURED_PUT' ? { strike: request.option.strike } : {}),
        policy: {
          id: 'C08-UI-EDUCATIONAL',
          version: '1',
          pivotLeft: tech.pivotLeft,
          pivotRight: tech.pivotRight,
          minTouchSeparationBars: tech.minTouchSeparationBars,
          levelToleranceFraction: tech.levelToleranceFraction,
          ccMaxDistanceFraction: tech.ccMaxDistanceFraction,
          maxHistoryAgeSeconds: a.maxHistoryAgeSeconds,
          maxQuoteAgeSeconds: a.maxQuoteAgeSeconds,
        },
        history,
        quote,
      },
    };
  }

  private indicatorsContext(request: CoreEvaluationRequest, a: ModelAssumptions) {
    const series = this.realCandles(request);
    if (!series) return {};
    return {
      bars: toClosedBars(series, request.asOf),
      source: series.source,
      seriesSymbol: request.symbol.toUpperCase(),
      seriesTimeframe: series.timeframe,
      priceAdjustment: 'RAW',
      freshnessLimitSeconds: a.maxHistoryAgeSeconds,
    };
  }

  private strategyContext(request: CoreEvaluationRequest, a: ModelAssumptions, technical: unknown, fundamental: unknown) {
    const symbol = request.symbol.toUpperCase();
    const isCc = request.strategy === 'COVERED_CALL';
    const opt = request.option;
    const meta = (observedAt: string, source: string) => ({ symbol, source, observedAt });
    const epConfig = editableValues('ESTRATEGIA_PROPIA', request.coreConfig);
    const quoteIssue = spotIssue(request.spot, request.asOf, a.maxObservationAgeSeconds);
    const optionIssue = !opt || opt.observedAt === null ? missing('NOT_PROVIDED', 'Sin fecha de cotización contractual; fetchedAt no la sustituye.')
      : dateIssue(opt.observedAt, request.asOf, a.maxObservationAgeSeconds);
    const market = quoteIssue ?? optionIssue ?? (opt && request.spot && opt.optionType === (isCc ? 'CALL' : 'PUT')
      ? avail({
        ...meta(Date.parse(opt.observedAt!) < Date.parse(request.spot.observedAt) ? opt.observedAt! : request.spot.observedAt, opt.source + '+' + request.spot.source),
        optionType: opt.optionType,
        spot: request.spot.price,
        strike: opt.strike,
        expirationDate: opt.expirationDate,
        deltaUnitLong: opt.delta,
        marketPremiumPerUnit: opt.mid,
      })
      : missing('NOT_PROVIDED', 'Falta contrato de opción o spot coherente con la estrategia.'));
    // [EPC-UI-02] Cada campo de cartera y la declaración del usuario viajan como observaciones independientes.
    const { account, declaration, costBasis } = this.accountObservations(request, a);
    return {
      strategyInput: {
        inputId: `c08-ui-${symbol}-${request.asOf}`,
        contractId: opt?.symbol ?? 'NO_CONTRACT',
        currency: 'USD',
        contractQuantity: a.contractQuantity,
        contractMultiplier: 100,
        totalFees: a.totalFees,
        policy: {
          id: 'C08-UI-EDUCATIONAL',
          approvalRef: UI_POLICY_REF,
          maxObservationAgeSeconds: a.maxObservationAgeSeconds,
          // Umbral de rentabilidad CSP: parámetro educativo explícito (el core no admite valor por defecto).
          ...(isCc ? {} : { cspMinAnnualizedReturn: epConfig.cspMinAnnualizedReturn ?? DEFAULT_CORE_THRESHOLDS.ESTRATEGIA_PROPIA.cspMinAnnualizedReturn }),
          // Bandas EP-04 (DTE) y EP-05 (|Delta|): solo viajan si el usuario las cambió; sin ellas rigen los predeterminados del evaluador.
          ...(epConfig.dteMin !== undefined ? { dteMin: epConfig.dteMin } : {}),
          ...(epConfig.dteMax !== undefined ? { dteMax: epConfig.dteMax } : {}),
          ...(epConfig.deltaMin !== undefined ? { deltaMin: epConfig.deltaMin } : {}),
          ...(epConfig.deltaMax !== undefined ? { deltaMax: epConfig.deltaMax } : {}),
        },
        market,
        account,
        ...(declaration ? { declaration } : {}),
        ...(costBasis ? { costBasis } : {}),
        // La observación técnica de este core (tendencia / soporte con número de pruebas) no se infiere de otros cores.
        technical: technical ?? missing('NOT_PROVIDED', 'Observación técnica no disponible.'),
        ...(!isCc ? { fundamental: fundamental ?? missing('DEPENDENCY_UNAVAILABLE', 'Evidencia fundamental no disponible.') } : {}),
      },
    };
  }

  /**
   * [EP-16], [EP-17], [EPC-UI-02] Observaciones de cartera para C02, cada una con su fuente y su fecha:
   * - `account`: lo que acredita el broker o la simulación educativa (caja en CSP; acciones libres en CC, con el costo
   *   promedio cuando se conoce).
   * - `declaration` (CSP): la aceptación del usuario, solo si existe, con su fuente y fecha originales.
   * - `costBasis` (CC): el costo cuando las acciones faltan, o su ausencia con causa cuando las acciones existen.
   * La ausencia de un campo nunca anula otro; `unavailableReason` conserva la causa de una lectura fallida.
   */
  private accountObservations(request: CoreEvaluationRequest, a: ModelAssumptions):
    { account: Envelope<unknown>; declaration?: Envelope<unknown>; costBasis?: Envelope<unknown> } {
    const acc = request.accountEvidence;
    const cc = request.strategy === 'COVERED_CALL';
    if (!acc) {
      const legacy = request.account;
      if (request.accountEvidence === null || !legacy) return { account: missing('NOT_PROVIDED', 'Sin observaciones de cuenta explícitas.') };
      if (legacy.symbol !== request.symbol.toUpperCase()) return { account: missing('INVALID_DATA', 'La cuenta heredada requiere vínculo explícito con el símbolo.') };
      // Legacy input explicitly carries its origin/date; never promote it to BROKER.
      return this.accountObservations({ ...request, account: null, accountEvidence: {
        snapshotId: 'LEGACY_EXPLICIT_INPUT', accountId: 'LEGACY_EXPLICIT_INPUT', symbol: legacy.symbol, currency: 'USD',
        origin: legacy.origin, educationalAccepted: legacy.origin === 'EDUCATIONAL_SIMULATION',
        ...Object.fromEntries(['availableShares','averageCostPerShare','availableCash','willingToOwn'].map(key => [key,
          { value: legacy[key as keyof AccountSnapshot], source: legacy.origin, observedAt: legacy.observedAt }]))
      } }, a);
    }
    if (!acc.snapshotId?.trim() || !acc.accountId?.trim() || acc.symbol !== request.symbol.toUpperCase() || acc.currency !== 'USD'
      || !['EDUCATIONAL_SIMULATION','CONNECTED_ACCOUNT'].includes(acc.origin)) return { account: missing('INVALID_DATA', 'Identidad de cuenta/símbolo/moneda incoherente.') };
    if (acc.origin === 'EDUCATIONAL_SIMULATION' && acc.educationalAccepted !== true)
      return { account: missing('NOT_PROVIDED', 'La simulación educativa exige aceptación explícita.') };
    if (acc.cashBasis !== undefined && !['BROKER', 'PLATFORM_LEDGER', 'USER_INPUT', 'DEFAULT'].includes(acc.cashBasis))
      return { account: missing('INVALID_DATA', 'Procedencia de caja desconocida; no se promueve a BROKER.') };

    type Field = { value: number | boolean; source: string; observedAt: string };
    /** Un campo válido y vigente, o el sobre UNAVAILABLE con su causa (null no equivale a cero). */
    const readField = (key: 'availableShares' | 'averageCostPerShare' | 'availableCash' | 'willingToOwn'): Field | Envelope<never> => {
      const field = acc[key];
      if (!field || field.value === null || field.value === undefined)
        return missing('NOT_PROVIDED', acc.unavailableReason ?? 'Falta cuenta.' + key + '; null no equivale a cero.');
      const dated = dateIssue(field.observedAt, request.asOf, a.maxObservationAgeSeconds);
      if (dated) return dated;
      if (!field.source?.trim() || (key === 'willingToOwn' ? typeof field.value !== 'boolean'
        : typeof field.value !== 'number' || !Number.isFinite(field.value) || field.value < 0))
        return missing('INVALID_DATA', 'Campo de cuenta inválido: ' + key);
      return field as Field;
    };
    const isField = (f: Field | Envelope<never>): f is Field => !('availability' in f);
    const symbol = acc.symbol;
    const source = acc.origin + ':' + (acc.cashBasis ?? 'UNSPECIFIED');
    const earliest = (...fs: Field[]) => fs.reduce((d, f) => Date.parse(f.observedAt) < Date.parse(d) ? f.observedAt : d, fs[0]!.observedAt);

    if (!cc) {
      // La declaración del usuario conserva su propia fuente y fecha; solo se envía si existe (sin inventar voluntad).
      const declared = acc.willingToOwn !== null && acc.willingToOwn !== undefined ? readField('willingToOwn') : undefined;
      const declaration = declared === undefined ? undefined
        : isField(declared) ? avail({ symbol, observedAt: declared.observedAt, source: declared.source, willingToOwn: declared.value }) : declared;
      let account: Envelope<unknown>;
      if (acc.origin === 'CONNECTED_ACCOUNT' && acc.cashBasis !== 'BROKER') {
        account = missing('NOT_PROVIDED', acc.unavailableReason ?? 'La conexión no acredita saldo BROKER: se conserva cashBasis original.');
      } else {
        const cash = readField('availableCash');
        account = isField(cash) ? avail({ symbol, observedAt: cash.observedAt, source, availableCash: cash.value }) : cash;
      }
      return { account, ...(declaration ? { declaration } : {}) };
    }

    const shares = readField('availableShares');
    const cost = readField('averageCostPerShare');
    if (isField(shares)) {
      // Acciones libres acreditadas: el costo viaja dentro si se conoce; si falta, su causa viaja aparte.
      const account = avail({ symbol, observedAt: isField(cost) ? earliest(shares, cost) : shares.observedAt, source,
        availableShares: shares.value, ...(isField(cost) ? { averageCostPerShare: cost.value } : {}) });
      return { account, ...(isField(cost) ? {} : { costBasis: cost }) };
    }
    return { account: shares,
      ...(isField(cost) ? { costBasis: avail({ symbol, observedAt: cost.observedAt, source, averageCostPerShare: cost.value }) } : {}) };
  }

  private monteCarloContext(request: CoreEvaluationRequest, a: ModelAssumptions) {
    const symbol = request.symbol.toUpperCase();
    const opt = request.option;
    if (!opt || !request.spot) return {};
    const expirationAt = `${opt.expirationDate}T20:00:00.000Z`;
    const issue = spotIssue(request.spot, request.asOf, a.maxObservationAgeSeconds)
      ?? (opt.observedAt === null ? missing('NOT_PROVIDED', 'Sin fecha contractual: fetchedAt no sustituye quoteObservedAt.')
        : dateIssue(opt.observedAt, request.asOf, a.maxObservationAgeSeconds));
    const contract = {
      symbol,
      source: opt.source,
      observedAt: opt.observedAt,
      contractId: opt.symbol,
      currency: 'USD',
      optionType: opt.optionType,
      expirationAt,
    };
    return {
      monteCarloInput: {
        inputId: `c08-ui-mc-${symbol}-${request.asOf}`,
        contractId: opt.symbol,
        currency: 'USD',
        optionType: opt.optionType,
        expirationAt,
        contractQuantity: a.contractQuantity,
        contractMultiplier: 100,
        totalFees: a.totalFees,
        seed: a.seed,
        policy: {
          id: 'C08-UI-EDUCATIONAL',
          approvalRef: UI_POLICY_REF,
          minPoP: a.minPoP,
          maxObservationAgeSeconds: a.maxObservationAgeSeconds,
        },
        market: issue ?? avail({ ...contract, spot: request.spot.price, strike: opt.strike, premiumPerUnit: opt.mid }),
        volatility: issue ?? avail({ ...contract, annualIV: opt.iv }),
        drift: avail({ symbol, source: 'UI_MODEL_ASSUMPTION', observedAt: request.asOf, annualRate: a.annualDrift }),
      },
    };
  }
}
