import type { DomainFailure } from '@sixseven/contracts/common';
import { ExpiryScenarioSweepResultSchema, EuropeanMarkToMarketScenarioSweepResultSchema, type ExpiryScenarioResult,
  type EuropeanMarkToMarketScenarioResult, type ExpiryScenarioSweepResult, type EuropeanMarkToMarketScenarioSweepResult } from '@sixseven/contracts/quant';
import type { ParsedSweep, GeneratedScenario } from './generation.js';

const unexpected = (): DomainFailure => ({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
function sameInput(a: GeneratedScenario, b: GeneratedScenario): boolean {
  if (a.scenarioId !== b.scenarioId || a.scenarioAt !== b.scenarioAt || a.expirationAt !== b.expirationAt ||
      a.underlyingPrice !== b.underlyingPrice || a.valuationMode !== b.valuationMode ||
      a.assumptions.availability !== b.assumptions.availability) return false;
  if (a.assumptions.availability === 'AVAILABLE' && b.assumptions.availability === 'AVAILABLE') {
    const left = a.assumptions.value, right = b.assumptions.value;
    return (['volatilityAnnual', 'riskFreeRateAnnual', 'dividendYieldAnnual', 'timeToExpiryYears'] as const)
      .every(field => left[field] === right[field]);
  }
  return a.assumptions.availability === 'UNAVAILABLE' && b.assumptions.availability === 'UNAVAILABLE' &&
    a.assumptions.reason.code === b.assumptions.reason.code && a.assumptions.reason.message === b.assumptions.reason.message;
}
export function sweepResult(request: Extract<ParsedSweep, { mode: 'EXPIRY' }>, scenarios: GeneratedScenario[], results: ExpiryScenarioResult[]): ExpiryScenarioSweepResult | DomainFailure;
export function sweepResult(request: Extract<ParsedSweep, { mode: 'EUROPEAN_MTM' }>, scenarios: GeneratedScenario[], results: EuropeanMarkToMarketScenarioResult[]): EuropeanMarkToMarketScenarioSweepResult | DomainFailure;
export function sweepResult(request: ParsedSweep, scenarios: GeneratedScenario[], results: ExpiryScenarioResult[] | EuropeanMarkToMarketScenarioResult[]): ExpiryScenarioSweepResult | EuropeanMarkToMarketScenarioSweepResult | DomainFailure {
  if (!Array.isArray(results) || results.length !== scenarios.length) return unexpected();
  const shape = request.axes.map(axis => axis.values.length);
  const points = [];
  for (let k = 0; k < results.length; k++) {
    const financialResult = results[k]!, expected = scenarios[k]!;
    const context = financialResult.context;
    if (context.inputId !== request.inputId || context.inputRef.kind !== 'STRATEGY_COMPOSITION' ||
        context.inputRef.id !== request.composition.compositionId || context.currency !== request.composition.currency ||
        context.instrument.underlyingSymbol !== request.composition.underlyingSymbol ||
        context.contractVersion !== request.contractVersion ||
        context.valuationAt !== (request.mode === 'EXPIRY' ? request.valuationAt : expected.scenarioAt)) return unexpected();
    const scenario = financialResult.result.availability === 'AVAILABLE' ? financialResult.result.value.scenario : expected;
    if (!sameInput(expected, scenario)) return unexpected();
    const coordinates = shape.length === 1 ? [k] : [Math.floor(k / shape[1]!), k % shape[1]!];
    points.push({ flatIndex: k, coordinates,
      axisValues: request.axes.map((axis, a) => axis.values[coordinates[a]!]!), scenario, financialResult });
  }
  const output = { inputId: request.inputId, mode: request.mode, axes: request.axes, shape,
    totalGenerated: scenarios.length, order: 'AXIS_0_OUTER_AXIS_1_INNER', points };
  const parsed = request.mode === 'EXPIRY'
    ? ExpiryScenarioSweepResultSchema.safeParse(output) : EuropeanMarkToMarketScenarioSweepResultSchema.safeParse(output);
  // Validation only; preserve each delegated financialResult and scenario snapshot by reference.
  return parsed.success ? output as ExpiryScenarioSweepResult | EuropeanMarkToMarketScenarioSweepResult : unexpected();
}
