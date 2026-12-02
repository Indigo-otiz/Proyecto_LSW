/**
 * Simulación de una posición única: el corazón del backtesting.
 *
 * Una posición es la venta de una opción en una fecha pasada:
 *  - Cash-Secured Put (CSP): se vende una PUT y se reserva el efectivo para comprar 100 acciones por contrato al
 *    strike si te asignan. Ganas la prima; pierdes si el precio cae por debajo del strike menos la prima.
 *  - Covered Call (CC): se compran 100 acciones por contrato y se vende una CALL sobre ellas. Ganas la prima y la
 *    subida hasta el strike; por encima del strike te asignan y entregas las acciones. Pierdes si la acción cae más
 *    que la prima cobrada.
 *
 * `runPosition` avanza día a día desde la entrada hasta una de estas salidas:
 *  - EXPIRED: al vencimiento la opción quedó fuera del dinero y expira sin valor (te quedas toda la prima).
 *  - ASSIGNED: al vencimiento quedó dentro del dinero y te asignan (pagas el valor intrínseco).
 *  - TAKE_PROFIT: la opción se abarató lo suficiente y se recompra antes para asegurar la ganancia.
 *  - EXIT_DATE: el usuario pidió cerrar en una fecha concreta.
 * Cada día solo usa datos de `Market` recortados a ese día, así que nunca mira el futuro.
 */
import {
  BacktestRequestSchema,
  BacktestResultSchema,
  pickBacktestReason,
  type BacktestDailyRow,
  type BacktestDiagnostics,
  type BacktestExitReason,
  type BacktestMarker,
  type BacktestMarkerType,
  type BacktestOutcome,
  type BacktestReasonCode,
  type BacktestRequestInput,
  type BacktestResult,
  type BacktestSummary,
  type Candle,
  type PremiumPolicy,
  type PriceSource,
} from '@sixseven/contracts';
import { addDays, dayEpochSeconds, daysBetween, isThirdFriday, sessionAsOf } from './calendar.js';
import { Market, inBand, isOtm, onSyntheticGrid, optionTypeFor, type HistoricalDataset, type OptionContractInfo } from './market.js';
import { checkUnderlyingCoverage, reachesDate } from './coverage.js';
import { estimateDelta, estimatePremium, impliedVolatility, intrinsicValue, type OptionPoint } from './pricing.js';

/** Horizonte de la lista de entrada y de `/run` (BKT-05, BKT-01-D): vencimientos hasta 120 días después de la entrada. */
export const ENTRY_HORIZON_DAYS = 120;
/** Tolerancia para comparar números con decimales (evita que 0.0000000001 cuente como ganancia). */
const EPS = 1e-9;

/** Limitaciones del modelo que se muestran siempre junto al resultado, para no presentarlo como exacto. */
export const BASE_LIMITATIONS = [
  'Las opciones listadas son americanas; se valoran con el modelo europeo y no se modela la asignación anticipada.',
  'El cierre diario no es un precio ejecutable; el deslizamiento configurado aproxima el diferencial compra-venta.',
  'No se modelan dividendos; una Covered Call sobre acciones con dividendo puede sobreestimar el resultado.',
  'Simular símbolos que existen hoy introduce sesgo de supervivencia.',
  // [BKT-36] Regla de existencia (D2): sin negociación reciente un contrato listado no entra en la simulación.
  'Con historia de opciones, un contrato solo se considera existente en la fecha si cotizó en las 10 sesiones previas, incluida esa fecha; los contratos listados sin negociación quedan excluidos.',
] as const;

/** Parámetros de costos y del modelo que comparten la posición única y cada operación del modo automático. */
export interface PositionCosts {
  /** Número de contratos; cada contrato son 100 acciones. */
  contracts: number;
  /** De dónde sale el precio de la opción: solo real, real o estimado, o solo estimado. */
  premiumPolicy: PremiumPolicy;
  /** Comisión por contrato al abrir y al recomprar. */
  feePerContract: number;
  /** Comisión fija si te asignan al vencimiento. */
  assignmentFee: number;
  /** Deslizamiento por acción: el cierre no es un precio ejecutable, así que se cobra algo menos y se recompra algo más caro. */
  slippagePerShare: number;
  /** Tasa libre de riesgo anual para Black-Scholes. */
  riskFreeRate: number;
  /** Sesiones para la volatilidad realizada (la que estima primas sin precio real). */
  realizedVolSessions: number;
}

