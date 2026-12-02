import { CoreResultDTOSchema, type CoreEvidence, type CoreEvidenceOutcome, type CoreResultDTO } from '@sixseven/contracts';
import { calculateAdx } from './adx.js';
import { calculateBollinger } from './bollinger.js';
import { consolidateIndicators, type IndicatorMetrics, type IndicatorVote } from './confluence.js';
import { parseIndicadoresInput, selectClosedCandles } from './input.js';
import { calculateMacd } from './macd.js';
import { calculateEmaTrend } from './movingAverages.js';
import {
  changedIndicadoresParameters, INDICADORES_DEFAULT_PARAMETERS, INDICADORES_PARAMETER_KEYS, requiredIndicadoresBars,
} from './parameters.js';
import { calculateRsi } from './rsi.js';

export const INDICADORES_VERSION = 'indicadores/1';

function last<T>(series: readonly T[]): T | null {
  return series.at(-1) ?? null;
}

/** El contrato permite número o texto: representar ausencia explícita, nunca NaN. */
function evidence(metric: string, value: number | string | null, threshold: number | string,
  interpretation: string, outcome?: CoreEvidenceOutcome): CoreEvidence {
  return {
    metric,
    observedValue: value === null || (typeof value === 'number' && !Number.isFinite(value))
      ? 'NO_DISPONIBLE' : value,
    thresholdValue: threshold,
    interpretation,
    ...(outcome !== undefined ? { outcome } : {}),
  };
}

function voteOutcome(vote: IndicatorVote): CoreEvidenceOutcome {
  if (vote === 1) return 'PASS';
  if (vote === 0) return 'FAIL';
  if (vote === 0.5) return 'NOT_APPLICABLE';
  return 'UNAVAILABLE';
}

