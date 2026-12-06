import type { CoreStrategy, CoreId, AnalyticalCoreId } from '@sixseven/contracts';
import { chainStateOf } from './marketLoader';
import { supplementaryFromFeeds } from './feedAdapter';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { DEFAULT_SELECTION, type CoreSelection } from './ranking';
import type { CoreThresholdConfig } from '../confluence/coreThresholds';
import {
  buildDeterministicIaCoreFallbackLocal,
  type AccountSnapshot,
  type AccountEvidence,
  type FeedDiagnostic,
  type CoreEvaluationRequest,
  type ICoreEvaluationProvider,
  type ModelAssumptions,
  type OptionContractSnapshot,
} from '../confluence/coreProvider';
import {
  BATCH_SIZE,
  DEFAULT_STRATEGY_BANDS,
  INITIAL_SCAN_STATE,
  MAX_FINALISTS,
  MAX_FINALISTS_LIMIT,
  describeBands,
  strategyBandsFrom,
  type ChainRowInput,
  type MarketBundle,
  type Opportunity,
  type ScanAction,
  type ScanState,
  type ScreenerFilters,
  type SortKey,
  type StrategyBands,
} from './screenerTypes';

// ------------------------------------------------------------------ máquina de estados

/** Cores cuya evaluación analítica exige estrictamente un contrato de opción de forma genérica. */
export const CORES_REQUIRING_OPTION: readonly CoreId[] = Object.freeze([
  'ESTRATEGIA_PROPIA',
  'INSTITUCIONAL',
  'MONTE_CARLO',
]);

/** Determina si un core analítico individual requiere obligatoriamente contrato de opción para ser evaluable.
 * NOTA SEMÁNTICA (SUGGESTION-2): TECNICO evalúa precios y velas del subyacente de forma autónoma.
 * Aunque en CSP una evaluación completa de soporte contrasta el strike si existe contrato,
 * TECNICO no declara requerir opción obligatoria a nivel de filtro del escáner (devuelve false en CC y CSP).
 * Si falta el contrato en CSP, el evaluador del core (LocalCoreEvaluationProvider / observeCspSupport)
 * falla cerrado a UNAVAILABLE de forma autónoma, sin inventar strike ni emitir un falso PASS.
 * Cores de subyacente (TECNICO, INDICADORES, FUNDAMENTAL, NOTICIAS, SENTIMIENTO) evalúan el activo sin exigir contrato. */
export function coreRequiresOption(coreId: CoreId, _strategy?: CoreStrategy): boolean {
  if (coreId === 'ESTRATEGIA_PROPIA' || coreId === 'INSTITUCIONAL' || coreId === 'MONTE_CARLO') return true;
  return false;
}

/** Determina si una selección de cores requiere estrictamente un contrato de opción para poder evaluarse.
 * Si al menos un core habilitado evalúa el subyacente de forma independiente (ej. TECNICO, FUNDAMENTAL, INDICADORES),
 * la selección NO requiere contrato de opción para admitir y evaluar el activo (devuelve false).
 * Devuelve true si la selección está vacía o si TODOS los cores habilitados exigen contrato de opción. */
export function selectionRequiresOption(enabled: readonly CoreId[], strategy: CoreStrategy): boolean {
  if (enabled.length === 0) return true;
  return enabled.every((id) => coreRequiresOption(id, strategy));
}

/** Determina si una selección de cores contiene al menos un core que requiera contrato de opción.
 * Una selección vacía se considera que requiere contrato (comportamiento estándar del escáner). */
export function selectionContainsOption(enabled: readonly CoreId[], strategy: CoreStrategy): boolean {
  if (enabled.length === 0) return true;
  return enabled.some((id) => coreRequiresOption(id, strategy));
}

/** Determina si un fallo del proveedor de cadena (coverage.state === 'UNAVAILABLE') debe omitir
 * el activo por completo (fail-closed).
 * Falla cerrado si la selección es exclusiva de derivados (o vacía), o si corresponde a la selección
 * completa de siete cores (escaneo operativo total).
 * En selecciones mixtas o exclusivas de subyacente, NO se omite: se preserva la fila diagnóstica
 * con contract: null y los cores de derivados degradados a UNAVAILABLE / DEPENDENCY_UNAVAILABLE. */