/** Posición ya elegida: qué contrato, desde qué sesión y con qué reglas de salida. */
export interface PositionSpec extends PositionCosts {
  tradeId: string;
  strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL';
  contractSymbol: string | null;
  optionType: 'CALL' | 'PUT';
  strike: number;
  expiration: string;
  /** `true` si el contrato es inventado (sin historia de opciones); sus precios siempre son estimados. */
  syntheticContract: boolean;
  /** Índice de la sesión de entrada en `Market`. */
  entryIdx: number;
  /** Fecha opcional de cierre anticipado (recompra ese día). */
  exitDate?: string;
  /**
   * Objetivo de ganancia opcional: fracción de la prima cobrada que se quiere capturar. Por ejemplo, 0.8 = recomprar
   * cuando la recompra (con deslizamiento) cueste el 20 % o menos de la prima cobrada.
   */
  takeProfit?: number;
}

/** Contadores de calidad de datos que se informan con el resultado. */
export interface PositionDiagnostics {
  /** Días en que no se pudo despejar la volatilidad implícita del precio real. */
  ivFailures: number;
  /** Días valorados con el último precio real conocido (desfasado), con `REAL_ONLY`. */
  staleValuations: number;
  /** Días sin vela del contrato con `REAL_ONLY` (valorados con el último precio real); los días estimados no cuentan aquí. */
  daysWithoutData: number;
}

export interface PositionFlags {
  /** Volatilidad de entrada superior al 80 %: la banda de ±30 % puede excluir candidatos (D18). */
  highVolatility: boolean;
  /** El vencimiento no fue sesión (festivo): se liquidó con el último cierre anterior (D8). */
  holidaySettlement: boolean;
}

/** Volatilidad a partir de la cual la banda de strikes puede dejar fuera candidatos con delta en banda (D18). */
export const HIGH_VOLATILITY = 0.8;

/** Resultado de `runPosition`: o la simulación completa (`ok: true`) o la causa por la que no se pudo calcular. */
export type PositionOutcome =
  | {
      ok: true;
      summary: BacktestSummary;
      daily: BacktestDailyRow[];
      markers: BacktestMarker[];
      finalIdx: number;
      diagnostics: PositionDiagnostics;
      /** Avisos para `limitations` (D8, D18). */
      flags: PositionFlags;
    }
  | { ok: false; reasonCode: BacktestReasonCode; message: string; details: Record<string, unknown> };

/** Atajo para devolver un fallo con su causa (por ejemplo, `DATA_INCOMPLETE`). */
const fail = (reasonCode: BacktestReasonCode, message: string, details: Record<string, unknown> = {}): PositionOutcome => ({ ok: false, reasonCode, message, details });

/** Clasifica el resultado total: ganó, perdió o quedó en cero. */
function outcomeOf(pnl: number): BacktestOutcome {
  return pnl > EPS ? 'WIN' : pnl < -EPS ? 'LOSS' : 'NEUTRAL';
}

/** Tipo de marcador de la gráfica según el motivo de salida. */
function markerType(reason: BacktestExitReason): BacktestMarkerType {
  if (reason === 'EXPIRED') return 'POSITION_EXPIRED';
  if (reason === 'ASSIGNED') return 'POSITION_ASSIGNED';
  return 'POSITION_CLOSED';
}

/**
 * Simula una posición ya elegida desde `entryIdx` hasta su salida (BKT-06 a BKT-13).
 * Cada valor del día `D` usa solo datos con cierre `<= asOf(D)`.
 */