/** Evaluación pura: entrada validada, cálculos existentes y salida Zod, sin activar plugins. */
export function evaluateIndicadores(context: unknown): CoreResultDTO {
  const input = parseIndicadoresInput(context);
  const bars = selectClosedCandles(input);
  const candles = bars.map((bar) => bar.candle);
  const closes = candles.map((candle) => candle.close);
  // Parámetros efectivos [IND-15]; sin declararlos coinciden con D05 y el resultado es idéntico al anterior.
  const p = input.parameters ?? INDICADORES_DEFAULT_PARAMETERS;
  const changed = changedIndicadoresParameters(p);
  const minBars = requiredIndicadoresBars(p);
  /** Con periodos distintos de D05, la interpretación nombra el periodo efectivo; con D05 el texto no cambia. */
  const periodNote = (text: string, value: number, fallback: number) =>
    value === fallback ? text : `${text} Periodo efectivo: ${value}.`;
  const rsi = calculateRsi(closes, p.rsiPeriod);
  const ema = calculateEmaTrend(closes, p.emaShort, p.emaMedium, p.emaLong);
  const macd = calculateMacd(closes, p.macdFast, p.macdSlow, p.macdSignal);
  const adx = calculateAdx(candles, p.adxPeriod);
  const bollinger = calculateBollinger(closes, p.bollingerPeriod, p.bollingerMultiplier);
  const metrics: IndicatorMetrics = {
    close: last(closes), rsi: last(rsi), macdHistogram: last(macd.histogram),
    ema20: last(ema.short), ema50: last(ema.medium), ema200: last(ema.long),
    adx: last(adx.adx), bollingerUpper: last(bollinger.upper), bollingerLower: last(bollinger.lower),
  };
  const decision = consolidateIndicators(input.strategy, metrics, p);
  const lastClosedAt = bars.at(-1)?.closedAt ?? null;
  const freshnessSeconds = Math.max(0,
    (Date.parse(input.evaluatedAt) - Date.parse(lastClosedAt ?? input.asOf)) / 1000);
  const complete = bars.length >= minBars && decision.status !== 'UNAVAILABLE';
  const fresh = freshnessSeconds <= input.freshnessLimitSeconds;
  const status = !complete ? 'UNAVAILABLE' : !fresh ? 'DEGRADED' : decision.status;
  const usable = complete && fresh;
  const score = usable ? decision.score : 0;
  const confidence = usable ? 1 : 0;
  const signal = status === 'PASS' ? 'SELL' : status === 'FAIL' ? 'HOLD' : 'NONE';
  const strategyMeaning = input.strategy === 'COVERED_CALL'
    ? 'Call: las acciones conservan riesgo bajista y la ganancia alcista queda limitada.'
    : 'Put: una caída puede implicar adquirir acciones por encima del mercado.';
  const limitations = [
    'Score y confidence no son probabilidades de éxito financiero.',
    'Proveedor, ajuste de precios y límite de frescura son declarados por el llamador; no se certifican su autenticidad o adecuación.',
    input.strategy === 'COVERED_CALL'
      ? 'No se acredita cobertura con acciones, contrato, strike, prima, vencimiento ni elegibilidad de una operación.'
      : 'No se acredita efectivo reservado, contrato, strike, prima, vencimiento ni elegibilidad de una operación.',
    ...decision.warnings,
  ];
  if (bars.length < minBars) limitations.push(`Histórico insuficiente: ${bars.length} velas elegibles; se requieren ${minBars}.`);
  if (decision.unavailableFamilies.length > 0) {
    limitations.push(`Familias no calculables por calentamiento o error numérico: ${decision.unavailableFamilies.join(', ')}.`);
  }
  if (lastClosedAt === null) {
    limitations.push('Sin velas elegibles: freshnessSeconds usa evaluatedAt-asOf; no representa la edad real de datos.');
  } else if (!fresh) limitations.push('La edad del último cierre supera el límite de frescura declarado.');

  const d = INDICADORES_DEFAULT_PARAMETERS;
  const emaOrder = `EMA${p.emaShort} > EMA${p.emaMedium} > EMA${p.emaLong} o inversa estricta`;
  const sma = `SMA${p.bollingerPeriod}`;
  const isCc = input.strategy === 'COVERED_CALL';
  const rsiOutcome = voteOutcome(decision.votes.rsi);
  const macdOutcome = voteOutcome(decision.votes.macd);
  const emaOutcome = voteOutcome(decision.votes.ema);
  const adxOutcome = voteOutcome(decision.votes.adx);
  const bollingerOutcome = voteOutcome(decision.votes.bollinger);
  const rawScoreOutcome: CoreEvidenceOutcome = decision.rawScore === null
    ? 'UNAVAILABLE'
    : decision.rawScore >= p.passScore ? 'PASS' : 'FAIL';
  const records: CoreEvidence[] = [
    evidence('close', metrics.close, 'Última vela elegible', 'Precio de cierre usado en D05.'),
    evidence('rsi14', metrics.rsi, `<${p.rsiLower} CSP; >${p.rsiUpper} CC`,
      `RSI${p.rsiPeriod} de Wilder; igualdades${p.rsiLower}/${p.rsiUpper} neutrales.`, rsiOutcome),
    evidence('ema20', metrics.ema20, emaOrder, periodNote('Semilla SMA; una única familia EMA.', p.emaShort, d.emaShort), emaOutcome),
    evidence('ema50', metrics.ema50, emaOrder, periodNote('No añade un voto independiente.', p.emaMedium, d.emaMedium)),
    evidence('ema200', metrics.ema200, `Cierre respecto a EMA${p.emaLong}`, `Disponibilidad mínima de${p.emaLong} velas.`),
    evidence('macd', last(macd.macd), `EMA${p.macdFast}-EMA${p.macdSlow}`, 'Impulso entre dos medias, en unidades de precio.'),
    evidence('macdSignal', last(macd.signal), `EMA${p.macdSignal} de MACD`,
      p.macdSignal === d.macdSignal ? 'Semilla de nueve MACD válidos.' : `Semilla de ${p.macdSignal} MACD válidos.`),
    evidence('macdHistogram', metrics.macdHistogram, 'Signo respecto a0', 'Determina el voto MACD.', macdOutcome),
    evidence('macdCross', last(macd.crosses), 'Cruce del histograma por0', 'Evidencia sin peso adicional.'),
    evidence('plusDi14', last(adx.plusDi), 'Escala0..100',
      periodNote('Movimiento direccional positivo relativo al TR suavizado.', p.adxPeriod, d.adxPeriod)),
    evidence('minusDi14', last(adx.minusDi), 'Escala0..100',
      periodNote('Movimiento direccional negativo relativo al TR suavizado.', p.adxPeriod, d.adxPeriod)),
    evidence('dx14', last(adx.dx), 'Escala0..100', periodNote('Desequilibrio absoluto entre los DI.', p.adxPeriod, d.adxPeriod)),
    evidence('adx14', metrics.adx, `${p.adxFavorableMin}..${p.adxFavorableMax} favorable; >${p.adxUnfavorable} desfavorable`,
      periodNote(`Fuerza sin dirección;${p.adxUnfavorable} es neutral y >${p.adxUnfavorable} no veta por sí solo.`, p.adxPeriod, d.adxPeriod), adxOutcome),
    evidence('bollingerMiddle', last(bollinger.middle), sma, `Media móvil de los${p.bollingerPeriod} cierres actuales.`),
    evidence('bollingerSigma', last(bollinger.sigma), `Desviación poblacional, divisor${p.bollingerPeriod}`, 'No implica cobertura probabilística95%.'),
    evidence('bollingerUpper', metrics.bollingerUpper, `${sma}+${p.bollingerMultiplier}sigma`, 'Toque superior favorable para CC según D05.',
      isCc ? bollingerOutcome : undefined),
    evidence('bollingerLower', metrics.bollingerLower, `${sma}-${p.bollingerMultiplier}sigma`, 'Toque inferior favorable para CSP según D05.',
      isCc ? undefined : bollingerOutcome),
    evidence('percentB', last(bollinger.percentB), '0 inferior;1 superior', 'Sin recorte; bandas colapsadas producen0.5.'),
    evidence('bandwidth', last(bollinger.bandwidth), '(Superior-inferior)/media', 'Dispersión relativa, sin dirección de precio.'),
    evidence('bandwidthChange', last(bollinger.bandwidthChange), 'Actual-anterior', 'Positivo: expansión; negativo: contracción; cero: igualdad. Sin peso adicional.'),
    evidence('rawScore', decision.rawScore, p.passScore, 'Media de cinco votos; no es probabilidad ni porcentaje de acuerdo.', rawScoreOutcome),
    evidence('veto', decision.veto ? 1 : 0, 'EMA bajista estricta', decision.vetoReason ?? 'Sin veto aplicado.',
      decision.veto ? 'FAIL' : 'PASS'),
    evidence('policy', decision.policy, decision.policy, 'Política técnica D05 de C04; no es una calibración estadística.'),
    evidence('closedCandles', bars.length, minBars, 'Solo velas cerradas en asOf; no se rellenan huecos.',
      bars.length >= minBars ? 'PASS' : 'FAIL'),
    evidence('lastClosedAt', lastClosedAt, input.asOf, 'Último cierre elegible; ausencia explícita si no hay velas.'),
    evidence('freshnessSeconds', freshnessSeconds, input.freshnessLimitSeconds,
      lastClosedAt === null ? 'Convención evaluatedAt-asOf sin dato real.' : 'Edad desde último cierre; igualdad con el límite aceptada.',
      lastClosedAt === null ? 'UNAVAILABLE' : fresh ? 'PASS' : 'FAIL'),
    evidence('confidence', confidence, '1: cinco familias calculables y frescas;0: ausencia o degradación', 'Completitud y validez local, no precisión predictiva.'),
    evidence('source', input.source, 'Procedencia declarada', 'No certifica autenticidad del proveedor.'),
    evidence('priceAdjustment', input.priceAdjustment, 'RAW o SPLIT_ADJUSTED declarado', 'No verifica ni corrige ajustes reales del feed.'),
  ];
  for (const [family, vote] of Object.entries(decision.votes)) {
    records.push(evidence(`vote.${family}`, vote, '0 desfavorable;0.5 neutral;1 favorable',
      'Un peso por familia D05; ausencia impide consolidar y no se renormaliza.', voteOutcome(vote)));
  }
  if (changed.length > 0) {
    // [IND-16-C]: solo con parámetros distintos de D05; umbral sin comparador, sin marca de cumplimiento.
    records.push(evidence('parameters', INDICADORES_PARAMETER_KEYS.map((key) => `${key}=${p[key]}`).join('; '),
      'Predeterminados D05', `Parámetros declarados por el llamador; difieren de D05 en: ${changed.join(', ')}.`));
  }

  return CoreResultDTOSchema.parse({
    coreId: 'INDICADORES', version: INDICADORES_VERSION,
    symbol: input.symbol, strategy: input.strategy, timeframe: input.timeframe,
    evaluatedAt: input.evaluatedAt, asOf: input.asOf, source: input.source,
    freshnessSeconds, status, signal, score, confidence,
    explanation: `Cálculo local ${INDICADORES_VERSION}, política ${decision.policy}: ${status}. `
      + 'Score es una heurística; confidence representa completitud y validez local de datos, no probabilidad de éxito. '
      + 'SELL solo identifica una oportunidad técnica candidata de vender la opción de la estrategia; no vende acciones ni ejecuta órdenes. '
      + strategyMeaning,
    limitations, evidence: records,
  });
}