export function selectionFailsClosedOnUnavailableChain(enabled: readonly CoreId[], strategy: CoreStrategy): boolean {
  if (selectionRequiresOption(enabled, strategy)) return true;
  const isFullSelection = enabled.length >= CORE_IDS.length && CORE_IDS.every((id) => enabled.includes(id));
  return isFullSelection;
}

/** IDLE -> SCANNING -> COMPLETE | ERROR. Transiciones inválidas se ignoran (el estado no se corrompe). */
export function scanReducer(state: ScanState, action: ScanAction): ScanState {
  switch (action.type) {
    case 'START':
      if (state.status === 'SCANNING') return state;
      return { ...INITIAL_SCAN_STATE, status: 'SCANNING', stage: 1, total: action.total };
    case 'PROGRESS':
      if (state.status !== 'SCANNING') return state;
      return { ...state, scanned: Math.min(action.scanned, state.total), eligible: action.eligible };
    case 'STAGE2':
      if (state.status !== 'SCANNING') return state;
      return { ...state, stage: 2, finalistsTotal: action.finalists, finalistsDone: 0 };
    case 'FINALIST_DONE':
      if (state.status !== 'SCANNING') return state;
      return { ...state, finalistsDone: Math.min(action.done, state.finalistsTotal) };
    case 'COMPLETE':
      if (state.status !== 'SCANNING') return state;
      return { ...state, status: 'COMPLETE', scanned: state.total, finalistsDone: state.finalistsTotal };
    case 'FAIL':
      if (state.status !== 'SCANNING') return state;
      return { ...state, status: 'ERROR', error: action.error };
    case 'RESET':
      return INITIAL_SCAN_STATE;
  }
}

// ------------------------------------------------------------------ etapa 1: filtro analítico

