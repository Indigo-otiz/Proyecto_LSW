import { z } from 'zod';
import { UuidSchema, NonNegativeSafeIntegerSchema, PositiveSafeIntegerSchema, FiniteNumberSchema, UtcInstantSchema } from '../common/index.js';
import { ScenarioInputSchema } from './scenario.js';
import { ExpiryScenarioResultSchema } from './expiryScenarioResult.js';
import { EuropeanMarkToMarketScenarioResultSchema } from './europeanMarkToMarketScenarioResult.js';
import { TerminalSpotAxisSchema, EuropeanMtmAxisSchema, sweepCardinality, MAX_GENERATED_SCENARIOS } from './scenarioSweepAxes.js';

const coordinate = NonNegativeSafeIntegerSchema;
const value = z.union([FiniteNumberSchema, UtcInstantSchema]);
const point = { flatIndex: coordinate, scenario: ScenarioInputSchema };
const metadata = {
  inputId: UuidSchema, totalGenerated: PositiveSafeIntegerSchema.max(MAX_GENERATED_SCENARIOS),
  order: z.literal('AXIS_0_OUTER_AXIS_1_INNER'),
};
const expiry = z.strictObject({
  ...metadata, mode: z.literal('EXPIRY'), axes: z.tuple([TerminalSpotAxisSchema]).readonly(),
  shape: z.tuple([PositiveSafeIntegerSchema]),
  points: z.array(z.strictObject({ ...point, coordinates: z.tuple([coordinate]), axisValues: z.tuple([FiniteNumberSchema]),
    financialResult: ExpiryScenarioResultSchema })).min(1).max(MAX_GENERATED_SCENARIOS),
});
const mtm1 = z.strictObject({
  ...metadata, mode: z.literal('EUROPEAN_MTM'), axes: z.tuple([EuropeanMtmAxisSchema]).readonly(),
  shape: z.tuple([PositiveSafeIntegerSchema]),
  points: z.array(z.strictObject({ ...point, coordinates: z.tuple([coordinate]), axisValues: z.tuple([value]),
    financialResult: EuropeanMarkToMarketScenarioResultSchema })).min(1).max(MAX_GENERATED_SCENARIOS),
});
const mtm2 = z.strictObject({
  ...metadata, mode: z.literal('EUROPEAN_MTM'), axes: z.tuple([EuropeanMtmAxisSchema, EuropeanMtmAxisSchema]).readonly(),
  shape: z.tuple([PositiveSafeIntegerSchema, PositiveSafeIntegerSchema]),
  points: z.array(z.strictObject({ ...point, coordinates: z.tuple([coordinate, coordinate]), axisValues: z.tuple([value, value]),
    financialResult: EuropeanMarkToMarketScenarioResultSchema })).min(1).max(MAX_GENERATED_SCENARIOS),
});
type Result = z.infer<typeof expiry> | z.infer<typeof mtm1> | z.infer<typeof mtm2>;
function sameScenario(a: z.infer<typeof ScenarioInputSchema>, b: z.infer<typeof ScenarioInputSchema>): boolean {
  if (a.scenarioId !== b.scenarioId || a.scenarioAt !== b.scenarioAt || a.expirationAt !== b.expirationAt ||
      a.underlyingPrice !== b.underlyingPrice || a.valuationMode !== b.valuationMode ||
      a.assumptions.availability !== b.assumptions.availability) return false;
  if (a.assumptions.availability === 'AVAILABLE' && b.assumptions.availability === 'AVAILABLE')
    return a.assumptions.value.volatilityAnnual === b.assumptions.value.volatilityAnnual &&
      a.assumptions.value.riskFreeRateAnnual === b.assumptions.value.riskFreeRateAnnual &&
      a.assumptions.value.dividendYieldAnnual === b.assumptions.value.dividendYieldAnnual &&
      a.assumptions.value.timeToExpiryYears === b.assumptions.value.timeToExpiryYears;
  return a.assumptions.availability === 'UNAVAILABLE' && b.assumptions.availability === 'UNAVAILABLE' &&
    a.assumptions.reason.code === b.assumptions.reason.code && a.assumptions.reason.message === b.assumptions.reason.message;
}
function checkGrid(output: Result, ctx: z.RefinementCtx) {
  const issue = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const count = sweepCardinality(output.axes.map(a => a.values.length));
  if (count !== output.totalGenerated || count !== output.points.length) issue(['totalGenerated'], 'Cardinality mismatch');
  output.axes.forEach((axis, a) => {
    if (output.shape[a] !== axis.values.length) issue(['shape', a], 'Shape mismatch');
  });
  if (output.axes.length === 2 && output.axes[0].dimension === output.axes[1].dimension) issue(['axes'], 'Duplicate dimension');
  output.points.forEach((p, k) => {
    const expectedCoordinates = output.axes.length === 1 ? [k] : [Math.floor(k / output.shape[1]!), k % output.shape[1]!];
    if (p.flatIndex !== k || p.scenario.scenarioId !== '00000000-0000-8000-8000-' + k.toString(16).padStart(12, '0'))
      issue(['points', k, 'flatIndex'], 'Index or scenario identity mismatch');
    if (p.financialResult.context.inputId !== output.inputId) issue(['points', k, 'financialResult', 'context'], 'Input identity mismatch');
    if (p.scenario.valuationMode !== (output.mode === 'EXPIRY' ? 'EXPIRY_PAYOFF' : 'MARK_TO_MARKET'))
      issue(['points', k, 'scenario'], 'Mode mismatch');
    output.axes.forEach((axis, a) => {
      const i = p.coordinates[a], expected = i === undefined ? undefined : axis.values[i];
      if (i !== expectedCoordinates[a] || expected === undefined || p.axisValues[a] !== expected)
        issue(['points', k, 'coordinates'], 'Coordinate or axis value mismatch');
      let actual: number | string | undefined;
      switch (axis.dimension) {
        case 'TERMINAL_SPOT': case 'SPOT': actual = p.scenario.underlyingPrice; break;
        case 'VALUATION_TIME': actual = p.scenario.scenarioAt; break;
        default:
          if (p.scenario.assumptions.availability === 'AVAILABLE') {
            const fields = { VOLATILITY: 'volatilityAnnual', RATE: 'riskFreeRateAnnual', DIVIDEND_YIELD: 'dividendYieldAnnual' } as const;
            actual = p.scenario.assumptions.value[fields[axis.dimension]];
          }
      }
      if (actual !== expected) issue(['points', k, 'scenario'], 'Scenario axis mismatch');
    });
    if (p.financialResult.result.availability === 'AVAILABLE' && !sameScenario(p.scenario, p.financialResult.result.value.scenario))
      issue(['points', k, 'financialResult'], 'Financial scenario mismatch');
  });
}
export const ExpiryScenarioSweepResultSchema = expiry.superRefine(checkGrid);
export const EuropeanMarkToMarketScenarioSweepResultSchema = z.union([mtm1, mtm2]).superRefine(checkGrid);
export type ExpiryScenarioSweepResult = z.infer<typeof ExpiryScenarioSweepResultSchema>;
export type EuropeanMarkToMarketScenarioSweepResult = z.infer<typeof EuropeanMarkToMarketScenarioSweepResultSchema>;
