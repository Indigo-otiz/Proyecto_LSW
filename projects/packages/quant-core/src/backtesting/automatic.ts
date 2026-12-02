/**
 * Modo automático simplificado del backtesting: la estrategia se aplica sola en una ventana pasada.
 *
 * En lugar de que el usuario elija el contrato, cada sesión el motor:
 *  1. Busca contratos candidatos de ese día (vencimiento mensual, OTM, dentro de las bandas de DTE y delta).
 *  2. Elige uno con las reglas de la estrategia propia (`pick`).
 *  3. Si el filtro de cores está activo, evalúa TECNICO e INDICADORES con las velas hasta ese día y solo entra
 *     si la confluencia alcanza el umbral (≥ `thresholdPct`, 60 % por defecto).
 *  4. Simula esa operación con el mismo `runPosition` de la posición única, manteniéndola hasta el vencimiento.
 *  5. Sigue en la sesión posterior a la liquidación (el vencimiento, o el jueves si el viernes es festivo) y repite:
 *     hay una sola posición abierta a la vez.
 * Al final suma operaciones, ganadoras, perdedoras y el resultado total.
 */
import {
  BacktestAutoRequestSchema,
  BacktestAutoResultSchema,
  DEFAULT_DELTA_BANDS,
  DEFAULT_DTE_BAND,
  type BacktestAutoRequest,
  type BacktestAutoRequestInput,
  type BacktestAutoResult,
  type BacktestAutoTrade,
  type BacktestDiagnostics,
  type BacktestMarker,
  type CoreEvaluationContext,
  type CoreId,
  type CoreResultDTO,
} from '@sixseven/contracts';
import { technicalCore } from '../cores/tecnico/index.js';
import { indicadoresPlugin } from '../cores/indicadores/index.js';
import { calculateConfluenceScore } from '../cores/confluence.js';
import { addDays, dayEpochSeconds, daysBetween, isThirdFriday, sessionAsOf, thirdFridaysBetween } from './calendar.js';
import { deterministicUuid } from './identity.js';
import { Market, inBand, isOtm, optionTypeFor, syntheticStrikes, type HistoricalDataset, type OptionContractInfo } from './market.js';
import { checkUnderlyingCoverage, isMonthlyExpiration } from './coverage.js';
import { estimateDelta, estimatePremium, impliedVolatility, type OptionPoint } from './pricing.js';
import { BASE_LIMITATIONS, HIGH_VOLATILITY, emptyDiagnostics, flagLimitations, runPosition, toCandles } from './position.js';

/**
 * [BKT-34] Reglas de la estrategia propia que el modo automático aplica al elegir el contrato (BKT-21) y las que no
 * aplica. Es una declaración: no cambia la selección. El resultado no es una evaluación completa de ESTRATEGIA_PROPIA.
 */
export const AUTOMATIC_STRATEGY_RULES = Object.freeze({
  applied: Object.freeze([
    'EP-04 · DTE dentro de la banda, solo vencimientos mensuales',
    'EP-05 · delta dentro de la banda',
    'EP-06 · strike estrictamente fuera del dinero (OTM)',
    'EP-08 · prima neta positiva después de comisiones y deslizamiento',
  ]),
  notApplied: Object.freeze([
    'EP-06 · protección del costo promedio (Covered Call)',
    'EP-07 · acciones libres o efectivo disponible',
    'EP-09 · rendimiento anualizado mínimo',
    'EP-10 · tendencia CC, aceptación de asignación, calidad fundamental y soporte CSP',
  ]),
});
export const AUTOMATIC_PARTIAL_POLICY_LIMITATION =
  'El modo automático aplica solo parte de las reglas de la estrategia propia (ver reglas aplicadas y no aplicadas); no es una evaluación completa de ESTRATEGIA_PROPIA.';

/** Cores que pueden evaluarse con velas históricas (BKT-22). */
export const HISTORICAL_CORES: readonly CoreId[] = ['TECNICO', 'INDICADORES'];
/** Velas que se pasan a los cores en cada día (mínimo de INDICADORES: 200). */
export const CORE_HISTORY_SESSIONS = 300;
/** INDICADORES necesita al menos 200 velas (por ejemplo, para una media móvil de 200 sesiones). */
const INDICATORS_MIN_BARS = 200;