/** D-DTE(1): días calendario enteros entre la fecha UTC del corte y el vencimiento. */
export function daysToExpiration(asOf: string, expirationDate: string): number {
  const instant = Date.parse(asOf);
  if (!Number.isFinite(instant)) return Number.NaN;
  const today = new Date(instant).toISOString().slice(0, 10);
  return Math.round((Date.parse(`${expirationDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** Corte único tras cargas. Las fechas de feeds nunca adelantan el reloj; histórico explícito fijo. */
export function evaluationCutoff(fetchedAt: string, now: () => string, historicalAsOf?: string): string {
  if (historicalAsOf !== undefined) return historicalAsOf;
  const client = now();
  if (![Date.parse(fetchedAt), Date.parse(client)].every(Number.isFinite)) throw new Error('Corte temporal inválido: reloj cliente o fetchedAt sin fecha válida.');
  return Date.parse(fetchedAt) > Date.parse(client) ? fetchedAt : client;
}

/** Rendimiento anualizado preliminar: prima / strike x 365 / DTE (porcentaje). */
export function annualizedReturnPct(premium: number, strike: number, dte: number): number {
  if (!(strike > 0) || !(dte > 0) || !(premium >= 0)) return 0;
  return (premium / strike) * (365 / dte) * 100;
}

export interface Candidate {
  row: ChainRowInput;
  dte: number;
}

export interface PickCandidateOptions {
  /** Si es true (por defecto), exige bandas de ESTRATEGIA_PROPIA (por defecto 30–45 DTE, |Delta| 0.20–0.35, OTM). */
  requireStrategyPropiaBands?: boolean;
  /** Banda configurada de Estrategia propia; sin ella rigen los predeterminados del evaluador. */
  bands?: StrategyBands;
}

/**
 * Determina si una fila de cadena es operable para la estrategia y corte dados:
 * tipo de opción correspondiente, métricas numéricas finitas, mid > 0, iv > 0 y dte > 0.
 */
export function isOperableOptionRow(
  r: ChainRowInput,
  strategy: CoreStrategy,
  asOf: string,
): boolean {
  const wanted = strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
  return (
    r.optionType === wanted
    && [r.strike, r.mid, r.iv, r.delta, r.bid, r.ask].every(Number.isFinite)
    && r.mid > 0
    && r.iv > 0
    && daysToExpiration(asOf, r.expiration) > 0
  );
}

/**
 * Selecciona de la cadena real el contrato candidato de cada activo.
 * Si requireStrategyPropiaBands es true (defecto): lado OTM, 30–45 DTE y |Delta| en 0.20–0.35.
 * Si es false: no descarta activos con contratos fuera de esas bandas; prioriza DTE > 0 y cercanía al rango.
 */
export function pickCandidate(
  rows: readonly ChainRowInput[],
  strategy: CoreStrategy,
  spot: number,
  asOf: string,
  options?: PickCandidateOptions,
): Candidate | null {
  const wanted = strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
  const strict = options?.requireStrategyPropiaBands ?? true;
  const band = options?.bands ?? DEFAULT_STRATEGY_BANDS;
  let best: Candidate | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (!isOperableOptionRow(row, strategy, asOf)) continue;
    const dte = daysToExpiration(asOf, row.expiration);
    const absDelta = Math.abs(row.delta);
    const otm = wanted === 'PUT' ? row.strike < spot : row.strike > spot;

    if (strict) {
      if (dte < band.dteMin || dte > band.dteMax) continue;
      if (absDelta < band.deltaMin || absDelta > band.deltaMax) continue;
      if (!otm) continue;
      const distance = Math.abs(absDelta - 0.25);
      if (distance < bestScore) {
        bestScore = distance;
        best = { row, dte };
      }
    } else {
      // Selección desacoplada: penaliza DTE fuera del intervalo preferente, ITM y lejanía de delta 0.25
      const dtePenalty = dte < band.dteMin ? band.dteMin - dte : dte > band.dteMax ? dte - band.dteMax : 0;
      const deltaPenalty = Math.abs(absDelta - 0.25);
      const score = (otm ? 0 : 1000) + dtePenalty * 10 + deltaPenalty * 100;
      if (score < bestScore) {
        bestScore = score;
        best = { row, dte };
      }
    }
  }
  return best;
}

export function toContractSnapshot(row: ChainRowInput, source: string, _legacyFetchedAt?: string): OptionContractSnapshot {
  return {
    symbol: row.symbol,
    optionType: row.optionType,
    strike: row.strike,
    expirationDate: row.expiration,
    bid: row.bid,
    ask: row.ask,
    mid: row.mid,
    iv: row.iv,
    delta: row.delta,
    source,
    observedAt: row.quoteObservedAt,
  };
}

// ------------------------------------------------------------------ ordenamiento

const sortValue: Record<SortKey, (o: Opportunity) => number | null> = {
  confluence: (o) => o.confluencePct,
  premium: (o) => o.premiumNetUSD,
  roc: (o) => o.rocAnnualizedPct,
  pop: (o) => o.popPct,
  favorable: (o) => o.confluencePct,
  iv: (o) => o.iv,
  dte: (o) => o.dte,
};

/** Orden descendente por criterio; los valores nulos (sin dato) quedan siempre al final. Desempate: símbolo. */
export function sortOpportunities(list: readonly Opportunity[], keys: readonly SortKey[]): Opportunity[] {
  return [...list].sort((a, b) => {
    for (const key of keys) {
      const av = sortValue[key](a);
      const bv = sortValue[key](b);
      if (av === bv) continue;
      if (av === null) return 1;
      if (bv === null) return -1;
      return bv - av;
    }
    return a.symbol.localeCompare(b.symbol);
  });
}

export function applyFilters(list: readonly Opportunity[], filters: ScreenerFilters, selection?: CoreSelection): Opportunity[] {
  // S-N1: Desacoplar RoC cuando los cores activos no requieren contrato para la estrategia indicada
  const requiresOption = selection ? selectionRequiresOption(selection.enabled, filters.strategy) : true;
  return list.filter((o) => {
    if (o.strategy !== filters.strategy) return false;
    if (requiresOption && o.contract !== null) {
      if (filters.minAnnualizedPct > 0) {
        if (o.rocAnnualizedPct === null || o.rocAnnualizedPct < filters.minAnnualizedPct) return false;
      }
    }
    // Confluencia no evaluable no cumple un umbral numérico: no se muestra como si fuera 0 %.
    if (o.confluencePct === null || o.confluencePct < filters.minConfluencePct) return false;
    return true;
  });
}

// ------------------------------------------------------------------ escaneo escalonado

export interface ScanDeps {
  loadMarket(symbol: string): Promise<MarketBundle>;
  provider: ICoreEvaluationProvider;
  /** Cores que el usuario quiere evaluar y sus pesos (por defecto los siete, peso 1). */
  selection?: CoreSelection;
  /** Datos generales de FUNDAMENTAL/INSTITUCIONAL/NOTICIAS para el contrato candidato; sin ellos esos cores quedan UNAVAILABLE. */
  loadSupplementary?(symbol: string, contract: OptionContractSnapshot | null, spotPrice: number): Promise<{ supplementary: Partial<Record<CoreId, Record<string, unknown>>>; observedAt: string[]; feedDiagnostics?: Partial<Record<CoreId, FeedDiagnostic>> }>;
  /** Cede el hilo a la UI entre tandas (p. ej. setTimeout 0). */
  yieldToUi(): Promise<void>;
  assumptions?: Partial<ModelAssumptions>;
  /** Umbrales del usuario fijados al iniciar el escaneo; se usan en todas sus etapas ([UMB-ED-06]). */
  coreConfig?: CoreThresholdConfig;
  account?: AccountSnapshot | null;
  accountBySymbol?(symbol: string): AccountEvidence | null | undefined;
  strategyObservationsBySymbol?(symbol: string): CoreEvaluationRequest['strategyObservations'];
  now?: () => string;
  /** Corte histórico explícito: se conserva sin consultar el reloj. */
  asOf?: string;
  batchSize?: number;
  /** Finalistas de Monte Carlo = Top solicitado al iniciar el escaneo (5 o 10). */
  maxFinalists?: number;
  signal?: AbortSignal;
}

export interface ScanOutcome {
  opportunities: Opportunity[];
  skipped: { symbol: string; reason: string }[];
  monteCarloRuns: number;
}

function baseRequest(bundle: MarketBundle, strategy: CoreStrategy, deps: ScanDeps): CoreEvaluationRequest {
  return {
    symbol: bundle.symbol,
    strategy,
    asOf: bundle.fetchedAt,
    evaluatedAt: bundle.fetchedAt,
    candles: bundle.candles,
    spot: bundle.spot,
    account: deps.account ?? null,
    ...(deps.accountBySymbol ? { accountEvidence: deps.accountBySymbol(bundle.symbol) ?? null } : {}),
    ...(deps.strategyObservationsBySymbol ? { strategyObservations: deps.strategyObservationsBySymbol(bundle.symbol) } : {}),
    ...(deps.assumptions ? { assumptions: deps.assumptions } : {}),
    ...(deps.coreConfig ? { coreConfig: deps.coreConfig } : {}),
  };
}

/**
 * Simulación Monte Carlo oficial (10,000 trayectorias) de los candidatos dados, de uno en uno, cediendo el hilo y
 * respetando la cancelación. La usa la etapa 2 del escaneo y «completar pendientes» tras ampliar el Top.
 * Devuelve cuántas simulaciones corrió. Muta los candidatos (resultados, confluencia, PoP) igual que la etapa 2.
 */
export async function runMonteCarloStage(
  targets: Opportunity[],
  strategy: CoreStrategy,
  selection: CoreSelection,
  deps: Pick<ScanDeps, 'provider' | 'assumptions' | 'coreConfig' | 'signal' | 'yieldToUi'>,
  onProgress?: (done: number) => void,
): Promise<number> {
  let done = 0;
  for (const target of targets) {
    if (deps.signal?.aborted) throw new Error('Escaneo cancelado');
    const mcResults = await deps.provider.evaluate({
      symbol: target.symbol,
      strategy,
      asOf: target.asOf,
      evaluatedAt: target.asOf,
      spot: target.marketBundle?.spot
        ?? { price: target.spot, source: target.spotSource, observedAt: target.spotObservedAt },
      option: target.contract,
      ...(deps.assumptions ? { assumptions: deps.assumptions } : {}),
      ...(deps.coreConfig ? { coreConfig: deps.coreConfig } : {}),
      only: ['MONTE_CARLO'],
    });
    const mc = mcResults[0];
    let merged = [...target.results.filter((r) => r.coreId !== 'MONTE_CARLO'), ...(mc ? [mc] : [])];
    if (selection.enabled.includes('IA')) {
      const activeCoreIds = selection.enabled.filter((id): id is AnalyticalCoreId => id !== 'IA');
      const analyticalForIa = merged.filter((r) => r.coreId !== 'IA');
      try {
        const iaResults = await deps.provider.evaluate({
          symbol: target.symbol,
          strategy,
          asOf: target.asOf,
          evaluatedAt: target.asOf,
          spot: target.marketBundle?.spot
            ?? { price: target.spot, source: target.spotSource, observedAt: target.spotObservedAt },
          option: target.contract,
          ...(deps.assumptions ? { assumptions: deps.assumptions } : {}),
          only: ['IA'],
          activeCoreIds,
          coreWeights: selection.weights,
          coreResults: analyticalForIa,
        });
        const iaRes = iaResults[0] ?? buildDeterministicIaCoreFallbackLocal({
          symbol: target.symbol,
          strategy,
          timeframe: '1Day',
          asOf: target.asOf,
          evaluatedAt: target.asOf,
          activeCoreIds,
          coreWeights: selection.weights,
          coreResults: analyticalForIa,
        });
        merged = [...analyticalForIa, iaRes];
      } catch (_err) {
        const iaRes = buildDeterministicIaCoreFallbackLocal({
          symbol: target.symbol,
          strategy,
          timeframe: '1Day',
          asOf: target.asOf,
          evaluatedAt: target.asOf,
          activeCoreIds,
          coreWeights: selection.weights,
          coreResults: analyticalForIa,
        });
        merged = [...analyticalForIa, iaRes];
      }
    }
    const conf = computeConfluence(merged, selection.enabled, selection.weights, { symbol: target.symbol, strategy, asOf: target.asOf });
    target.results = merged;
    target.finalist = true;
    target.confluencePct = conf.confluencePct;
    target.confluenceState = conf.state;
    target.confluenceLabel = conf.label;
    target.monteCarloStatus = mc?.status ?? 'UNAVAILABLE';
    // Con simulación válida el score del core es la PoP; en otro caso el 0 no es una PoP calculada.
    target.popPct = mc && (mc.status === 'PASS' || mc.status === 'FAIL') ? Math.round(mc.score * 10000) / 100 : null;
    done += 1;
    onProgress?.(done);
    await deps.yieldToUi?.();
  }
  return done;
}

/**
 * Escaneo escalonado del Plan Maestro:
 *  - Etapa 1: por tandas de 2–4 activos, filtro determinista (DTE/Delta/rendimiento) y los cores SELECCIONADOS
 *    por el usuario salvo Monte Carlo (que se omite aquí).
 *  - Etapa 2 (solo si Monte Carlo está seleccionado): simulación COMPLETA de 10,000 trayectorias únicamente sobre
 *    los finalistas (tantos como el Top pedido al iniciar: 5 o 10). Los finalistas NO son el Top N mostrado: el Top N sale de `rankOpportunities`.
 */
export async function runStagedScan(
  symbols: readonly string[],
  strategy: CoreStrategy,
  filters: ScreenerFilters,
  deps: ScanDeps,
  dispatch: (a: ScanAction) => void,
): Promise<ScanOutcome> {
  const batchSize = Math.min(4, Math.max(2, deps.batchSize ?? BATCH_SIZE));
  const maxFinalists = Math.min(MAX_FINALISTS_LIMIT, Math.max(1, deps.maxFinalists ?? MAX_FINALISTS));
  const selection = deps.selection ?? DEFAULT_SELECTION;
  const stage1Cores = selection.enabled.filter((id) => id !== 'MONTE_CARLO');
  const isStrategyPropiaActive = stage1Cores.includes('ESTRATEGIA_PROPIA');
  const bands = strategyBandsFrom(deps.coreConfig);
  const confluenceOf = (results: Opportunity['results'], symbol: string, asOf: string) =>
    computeConfluence(results, selection.enabled, selection.weights, { symbol, strategy, asOf });
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  dispatch({ type: 'START', total: unique.length });

  const skipped: ScanOutcome['skipped'] = [];
  const pool: Opportunity[] = [];
  let monteCarloRuns = 0;
  try {
    // ----- Etapa 1
    let scanned = 0;
    for (let i = 0; i < unique.length; i += batchSize) {
      if (deps.signal?.aborted) throw new Error('Escaneo cancelado');
      const batch = unique.slice(i, i + batchSize);
      const bundles = await Promise.all(batch.map((s) => deps.loadMarket(s).catch((e: unknown) => e as Error)));
      for (let k = 0; k < batch.length; k++) {
        const symbol = batch[k]!;
        const bundle = bundles[k]!;
        if (bundle instanceof Error) {
          skipped.push({ symbol, reason: bundle.message || 'Error al cargar datos' });
          continue;
        }
        if (!bundle.spot) {
          skipped.push({ symbol, reason: bundle.errors.join('; ') || 'Sin cotización spot real' });
          continue;
        }
        // El contrato provisional solo identifica la carga de feeds. La elegibilidad exacta se
        // decide una vez terminadas las cargas, sobre toda la cadena y con el corte final.
        const queryRow = pickCandidate(bundle.chain, strategy, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: isStrategyPropiaActive, bands })?.row
          ?? bundle.chain.find((row) => row.optionType === (strategy === 'COVERED_CALL' ? 'CALL' : 'PUT')
            && Number.isFinite(row.strike) && row.strike > 0
            && (strategy === 'COVERED_CALL' ? row.strike > bundle.spot!.price : row.strike < bundle.spot!.price));
        const coverage = chainStateOf(bundle);
        if (coverage && coverage.state === 'UNAVAILABLE' && selectionFailsClosedOnUnavailableChain(selection.enabled, strategy)) {
          skipped.push({
            symbol,
            reason: `Sin candidato; búsqueda no exhaustiva: ${coverage.label}. ${coverage.detail}`,
          });
          continue;
        }
        const requiresOption = selectionRequiresOption(selection.enabled, strategy);
        if (!queryRow && requiresOption) {
          const reason = isStrategyPropiaActive
            ? `Sin contrato en ${describeBands(bands)} en la cadena real`
            : 'Sin contrato de opciones disponible en la cadena real';
          skipped.push({ symbol, reason: coverage && coverage.state !== 'COMPLETE'
            ? `Sin candidato; búsqueda no exhaustiva: ${coverage.label}. ${coverage.detail}`
            : reason });
          continue;
        }
        const queryContract = queryRow ? toContractSnapshot(queryRow, bundle.chainSource ?? 'CHAIN') : null;
        const needsFeeds = stage1Cores.some((id) => id === 'FUNDAMENTAL' || id === 'INSTITUCIONAL' || id === 'NOTICIAS')
          || strategy === 'CASH_SECURED_PUT' && stage1Cores.includes('ESTRATEGIA_PROPIA');
        const extra = needsFeeds && deps.loadSupplementary
          ? await deps.loadSupplementary(symbol, queryContract, bundle.spot.price).catch((error: unknown) => supplementaryFromFeeds(null, error))
          : { supplementary: {}, observedAt: [] as string[] };
        const asOf = evaluationCutoff(bundle.fetchedAt, deps.now ?? (() => new Date().toISOString()), deps.asOf);
        const candidate = pickCandidate(bundle.chain, strategy, bundle.spot.price, asOf, { requireStrategyPropiaBands: isStrategyPropiaActive, bands });
        if (!candidate && requiresOption) {
          const coverage = chainStateOf(bundle);
          const reason = isStrategyPropiaActive
            ? `Sin contrato en ${describeBands(bands)} al corte final UTC en la cadena real`
            : 'Sin contrato de opciones disponible al corte final UTC en la cadena real';
          skipped.push({ symbol, reason: coverage && coverage.state !== 'COMPLETE'
            ? `Sin candidato al corte final UTC; búsqueda no exhaustiva: ${coverage.label}. ${coverage.detail}`
            : reason });
          continue;
        }
        const contract = candidate ? toContractSnapshot(candidate.row, bundle.chainSource ?? 'CHAIN') : null;
        const dte = candidate?.dte ?? 0;
        const supplementary = { ...extra.supplementary };
        const feedDiagnostics: Partial<Record<CoreId, FeedDiagnostic>> = { ...('feedDiagnostics' in extra ? extra.feedDiagnostics : {}) };
        if (coverage && coverage.state === 'UNAVAILABLE') {
          for (const coreId of stage1Cores) {
            if (coreRequiresOption(coreId, strategy)) {
              feedDiagnostics[coreId] = {
                status: 'UNAVAILABLE',
                reasonCode: 'DEPENDENCY_UNAVAILABLE',
                message: `Cadena de opciones no disponible (${coverage.label}): ${coverage.detail}`,
              };
            }
          }
        }
        if (queryContract && contract && contract.symbol !== queryContract.symbol && supplementary.INSTITUCIONAL) {
          delete supplementary.INSTITUCIONAL;
          feedDiagnostics.INSTITUCIONAL = { status: 'UNAVAILABLE', reasonCode: 'INVALID_DATA', message: 'El contrato candidato cambió al corte final UTC; el feed cargado pertenece a otro contrato. No se repite la carga.' };
        }
        const req: CoreEvaluationRequest = {
          ...baseRequest(bundle, strategy, deps),
          asOf,
          evaluatedAt: asOf,
          option: contract,
          ...(Object.keys(supplementary).length > 0 ? { supplementary } : {}),
          ...(Object.keys(feedDiagnostics).length > 0 ? { feedDiagnostics } : {}),
          only: stage1Cores,
          coreWeights: selection.weights,
        };
        const results = stage1Cores.length > 0 ? await deps.provider.evaluate(req) : [];
        const conf = confluenceOf(results, symbol, asOf);
        const strike = contract?.strike ?? null;
        const premium = contract?.mid ?? null;
        const quantity = deps.assumptions?.contractQuantity ?? 1;
        const fees = deps.assumptions?.totalFees ?? 0;
        const validCosts = Number.isSafeInteger(quantity) && quantity > 0 && Number.isSafeInteger(quantity * 100) && Number.isFinite(fees) && fees >= 0;
        const units = quantity * 100;
        const premiumNetUSD = premium !== null && validCosts ? premium * units - fees : null;
        const rocAnnualizedPct = contract && strike !== null && strike > 0 && dte > 0 && premiumNetUSD !== null
          ? premiumNetUSD / (strike * units) * 365 / dte * 100
          : null;
        const opportunity = {
          id: `${symbol}-${contract ? contract.symbol : 'SIN_CONTRATO'}`,
          symbol,
          strategy,
          optionSymbol: contract?.symbol ?? null,
          optionType: contract?.optionType ?? (strategy === 'COVERED_CALL' ? 'CALL' : 'PUT'),
          strike,
          expirationDate: contract?.expirationDate ?? null,
          dte: contract ? dte : null,
          spot: bundle.spot.price,
          spotSource: bundle.spot.source,
          spotObservedAt: bundle.spot.observedAt,
          asOf,
          premium,
          premiumNetUSD,
          rocAnnualizedPct,
          delta: contract?.delta ?? null,
          iv: contract?.iv ?? null,
          confluencePct: conf.confluencePct,
          confluenceState: conf.state,
          confluenceLabel: contract ? conf.label : 'Sin contrato evaluable',
          popPct: null,
          monteCarloStatus: 'NOT_RUN',
          finalist: false,
          contract,
          results,
          marketBundle: bundle,
          ...(deps.coreConfig ? { coreConfig: deps.coreConfig } : {}),
        } satisfies Opportunity;
        pool.push(opportunity);
      }
      scanned += batch.length;
      dispatch({ type: 'PROGRESS', scanned, eligible: pool.length });
      await deps.yieldToUi?.();
    }

    // ----- Etapa 2: Monte Carlo oficial solo sobre finalistas
    const eligible = pool.filter((o) => o.contract !== null && o.rocAnnualizedPct !== null && o.rocAnnualizedPct >= filters.minAnnualizedPct);
    const finalists = selection.enabled.includes('MONTE_CARLO') ? sortOpportunities(eligible, ['confluence', 'roc']).slice(0, maxFinalists) : [];
    dispatch({ type: 'STAGE2', finalists: finalists.length });
    monteCarloRuns = await runMonteCarloStage(finalists, strategy, selection, deps, (done) => dispatch({ type: 'FINALIST_DONE', done }));
    dispatch({ type: 'COMPLETE' });
  } catch (error) {
    dispatch({ type: 'FAIL', error: error instanceof Error ? error.message : String(error) });
  }
  return { opportunities: pool, skipped, monteCarloRuns };
}