export function runPosition(market: Market, symbol: string, spec: PositionSpec): PositionOutcome {
  const units = spec.contracts * 100; // acciones cubiertas: 100 por contrato
  const entryIdx = spec.entryIdx;
  // Sesión de liquidación: el vencimiento, o la última sesión anterior si ese día fue festivo.
  const settlementIdx = market.sessionOnOrBefore(spec.expiration);
  if (settlementIdx === undefined || settlementIdx <= entryIdx) {
    return fail('DATA_INCOMPLETE', 'No hay sesiones del subyacente entre la entrada y el vencimiento.', { expiration: spec.expiration });
  }
  const lastSession = market.sessions[market.sessions.length - 1]!;
  // BKT-01-C: solo se liquida un vencimiento ya concluido; sin velas hasta el vencimiento no hay liquidación posible.
  // Un vencimiento en festivo con velas hasta el día anterior sí se liquida con ese cierre (D8).
  if (!reachesDate(lastSession, spec.expiration)) {
    return fail('DATA_INCOMPLETE', 'Las velas del subyacente terminan antes del vencimiento.', { lastSession, expiration: spec.expiration });
  }
  // Última sesión que se recorre: el vencimiento o, si se pidió, la fecha de cierre anticipado.
  let exitIdx = settlementIdx;
  if (spec.exitDate !== undefined) {
    const candidate = market.sessionOnOrBefore(spec.exitDate);
    // La salida no puede quedar después de la fecha pedida: si no hay sesión entre la entrada y esa fecha, no se simula.
    if (candidate === undefined || candidate <= entryIdx) {
      return fail('DATA_INCOMPLETE', 'No hay ninguna sesión entre la entrada y la fecha de cierre anticipado.', { entrySession: market.sessions[entryIdx], exitDate: spec.exitDate });
    }
    exitIdx = Math.min(settlementIdx, candidate);
  }
  const gap = market.findGap(entryIdx, exitIdx);
  if (gap) return fail('DATA_INCOMPLETE', 'Hay un hueco de más de 5 días naturales en las velas del subyacente.', gap);

  // Datos de la opción en la sesión `i`, para valorarla con Black-Scholes.
  const point = (i: number): OptionPoint => ({
    symbol,
    optionType: spec.optionType,
    strike: spec.strike,
    expiration: spec.expiration,
    date: market.sessions[i]!,
    spot: market.close(i),
    riskFreeRate: spec.riskFreeRate,
  });
  const diagnostics: PositionDiagnostics = { ivFailures: 0, staleValuations: 0, daysWithoutData: 0 };
  // Precio real del contrato en la sesión `i`. Nunca hay precio real si el contrato es sintético o si se pidió
  // simular solo con primas estimadas.
  const realBar = (i: number): number | undefined =>
    spec.syntheticContract || spec.contractSymbol === null || spec.premiumPolicy === 'ESTIMATED_ONLY' ? undefined : market.optionCloseOn(spec.contractSymbol, i);

  // Prima de entrada y su procedencia (BKT-06, BKT-07).
  let premium: number;
  let premiumSource: PriceSource;
  let entryDelta: number | null = null;
  let entryDeltaReason: string | null = null;
  let lastImpliedVol: number | null = null;
  let lastRealPrice: number | null = null;
  let entryVolatility: number | null = null;
  const entryReal = realBar(entryIdx);
  if (entryReal !== undefined) {
    // Caso 1: hay precio real ese día. Esa es la prima cobrada; su volatilidad implícita da la delta y sirve para
    // valorar después los días en que el contrato no cotice.
    premium = entryReal;
    premiumSource = 'REAL';
    lastRealPrice = entryReal;
    lastImpliedVol = impliedVolatility(point(entryIdx), entryReal);
    if (lastImpliedVol === null) {
      diagnostics.ivFailures += 1;
      entryDeltaReason = 'IMPLIED_VOLATILITY_NO_SOLUTION';
    } else {
      entryDelta = estimateDelta(point(entryIdx), lastImpliedVol);
      entryVolatility = lastImpliedVol;
    }
  } else {
    // Caso 2: no hay precio real. Con «solo real» no se simula; si no, la prima se estima con Black-Scholes
    // usando la volatilidad realizada del subyacente hasta la entrada.
    if (spec.premiumPolicy === 'REAL_ONLY') return fail('NO_REAL_PREMIUM', 'El contrato no tiene precio real en la sesión de entrada.', { entrySession: market.sessions[entryIdx] });
    const volatility = market.realizedVolAt(entryIdx, spec.realizedVolSessions);
    const estimated = volatility === null ? null : estimatePremium(point(entryIdx), volatility);
    if (volatility === null || estimated === null) return fail('DATA_INCOMPLETE', 'No hay historia suficiente para estimar la prima de entrada.', { entrySession: market.sessions[entryIdx] });
    premium = estimated;
    premiumSource = 'ESTIMATED';
    entryDelta = estimateDelta(point(entryIdx), volatility);
    entryVolatility = volatility;
    if (entryDelta === null) entryDeltaReason = 'DELTA_UNAVAILABLE';
  }

  // Dinero de la entrada:
  const credited = Math.max(0, premium - spec.slippagePerShare); // prima por acción realmente cobrada (menos deslizamiento)
  const openFee = spec.feePerContract * spec.contracts; // comisión de apertura
  const grossPremium = credited * units; // prima total cobrada
  const netPremium = grossPremium - openFee; // lo que queda tras la comisión
  // En una Covered Call se compran las acciones al cierre del día de entrada; en una CSP no hay acciones.
  const purchase = spec.strategy === 'COVERED_CALL' ? market.close(entryIdx) : null;
  // Capital comprometido (base del rendimiento): las acciones compradas (CC) o el efectivo reservado al strike (CSP).
  const collateral = spec.strategy === 'COVERED_CALL' ? purchase! * units : spec.strike * units;

  // Serie diaria para la gráfica y la tabla: una fila por sesión con el valor de la opción y la ganancia acumulada.
  const daily: BacktestDailyRow[] = [];
  const record = (i: number, value: number, source: PriceSource, stale: boolean, optionPnl: number, stockPnl: number) => {
    daily.push({
      date: market.sessions[i]!,
      asOf: sessionAsOf(market.sessions[i]!),
      underlyingClose: market.close(i),
      optionValue: value,
      optionValueSource: source,
      stale,
      optionPnl,
      stockPnl,
      totalPnl: optionPnl + stockPnl,
    });
  };
  // Ganancia o pérdida de las acciones (solo CC): cuánto subieron o bajaron desde la compra.
  const stockPnlAt = (i: number) => (purchase === null ? 0 : (market.close(i) - purchase) * units);
  // Fila del día de entrada: la opción se valora a la prima de mercado; la diferencia es −(comisión de apertura + deslizamiento).
  record(entryIdx, premium, premiumSource, false, netPremium - premium * units, stockPnlAt(entryIdx));

  let exitReason: BacktestExitReason | null = null;
  let finalIdx = exitIdx;
  let buybackCost: number | null = null;
  let closingFee = 0;
  let optionPnl = 0;

  // Recorrido día a día desde la sesión siguiente a la entrada hasta la salida.
  for (let i = entryIdx + 1; i <= exitIdx; i++) {
    const close = market.close(i);
    const isSettlement = i === settlementIdx;
    if (isSettlement) {
      // Día de vencimiento: la opción vale su valor intrínseco.
      //  - Si es 0, expira sin valor y te quedas toda la prima (EXPIRED).
      //  - Si es mayor que 0, te asignan: pagas ese valor por acción (ASSIGNED). En una CSP compras al strike
      //    acciones que valen menos; en una CC entregas al strike acciones que valen más.
      const intrinsic = intrinsicValue(spec.optionType, close, spec.strike);
      const itm = intrinsic > EPS;
      exitReason = itm ? 'ASSIGNED' : 'EXPIRED';
      closingFee = itm ? spec.assignmentFee : 0;
      optionPnl = netPremium - intrinsic * units - closingFee;
      // S6: la procedencia de la fila de liquidación sigue la de la serie del contrato.
      record(i, intrinsic, realBar(i) !== undefined ? 'REAL' : premiumSource, false, optionPnl, stockPnlAt(i));
      finalIdx = i;
      break;
    }
    // Valoración diaria (BKT-08): cuánto vale la opción ese día (sin deslizamiento ni comisión de cierre).
    let value: number;
    let source: PriceSource;
    let stale = false;
    const real = realBar(i);
    if (real !== undefined) {
      // Hay precio real: se usa y se actualiza la volatilidad implícita para los días siguientes sin precio.
      value = real;
      source = 'REAL';
      lastRealPrice = real;
      const iv = impliedVolatility(point(i), real);
      if (iv === null) diagnostics.ivFailures += 1;
      else lastImpliedVol = iv;
    } else if (spec.premiumPolicy === 'REAL_ONLY' && !spec.syntheticContract) {
      // «Solo real» y el contrato no cotizó: se repite el último precio real, marcado como desfasado (`stale`).
      value = lastRealPrice ?? premium;
      source = 'REAL';
      stale = true;
      diagnostics.staleValuations += 1;
      diagnostics.daysWithoutData += 1;
    } else {
      // Sin precio real: se estima con Black-Scholes. Si el contrato tuvo precio real antes, se usa su última
      // volatilidad implícita (refleja el mercado); si no, la volatilidad realizada del subyacente hasta ese día.
      const volatility = spec.syntheticContract || spec.premiumPolicy === 'ESTIMATED_ONLY' ? market.realizedVolAt(i, spec.realizedVolSessions) : lastImpliedVol ?? market.realizedVolAt(i, spec.realizedVolSessions);
      const estimated = volatility === null ? null : estimatePremium(point(i), volatility);
      if (estimated === null) return fail('DATA_INCOMPLETE', 'No se pudo valorar la opción en una sesión intermedia.', { session: market.sessions[i] });
      value = estimated;
      source = 'ESTIMATED';
    }
    const buyback = value + spec.slippagePerShare; // precio de recompra por acción, con deslizamiento
    // BKT-09: el objetivo se mide sobre la prima cobrada (después del deslizamiento).
    const canTakeProfit = spec.takeProfit !== undefined && !stale && buyback <= (1 - spec.takeProfit) * credited + EPS;
    const isExitDate = i === exitIdx && spec.exitDate !== undefined;
    if (canTakeProfit || isExitDate) {
      // Cierre antes del vencimiento: se recompra la opción. Ganancia = prima neta − recompra − comisión.
      exitReason = canTakeProfit ? 'TAKE_PROFIT' : 'EXIT_DATE';
      buybackCost = buyback * units;
      closingFee = spec.feePerContract * spec.contracts;
      optionPnl = netPremium - buybackCost - closingFee;
      record(i, value, source, stale, optionPnl, stockPnlAt(i));
      finalIdx = i;
      break;
    }
    // Día intermedio sin salida: ganancia «a mercado» (prima neta − valor actual de la opción), sin contar el
    // deslizamiento ni la comisión que tendría una recompra real.
    record(i, value, source, stale, netPremium - value * units, stockPnlAt(i));
  }
  if (exitReason === null) return fail('DATA_INCOMPLETE', 'La posición no llegó a una salida dentro de las velas recibidas.', {});

  // Resultado final = resultado de la opción + resultado de las acciones (este último solo existe en CC).
  const stockPnl = stockPnlAt(finalIdx);
  const totalPnl = optionPnl + stockPnl;
  const entryDate = market.sessions[entryIdx]!;
  const exitDate = market.sessions[finalIdx]!;
  const calendarDays = Math.max(1, daysBetween(entryDate, exitDate));
  const roc = (totalPnl / collateral) * 100; // rendimiento sobre el capital comprometido, en %
  const totals = daily.map((row) => row.totalPnl);
  const summary: BacktestSummary = {
    entrySession: entryDate,
    exitSession: exitDate,
    exitReason,
    outcome: outcomeOf(totalPnl),
    premiumPerShare: premium,
    premiumSource,
    grossPremium,
    netPremium,
    buybackCost,
    fees: openFee + closingFee,
    optionPnl,
    stockPnl,
    totalPnl,
    // Comparación en CC: cuánto habrías ganado solo manteniendo las acciones, sin vender la CALL.
    holdOnlyPnl: purchase === null ? null : stockPnl,
    // Punto de equilibrio: precio de compra (CC) o strike (CSP) menos la prima neta por acción.
    breakEven: (purchase ?? spec.strike) - netPremium / units,
    effectiveCostPerShare: spec.strategy === 'CASH_SECURED_PUT' && exitReason === 'ASSIGNED' ? spec.strike - netPremium / units : purchase,
    collateral,
    calendarDays,
    returnOnCollateralPct: Number.isFinite(roc) ? roc : null,
    annualizedReturnPct: Number.isFinite(roc) ? (roc * 365) / calendarDays : null, // rendimiento llevado a un año
    worstPnl: Math.min(...totals),
    bestPnl: Math.max(...totals),
    entryDelta,
    entryDeltaReason,
  };
  const label = `${spec.optionType === 'PUT' ? 'PUT' : 'CALL'} ${spec.strike}`;
  // Marcadores de la gráfica: la venta de la opción y la salida, con el resultado en USD.
  const markers: BacktestMarker[] = [
    { date: entryDate, time: dayEpochSeconds(entryDate), type: 'POSITION_OPENED', tradeId: spec.tradeId, text: `Venta ${label} · prima ${premium.toFixed(2)}` },
    { date: exitDate, time: dayEpochSeconds(exitDate), type: markerType(exitReason), tradeId: spec.tradeId, text: `${exitReason} · ${totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(2)} USD` },
  ];
  const flags: PositionFlags = {
    highVolatility: entryVolatility !== null && entryVolatility > HIGH_VOLATILITY,
    holidaySettlement: exitReason !== 'TAKE_PROFIT' && exitReason !== 'EXIT_DATE' && exitDate !== spec.expiration,
  };
  return { ok: true, summary, daily, markers, finalIdx, diagnostics, flags };
}

