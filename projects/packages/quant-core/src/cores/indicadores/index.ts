export { indicadoresPlugin } from './plugin.js';
export { evaluateIndicadores, INDICADORES_VERSION } from './evaluator.js';
export { IndicadoresInputError, parseIndicadoresInput, selectClosedCandles } from './input.js';
export type { IndicadoresInput, ClosedIndicatorCandle } from './input.js';
export { calculateSma, calculateEma, calculateEmas, calculateEmaTrend } from './movingAverages.js';
export { calculateRsi, calculateRsi14, calculateRsi14FromInput } from './rsi.js';
export { calculateMacd, calculateMacdFromInput, detectMacdCross } from './macd.js';
export type { MacdCross } from './macd.js';
export { calculateDirectionalMovement, calculateDirectionalMovement14, calculateDirectionalMovement14FromInput } from './directionalMovement.js';
export { calculateDx, calculateAdx, calculateAdx14, calculateAdx14FromInput } from './adx.js';
export { calculateBollinger, calculateBollinger20, calculateBollinger20FromInput } from './bollinger.js';
export { classifyIndicators, consolidateIndicators, INDICADORES_POLICY, INDICADORES_POLICY_USER_MODIFIED } from './confluence.js';
export type { IndicatorMetrics, IndicatorVote } from './confluence.js';
export {
  INDICADORES_DEFAULT_PARAMETERS, INDICADORES_MAX_BARS, INDICADORES_PARAMETER_KEYS, changedIndicadoresParameters,
  dominantIndicadoresHistoryParameter, requiredIndicadoresBars, resolveIndicadoresParameters, validateIndicadoresParameters,
} from './parameters.js';
export type { IndicadoresParameters, IndicadoresParameterKey, IndicadoresParameterIssue } from './parameters.js';