/** Contrato candidato de un día, con la prima y la delta calculadas para ese día. */
interface Candidate {
  /** `null` si el contrato es sintético (política `ESTIMATED_ONLY` o día sin historia de opciones). */
  contractSymbol: string | null;
  strike: number;
  expiration: string;
  synthetic: boolean;
  premium: number;
  delta: number;
}

/**
 * Velas del subyacente ya cerradas hasta la sesión `i` (como mucho las últimas 300), en el formato que esperan los
 * cores. Es la forma de darles «solo el pasado»: no reciben ninguna vela posterior al día evaluado.
 */
function closedBars(market: Market, i: number) {
  const from = Math.max(0, i - CORE_HISTORY_SESSIONS + 1);
  const out = [];
  for (const bar of market.dataset.underlying) {
    const k = market.indexOf(bar.date);
    if (k === undefined || k < from || k > i) continue; // fuera de la ventana o posterior al día `i`
    const timestamp = `${bar.date}T00:00:00.000Z`;
    out.push({
      candle: { timestamp, time: dayEpochSeconds(bar.date), open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume },
      closedAt: sessionAsOf(bar.date),
    });
  }
  return out.sort((a, b) => a.candle.time - b.candle.time);
}

/** Evalúa los cores del filtro con datos `<= asOf(D)` (BKT-22, D14). Un fallo de entrada cuenta como `UNAVAILABLE`. */
async function evaluateCores(market: Market, request: BacktestAutoRequest, i: number, cores: readonly CoreId[], strike: number): Promise<CoreResultDTO[]> {
  const date = market.sessions[i]!;
  const asOf = sessionAsOf(date);
  // Los cores se evalúan «como si fuera» el cierre del día `D` (`asOf`), no la fecha actual.
  const identity = { symbol: market.dataset.symbol, strategy: request.strategy, timeframe: '1Day', asOf, evaluatedAt: asOf };
  const bars = closedBars(market, i);
  const results: CoreResultDTO[] = [];
  for (const coreId of cores) {
    try {
      if (coreId === 'TECNICO') {
        // TECNICO analiza soportes y resistencias con las velas; en una CSP también recibe el strike candidato.
        const technicalInput = {
          inputId: deterministicUuid(`TECNICO|${market.dataset.symbol}|${date}|${strike}`),
          currency: 'USD',
          ...(request.strategy === 'CASH_SECURED_PUT' ? { strike } : {}),
          policy: request.technicalPolicy,
          history: {
            availability: 'AVAILABLE',
            reason: null,
            value: {
              seriesId: `${market.dataset.symbol}-1Day-BACKTEST`,
              symbol: market.dataset.symbol,
              timeframe: '1Day',
              source: market.dataset.candlesSource ?? 'ALPACA',
              priceAdjustment: 'RAW',
              historicalRange: { from: bars[0]!.candle.timestamp, to: bars.at(-1)!.closedAt },
              bars,
            },
          },
          quote: { availability: 'AVAILABLE', reason: null, value: { symbol: market.dataset.symbol, source: 'BACKTEST_CLOSE', observedAt: asOf, spot: market.close(i) } },
        };
        results.push(await technicalCore.evaluate({ ...identity, technicalInput } as unknown as CoreEvaluationContext));
      } else if (coreId === 'INDICADORES') {
        // INDICADORES calcula indicadores técnicos (medias, osciladores) sobre las mismas velas cerradas.
        const context = {
          ...identity,
          bars,
          source: market.dataset.candlesSource ?? 'ALPACA',
          seriesSymbol: market.dataset.symbol,
          seriesTimeframe: '1Day',
          priceAdjustment: 'RAW',
          freshnessLimitSeconds: request.indicatorsPolicy.freshnessLimitSeconds,
        };
        results.push(await indicadoresPlugin.evaluate(context as unknown as CoreEvaluationContext));
      }
    } catch {
      // Un core que falla no detiene la simulación: cuenta como UNAVAILABLE con puntuación 0.
      results.push({ coreId, status: 'UNAVAILABLE', score: 0 } as unknown as CoreResultDTO);
    }
  }
  return results;
}

/**
 * Candidatos del día `i` que cumplen las reglas de la estrategia propia (BKT-21):
 *  - delta dentro de la banda (por defecto, de −0.35 a −0.20 en una CSP y de 0.20 a 0.35 en una CC);
 *  - prima neta positiva después de deslizamiento y comisiones (EP-08).
 * Con `view` usa los contratos reales que existían ese día; con `view = null`, un universo sintético.
 */