/**
 * Contratos de la vista de entrada de un día (BKT-05): tipo, horizonte, OTM y banda.
 * Filtra el universo descargado con el cierre de ese mismo día, así que el resultado no depende de días futuros.
 */
export function entryView(market: Market, optionType: 'CALL' | 'PUT', i: number, band: number, horizonDays = ENTRY_HORIZON_DAYS): OptionContractInfo[] {
  const date = market.sessions[i]!;
  const close = market.close(i);
  const until = addDays(date, horizonDays);
  return market.contracts.filter(
    (c) => c.optionType === optionType && c.expiration > date && c.expiration <= until && isOtm(optionType, c.strike, close) && inBand(c.strike, close, band),
  );
}

/** ¿Tiene la sesión `i` historia de opciones sobre la vista dada? (BKT-27). */
export function viewHasHistory(market: Market, view: readonly OptionContractInfo[], i: number): boolean {
  return view.some((c) => market.hasRecentBar(c.contractSymbol, i));
}

/** Velas del subyacente entre las sesiones `from` y `to`, en el formato de la gráfica del frontend. */
export function toCandles(market: Market, from: number, to: number): Candle[] {
  const out: Candle[] = [];
  for (const bar of market.dataset.underlying) {
    const i = market.indexOf(bar.date);
    if (i === undefined || i < from || i > to) continue;
    out.push({ timestamp: `${bar.date}T00:00:00.000Z`, time: dayEpochSeconds(bar.date), open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Avisos de D8 y D18 para `limitations`. */
export function flagLimitations(flags: PositionFlags): string[] {
  const out: string[] = [];
  if (flags.highVolatility) out.push('Volatilidad superior al 80 %: la banda de ±30 % del cierre puede excluir strikes con delta dentro de la banda.');
  if (flags.holidaySettlement) out.push('El vencimiento no fue sesión de mercado (festivo): se liquidó con el último cierre anterior.');
  return out;
}

/** Diagnósticos en cero, para rellenar los campos que una ejecución no usa. */
export function emptyDiagnostics(): BacktestDiagnostics {
  return { ivFailures: 0, daysWithoutData: 0, daysWithoutOptionHistory: 0, firstDateWithOptionHistory: null, daysBlockedByIncompleteCore: 0, staleValuations: 0 };
}

const unavailable = (reasonCode: BacktestReasonCode, message: string, details: Record<string, unknown>, provider: string | null): BacktestResult => ({
  status: 'UNAVAILABLE',
  reasonCode,
  message,
  details,
  provider,
});

/**
 * Simulación de una posición única elegida por el usuario (BKT-01 a BKT-18, BKT-27-F, BKT-29).
 * Recibe todo el dataset y decide cada día con datos recortados a ese día.
 *
 * Pasos:
 *  1. Comprueba que las velas cubren el periodo (`checkUnderlyingCoverage`).
 *  2. Comprueba que el contrato pedido existía ese día (real, o sintético si no hay historia de opciones).
 *  3. Si algo falla, responde `UNAVAILABLE` con una sola causa, según el orden de prioridad de BKT-29.
 *  4. Si todo está bien, simula con `runPosition` y arma el resultado con velas, marcadores y limitaciones.
 */
export function simulateHistoricalPosition(input: BacktestRequestInput, dataset: HistoricalDataset): BacktestResult {
  const request = BacktestRequestSchema.parse(input);
  const market = new Market(dataset);
  const provider = dataset.provider ?? null;
  // BKT-29: la cobertura del subyacente (calentamiento, huecos y llegada al vencimiento) precede a las demás causas.
  const coverage = checkUnderlyingCoverage({ underlying: dataset.underlying, start: request.entryDate, warmupSessions: request.realizedVolSessions + 1, end: request.expiration, strictEnd: true, gapEnd: request.exitDate ?? request.expiration });
  if (coverage) return unavailable(coverage.reasonCode, coverage.message, coverage.details, provider);
  // Si la fecha de entrada no tuvo mercado, se entra en la siguiente sesión.
  const entryIdx = market.sessionOnOrAfter(request.entryDate)!;

  const entryDate = market.sessions[entryIdx]!;
  const close = market.close(entryIdx);
  const optionType = optionTypeFor(request.strategy);
  const withinHorizon = request.expiration > entryDate && request.expiration <= addDays(entryDate, ENTRY_HORIZON_DAYS);
  // Se acumulan todas las causas detectadas y al final se informa solo la de mayor prioridad (BKT-29).
  const reasons: BacktestReasonCode[] = [];
  let synthetic = request.premiumPolicy === 'ESTIMATED_ONLY';
  let contract: OptionContractInfo | undefined;

  if (!synthetic) {
    // ¿Había opciones con precio en las 10 sesiones hasta la entrada incluida? Si no, con «real o estimada» se pasa a contratos sintéticos.
    const hasHistory = viewHasHistory(market, entryView(market, optionType, entryIdx, request.strikeBand), entryIdx);
    if (!hasHistory) {
      if (request.premiumPolicy === 'REAL_ONLY') reasons.push('NO_OPTION_HISTORY');
      else synthetic = true;
    }
    if (!synthetic) {
      // El contrato pedido debe estar listado, dentro del horizonte y la banda, y haber cotizado en las 10 sesiones hasta la entrada incluida.
      contract = market.contracts.find((c) => c.optionType === optionType && c.expiration === request.expiration && Math.abs(c.strike - request.strike) < 1e-9);
      const available = contract !== undefined && withinHorizon && inBand(request.strike, close, request.strikeBand) && market.hasRecentBar(contract.contractSymbol, entryIdx);
      if (!available) reasons.push('CONTRACT_NOT_AVAILABLE');
      else if (request.premiumPolicy === 'REAL_ONLY' && market.optionCloseOn(contract!.contractSymbol, entryIdx) === undefined) reasons.push('NO_REAL_PREMIUM');
    }
  }
  // Un contrato sintético solo es válido si vence en tercer viernes y su strike está en la malla de ese día.
  if (synthetic && !(withinHorizon && isThirdFriday(request.expiration) && onSyntheticGrid(request.strike, close, request.strikeBand))) {
    reasons.push('CONTRACT_NOT_AVAILABLE');
  }
  const reason = pickBacktestReason(reasons);
  if (reason) {
    const messages: Record<string, string> = {
      NO_OPTION_HISTORY: 'La fecha de entrada no tiene historia de opciones y la política es REAL_ONLY.',
      CONTRACT_NOT_AVAILABLE: 'El contrato pedido no estaba disponible en la fecha de entrada.',
      NO_REAL_PREMIUM: 'El contrato no tiene precio real en la sesión de entrada.',
    };
    return unavailable(reason, messages[reason] ?? reason, { entrySession: entryDate, expiration: request.expiration, strike: request.strike }, provider);
  }

  // Identificador legible y estable de la operación, por ejemplo `AAPL-2025-03-10-PUT-215-2025-04-17`.
  const tradeId = `${dataset.symbol}-${entryDate}-${optionType}-${request.strike}-${request.expiration}`;
  const outcome = runPosition(market, dataset.symbol, {
    tradeId,
    strategy: request.strategy,
    contractSymbol: contract?.contractSymbol ?? null,
    optionType,
    strike: request.strike,
    expiration: request.expiration,
    syntheticContract: synthetic,
    entryIdx,
    ...(request.exitDate !== undefined ? { exitDate: request.exitDate } : {}),
    ...(request.takeProfit !== undefined ? { takeProfit: request.takeProfit } : {}),
    contracts: request.contracts,
    premiumPolicy: request.premiumPolicy,
    feePerContract: request.feePerContract,
    assignmentFee: request.assignmentFee,
    slippagePerShare: request.slippagePerShare,
    riskFreeRate: request.riskFreeRate,
    realizedVolSessions: request.realizedVolSessions,
  });
  if (!outcome.ok) return unavailable(outcome.reasonCode, outcome.message, outcome.details, provider);

  // Avisos que acompañan al resultado según cómo se calculó.
  const limitations: string[] = [...BASE_LIMITATIONS];
  if (synthetic) limitations.push('Contrato sintético: vencimiento en tercer viernes y strike de la malla; todos sus precios son estimados.');
  if (outcome.summary.premiumSource === 'ESTIMATED' || outcome.daily.some((row) => row.optionValueSource === 'ESTIMATED')) {
    limitations.push('Hay precios de opción estimados con Black-Scholes; con volatilidad realizada suelen quedar por debajo de la prima de mercado.');
  }
  if (outcome.diagnostics.staleValuations > 0) limitations.push('Con REAL_ONLY, los días sin vela del contrato se valoran con el último precio real (desfasado).');
  limitations.push(...flagLimitations(outcome.flags));

  const result: BacktestResult = {
    status: 'OK',
    symbol: dataset.symbol,
    strategy: request.strategy,
    appliedParameters: { ...request, entrySession: entryDate, model: 'BLACK_SCHOLES_EUROPEAN', asOfRule: '16:00 America/New_York' },
    // La gráfica muestra 20 sesiones antes de la entrada y 10 después de la salida, para dar contexto.
    candles: toCandles(market, Math.max(0, entryIdx - 20), Math.min(market.sessions.length - 1, outcome.finalIdx + 10)),
    candlesSource: dataset.candlesSource ?? 'ALPACA',
    markers: outcome.markers,
    provider,
    stockFeed: dataset.stockFeed ?? null,
    limitations,
    diagnostics: { ...emptyDiagnostics(), ...outcome.diagnostics },
    contract: { contractSymbol: contract?.contractSymbol ?? null, optionType, expiration: request.expiration, strike: request.strike, syntheticContract: synthetic },
    levels: { strike: request.strike, breakEven: outcome.summary.breakEven },
    summary: outcome.summary,
    daily: outcome.daily,
  };
  // Se valida el resultado con el esquema compartido antes de devolverlo.
  return BacktestResultSchema.parse(result);
}
