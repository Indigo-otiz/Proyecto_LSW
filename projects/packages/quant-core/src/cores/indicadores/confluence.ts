import type { CoreStrategy } from '@sixseven/contracts';
import { changedIndicadoresParameters, INDICADORES_DEFAULT_PARAMETERS, type IndicadoresParameters } from './parameters.js';

export const INDICADORES_POLICY = 'indicadores-policy/1';
/** Identificador de la política cuando algún parámetro efectivo difiere de D05 ([IND-17]). */
export const INDICADORES_POLICY_USER_MODIFIED = `${INDICADORES_POLICY}+USER_MODIFIED`;
export type IndicatorVote = 0 | 0.5 | 1 | null;

/** Últimas métricas calculadas por T03–T09; null conserva la ausencia de datos. */
export interface IndicatorMetrics {
  readonly close: number | null;
  readonly rsi: number | null;
  readonly macdHistogram: number | null;
  readonly ema20: number | null;
  readonly ema50: number | null;
  readonly ema200: number | null;
  readonly adx: number | null;
  readonly bollingerUpper: number | null;
  readonly bollingerLower: number | null;
}

function available(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

/** Tabla D05: una familia recibe 1 favorable, 0.5 neutral, 0 desfavorable o null. Niveles según [IND-15]. */
export function classifyIndicators(strategy: CoreStrategy, metrics: IndicatorMetrics,
  parameters: IndicadoresParameters = INDICADORES_DEFAULT_PARAMETERS) {
  const put = strategy === 'CASH_SECURED_PUT';
  const p = parameters;
  let rsi: IndicatorVote = null;
  if (available(metrics.rsi)) {
    rsi = metrics.rsi < p.rsiLower ? (put ? 1 : 0) : metrics.rsi > p.rsiUpper ? (put ? 0 : 1) : 0.5;
  }
  const macd: IndicatorVote = available(metrics.macdHistogram)
    ? metrics.macdHistogram > 0 ? 1 : metrics.macdHistogram < 0 ? 0 : 0.5
    : null;

  let ema: IndicatorVote = null;
  if (available(metrics.close) && available(metrics.ema20)
    && available(metrics.ema50) && available(metrics.ema200)) {
    if (metrics.close > metrics.ema200 && metrics.ema20 > metrics.ema50 && metrics.ema50 > metrics.ema200) ema = 1;
    else if (metrics.close < metrics.ema200 && metrics.ema20 < metrics.ema50 && metrics.ema50 < metrics.ema200) ema = 0;
    else ema = 0.5;
  }

  let adx: IndicatorVote = null;
  if (available(metrics.adx)) {
    adx = metrics.adx >= p.adxFavorableMin && metrics.adx <= p.adxFavorableMax ? 1
      : metrics.adx > p.adxUnfavorable ? 0 : 0.5;
  }

  let bollinger: IndicatorVote = null;
  if (available(metrics.close) && available(metrics.bollingerUpper) && available(metrics.bollingerLower)) {
    // Resolver primero las bandas colapsadas: nunca votar ambos extremos.
    if (metrics.bollingerUpper === metrics.bollingerLower) bollinger = 0.5;
    else if (metrics.close <= metrics.bollingerLower) bollinger = put ? 1 : 0;
    else if (metrics.close >= metrics.bollingerUpper) bollinger = put ? 0 : 1;
    else bollinger = 0.5;
  }
  return { rsi, macd, ema, adx, bollinger };
}

/** Consolidación interna D05; score es una heurística, no una probabilidad financiera. */
export function consolidateIndicators(strategy: CoreStrategy, metrics: IndicatorMetrics,
  parameters: IndicadoresParameters = INDICADORES_DEFAULT_PARAMETERS) {
  const votes = classifyIndicators(strategy, metrics, parameters);
  const policy = changedIndicadoresParameters(parameters).length > 0 ? INDICADORES_POLICY_USER_MODIFIED : INDICADORES_POLICY;
  const families = ['rsi', 'macd', 'ema', 'adx', 'bollinger'] as const;
  const unavailableFamilies = families.filter((family) => votes[family] === null);
  const warnings = available(metrics.adx) && metrics.adx > parameters.adxUnfavorable
    ? [`ADX > ${parameters.adxUnfavorable}: fuerza elevada sin indicar dirección; no constituye un veto propio.`] : [];
  if (unavailableFamilies.length > 0) {
    return { policy, votes, rawScore: null, score: 0,
      status: 'UNAVAILABLE' as const, veto: false, vetoReason: null, unavailableFamilies, warnings };
  }

  // Cinco familias, cinco pesos iguales. No renormalizar ni sumar votos por EMA/cruces.
  const rawScore = (votes.rsi! + votes.macd! + votes.ema! + votes.adx! + votes.bollinger!) / 5;
  const veto = votes.ema === 0;
  const score = veto ? 0 : rawScore;
  return { policy, votes, rawScore, score,
    status: score >= parameters.passScore ? 'PASS' as const : 'FAIL' as const,
    veto, vetoReason: veto ? 'Alineación EMA bajista estricta según D05.' : null,
    unavailableFamilies, warnings };
}