function candidatesFor(market: Market, request: BacktestAutoRequest, i: number, view: readonly OptionContractInfo[] | null, units: number, diagnostics: BacktestDiagnostics): Candidate[] {
  const date = market.sessions[i]!;
  const close = market.close(i);
  const optionType = optionTypeFor(request.strategy);
  const realizedVol = market.realizedVolAt(i, request.realizedVolSessions);
  const point = (strike: number, expiration: string): OptionPoint => ({ symbol: market.dataset.symbol, optionType, strike, expiration, date, spot: close, riskFreeRate: request.riskFreeRate });
  const out: Candidate[] = [];
  // Calcula prima y delta de un contrato y lo añade a `out` si pasa los filtros.
  const consider = (strike: number, expiration: string, contractSymbol: string | null) => {
    let premium: number | null = null;
    let delta: number | null = null;
    const real = contractSymbol === null ? undefined : market.optionCloseOn(contractSymbol, i);
    if (real !== undefined) {
      // Precio real: la delta sale de su volatilidad implícita.
      premium = real;
      const iv = impliedVolatility(point(strike, expiration), real);
      if (iv === null) { diagnostics.ivFailures += 1; return; }
      delta = estimateDelta(point(strike, expiration), iv);
    } else {
      // Sin precio real: con «solo real» se descarta; si no, prima y delta estimadas con la volatilidad realizada.
      if (request.premiumPolicy === 'REAL_ONLY' || realizedVol === null) return;
      premium = estimatePremium(point(strike, expiration), realizedVol);
      delta = estimateDelta(point(strike, expiration), realizedVol);
    }
    if (premium === null || delta === null) return;
    if (delta < request.deltaMin || delta > request.deltaMax) return; // fuera de la banda de delta (EP-05)
    if ((premium - request.slippagePerShare) * units - request.feePerContract * request.contracts <= 0) return; // EP-08
    out.push({ contractSymbol, strike, expiration, synthetic: contractSymbol === null, premium, delta });
  };
  if (view !== null) {
    // Contratos reales que cotizaron en las 10 sesiones hasta `D` incluida (existían ese día).
    for (const c of view) if (market.hasRecentBar(c.contractSymbol, i)) consider(c.strike, c.expiration, c.contractSymbol);
  } else {
    // Universo sintético: terceros viernes dentro de la banda de DTE y strikes de la malla.
    for (const expiration of thirdFridaysBetween(addDays(date, request.dteMin - 1), addDays(date, request.dteMax))) {
      if (expiration > request.end) continue;
      for (const strike of syntheticStrikes(optionType, close, request.strikeBand)) consider(strike, expiration, null);
    }
  }
  return out;
}

/**
 * Desempate determinista de BKT-21: delta al centro de la banda, strike más OTM, vencimiento más cercano.
 * «Determinista» significa que con los mismos datos siempre se elige el mismo contrato.
 */
function pick(request: BacktestAutoRequest, candidates: readonly Candidate[]): Candidate | null {
  const center = (request.deltaMin + request.deltaMax) / 2;
  const isCall = request.strategy === 'COVERED_CALL';
  let best: Candidate | null = null;
  for (const c of candidates) {
    if (best === null) { best = c; continue; }
    const d = Math.abs(c.delta - center) - Math.abs(best.delta - center);
    if (d < -1e-12) { best = c; continue; }
    if (d > 1e-12) continue;
    const moreOtm = isCall ? c.strike > best.strike : c.strike < best.strike;
    if (moreOtm || (c.strike === best.strike && c.expiration < best.expiration)) best = c;
  }
  return best;
}

/** Opciones de ejecución del modo automático; no cambian el resultado. */
export interface AutomaticRunOptions {
  /**
   * Gancho que el llamador invoca cada `yieldEverySessions` sesiones evaluadas para ceder el control (por ejemplo,
   * al bucle de eventos del servidor) o abortar por plazo lanzando un error. quant-core no usa temporizadores.
   */
  yieldControl?: () => Promise<void>;
  /** Cada cuántas sesiones evaluadas se invoca `yieldControl` (por defecto 10). */
  yieldEverySessions?: number;
}

/**
 * Sesiones de calentamiento del modo automático (BKT-25), compartidas por el motor y el servicio.
 * Es la historia mínima antes del inicio de la ventana: la mayor entre la volatilidad realizada, los 200 de
 * INDICADORES y la ventana de pivotes de TECNICO (solo de los cores que participan).
 */
export function requiredWarmupSessions(input: BacktestAutoRequestInput): number {
  const request = BacktestAutoRequestSchema.parse(input);
  const activeCores = request.confluence.enabled ? HISTORICAL_CORES.filter((core) => request.confluence.cores.includes(core)) : [];
  return Math.max(
    request.realizedVolSessions + 1,
    activeCores.includes('INDICADORES') ? INDICATORS_MIN_BARS : 0,
    activeCores.includes('TECNICO') ? request.technicalPolicy.pivotLeft + request.technicalPolicy.pivotRight + 1 : 0,
  );
}

/**
 * Modo automático simplificado (BKT-19 a BKT-27): una posición a la vez, cada una hasta su vencimiento,
 * reutilizando el motor de posición única (`runPosition`).
 */
export async function runAutomaticBacktest(input: BacktestAutoRequestInput, dataset: HistoricalDataset, options: AutomaticRunOptions = {}): Promise<BacktestAutoResult> {
  const request = BacktestAutoRequestSchema.parse(input);
  const yieldEvery = Math.max(1, options.yieldEverySessions ?? 10);
  const market = new Market(dataset);
  const provider = dataset.provider ?? null;
  const unavailable = (reasonCode: Extract<BacktestAutoResult, { status: 'UNAVAILABLE' }>['reasonCode'], message: string, details: Record<string, unknown> = {}): BacktestAutoResult =>
    ({ status: 'UNAVAILABLE', reasonCode, message, details, provider });

  // Solo TECNICO e INDICADORES pueden evaluarse con datos históricos; los demás cores pedidos se excluyen y se avisa.
  const activeCores = request.confluence.enabled ? HISTORICAL_CORES.filter((core) => request.confluence.cores.includes(core)) : [];
  const excludedCores = request.confluence.enabled ? request.confluence.cores.filter((core) => !HISTORICAL_CORES.includes(core)) : [];
  const warmup = requiredWarmupSessions(request);
  // BKT-29: la cobertura del subyacente precede a las demás causas (BKT-15, BKT-25).
  const coverage = checkUnderlyingCoverage({ underlying: dataset.underlying, start: request.start, warmupSessions: warmup, end: request.end, strictEnd: false, reachLastMonthlyExpiration: true });
  if (coverage) return unavailable(coverage.reasonCode, coverage.message, coverage.details);
  // Primera y última sesión de la ventana.
  const startIdx = market.sessionOnOrAfter(request.start)!;
  const endIdx = market.sessionOnOrBefore(request.end)!;
  if (endIdx < startIdx) return unavailable('DATA_INCOMPLETE', 'No hay velas del subyacente dentro de la ventana.', { start: request.start, end: request.end });

  const optionType = optionTypeFor(request.strategy);
  const units = request.contracts * 100;
  const diagnostics: BacktestDiagnostics = emptyDiagnostics();
  const trades: BacktestAutoTrade[] = [];
  const markers: BacktestMarker[] = [];
  let sessionsEvaluated = 0;
  const flags = { highVolatility: false, holidaySettlement: false };

  // Recorrido de la ventana sesión a sesión. Cuando se abre una operación, `i` salta a su vencimiento (ver el final del bucle).
  for (let i = startIdx; i <= endIdx; i++) {
    sessionsEvaluated += 1;
    // Cede el control cada N sesiones para no bloquear el servidor durante un cálculo largo.
    if (options.yieldControl && sessionsEvaluated % yieldEvery === 0) await options.yieldControl();
    const date = market.sessions[i]!;
    const close = market.close(i);
    const dayVolatility = market.realizedVolAt(i, request.realizedVolSessions);
    if (dayVolatility !== null && dayVolatility > HIGH_VOLATILITY) flags.highVolatility = true;
    let view: OptionContractInfo[] | null = null;
    if (request.premiumPolicy !== 'ESTIMATED_ONLY') {
      // Vista de candidatos antes de los filtros de delta, prima y vela en D (BKT-27, D17).
      view = market.contracts.filter((c) => {
        const dte = daysBetween(date, c.expiration);
        return c.optionType === optionType && isMonthlyExpiration(c.expiration) && dte >= request.dteMin && dte <= request.dteMax
          && c.expiration <= request.end && isOtm(optionType, c.strike, close) && inBand(c.strike, close, request.strikeBand);
      });
      // ¿Alguno de esos contratos cotizó en las 10 sesiones hasta `D` incluida? Si no, ese día no hay historia de opciones.
      const hasHistory = view.some((c) => market.hasRecentBar(c.contractSymbol, i));
      if (hasHistory) {
        diagnostics.firstDateWithOptionHistory ??= date;
      } else {
        diagnostics.daysWithoutOptionHistory += 1;
        if (request.premiumPolicy === 'REAL_ONLY') continue;
        view = null; // universo sintético (BKT-28)
      }
    }
    // Paso 1 y 2: candidatos que cumplen las reglas y elección de uno. Sin candidato, ese día no se entra.
    const chosen = pick(request, candidatesFor(market, request, i, view, units, diagnostics));
    if (!chosen) continue;

    // Paso 3: filtro de cores. Se combinan sus puntuaciones (confluencia) y solo se entra si alcanza el umbral (≥).
    let confluencePct: number | null = null;
    if (activeCores.length > 0) {
      const results = await evaluateCores(market, request, i, activeCores, chosen.strike);
      const weights = Object.fromEntries(activeCores.map((core) => [core, request.confluence.weights[core] ?? 1]));
      confluencePct = calculateConfluenceScore(results, activeCores, weights).confluencePct;
      if (confluencePct < request.confluence.thresholdPct) {
        if (results.some((r) => r.status === 'UNAVAILABLE' || r.status === 'DEGRADED')) diagnostics.daysBlockedByIncompleteCore += 1;
        continue;
      }
    }

    const tradeId = `${market.dataset.symbol}-${date}-${optionType}-${chosen.strike}-${chosen.expiration}`;
    if (activeCores.length > 0) {
      markers.push({ date, time: dayEpochSeconds(date), type: 'SIGNAL_GENERATED', tradeId, text: `Señal · confluencia ${confluencePct!.toFixed(1)} %` });
    }
    // Paso 4: se simula la operación con el mismo motor de la posición única, hasta su vencimiento.
    const outcome = runPosition(market, market.dataset.symbol, {
      tradeId,
      strategy: request.strategy,
      contractSymbol: chosen.contractSymbol,
      optionType,
      strike: chosen.strike,
      expiration: chosen.expiration,
      syntheticContract: chosen.synthetic,
      entryIdx: i,
      contracts: request.contracts,
      premiumPolicy: request.premiumPolicy,
      feePerContract: request.feePerContract,
      assignmentFee: request.assignmentFee,
      slippagePerShare: request.slippagePerShare,
      riskFreeRate: request.riskFreeRate,
      realizedVolSessions: request.realizedVolSessions,
    });
    if (!outcome.ok) return unavailable(outcome.reasonCode, `Una operación no pudo calcularse (${date}): ${outcome.message}`, { ...outcome.details, tradeId, entrySession: date });
    // Se acumulan diagnósticos y avisos de la operación y se añade a la tabla de operaciones.
    diagnostics.ivFailures += outcome.diagnostics.ivFailures;
    diagnostics.staleValuations += outcome.diagnostics.staleValuations;
    diagnostics.daysWithoutData += outcome.diagnostics.daysWithoutData;
    flags.highVolatility ||= outcome.flags.highVolatility;
    flags.holidaySettlement ||= outcome.flags.holidaySettlement;
    const s = outcome.summary;
    trades.push({
      tradeId,
      entryDate: date,
      expiration: chosen.expiration,
      exitSession: s.exitSession,
      strike: chosen.strike,
      contractSymbol: chosen.contractSymbol,
      syntheticContract: chosen.synthetic,
      premiumPerShare: s.premiumPerShare,
      premiumSource: s.premiumSource,
      entryDelta: chosen.delta,
      confluencePct,
      exitReason: s.exitReason,
      outcome: s.outcome,
      totalPnl: s.totalPnl,
      collateral: s.collateral,
      returnOnCollateralPct: s.returnOnCollateralPct,
    });
    markers.push(...outcome.markers);
    i = outcome.finalIdx; // la siguiente evaluación es la sesión posterior al vencimiento (BKT-20-A)
  }

  if (request.premiumPolicy === 'REAL_ONLY' && diagnostics.firstDateWithOptionHistory === null) {
    return unavailable('NO_OPTION_HISTORY', 'Ningún día de la ventana tiene historia de opciones y la política es REAL_ONLY.', { start: request.start, end: request.end });
  }

  // Resumen final: ganadoras, perdedoras, total en USD y rendimiento sobre el mayor capital comprometido.
  const wins = trades.filter((t) => t.outcome === 'WIN').length;
  const losses = trades.filter((t) => t.outcome === 'LOSS').length;
  const totalPnl = trades.reduce((sum, t) => sum + t.totalPnl, 0);
  const maxCollateral = trades.length === 0 ? null : Math.max(...trades.map((t) => t.collateral));
  // Avisos que explican cómo se obtuvo el resultado (cores excluidos, primas estimadas, bandas cambiadas, etc.).
  const limitations: string[] = [...BASE_LIMITATIONS, AUTOMATIC_PARTIAL_POLICY_LIMITATION];
  if (request.confluence.enabled && activeCores.length === 0) {
    limitations.push('El filtro de cores estaba activo pero ninguno de sus cores tiene historia evaluable; las entradas se abrieron solo con las reglas de la estrategia propia.');
  }
  if (excludedCores.length > 0) limitations.push(`Cores sin datos históricos fechados, excluidos del filtro: ${excludedCores.join(', ')}.`);
  if (activeCores.includes('TECNICO')) limitations.push('La puntuación de TECNICO es 0 o 1; con pesos iguales y umbral de 60 %, TECNICO en PASS resulta obligatorio para abrir.');
  if (diagnostics.daysBlockedByIncompleteCore > 0) limitations.push(`${diagnostics.daysBlockedByIncompleteCore} días no alcanzaron el umbral porque algún core quedó UNAVAILABLE o DEGRADED (puntuación 0).`);
  const defaultDelta = DEFAULT_DELTA_BANDS[request.strategy];
  if (request.dteMin !== DEFAULT_DTE_BAND.min || request.dteMax !== DEFAULT_DTE_BAND.max || request.deltaMin !== defaultDelta.min || request.deltaMax !== defaultDelta.max) {
    limitations.push('Se usaron bandas de DTE o delta distintas de las de la estrategia propia (EP-04, EP-05).');
  }
  if (diagnostics.daysWithoutOptionHistory > 0) {
    limitations.push(request.premiumPolicy === 'REAL_ONLY'
      ? `${diagnostics.daysWithoutOptionHistory} sesiones sin historia de opciones no tuvieron candidatos.`
      : `${diagnostics.daysWithoutOptionHistory} sesiones sin historia de opciones usaron el universo sintético con primas estimadas.`);
  }
  if (request.premiumPolicy !== 'REAL_ONLY' && diagnostics.firstDateWithOptionHistory === null && request.premiumPolicy !== 'ESTIMATED_ONLY') {
    limitations.push('Ningún día de la ventana tuvo historia de opciones: todas las operaciones son sintéticas y estimadas.');
  }
  const estimated = trades.filter((t) => t.premiumSource === 'ESTIMATED').length;
  if (estimated > 0) limitations.push(`${estimated} de ${trades.length} operaciones usaron primas estimadas.`);
  if (trades.length > 0) limitations.push('Con una posición a la vez hay pocas operaciones por año; la tasa de acierto es orientativa.');
  limitations.push(...flagLimitations(flags));

  // Marcadores en orden temporal; si coinciden en el día, la señal va antes que la apertura.
  markers.sort((a, b) => a.time - b.time || (a.type === 'SIGNAL_GENERATED' ? -1 : b.type === 'SIGNAL_GENERATED' ? 1 : 0));
  const result: BacktestAutoResult = {
    status: 'OK',
    symbol: market.dataset.symbol,
    strategy: request.strategy,
    appliedParameters: { ...request, activeCores, excludedCores, coreHistorySessions: CORE_HISTORY_SESSIONS, warmupSessions: warmup, model: 'BLACK_SCHOLES_EUROPEAN', asOfRule: '16:00 America/New_York', strategyRules: AUTOMATIC_STRATEGY_RULES },
    candles: toCandles(market, startIdx, endIdx),
    candlesSource: dataset.candlesSource ?? 'ALPACA',
    markers,
    provider,
    stockFeed: dataset.stockFeed ?? null,
    limitations,
    diagnostics,
    trades,
    summary: {
      trades: trades.length,
      wins,
      losses,
      neutral: trades.length - wins - losses,
      winRatePct: trades.length === 0 ? null : (wins / trades.length) * 100,
      totalPnl,
      maxCollateral,
      totalReturnPct: maxCollateral === null ? null : (totalPnl / maxCollateral) * 100,
      estimatedPremiumTrades: estimated,
      sessionsEvaluated,
    },
  };
  return BacktestAutoResultSchema.parse(result);
}
