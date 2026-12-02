import { z } from 'zod';
import { UuidSchema, UtcInstantSchema, ContractVersionSchema, NonNegativeMoneySchema, NonNegativeNumberSchema, availabilitySchema } from '../common/index.js';
import { PricingAssumptionsSchema } from '../quant/pricing.js';
import { TerminalSpotAxisSchema, EuropeanMtmAxisSchema, sweepPreflight } from '../quant/scenarioSweepAxes.js';
import { ReadyCompositionSchema } from './readiness.js';
import { ExpiryPayoffRequestSchema } from './expiryPayoffRequest.js';
import { EuropeanMarkToMarketRequestSchema } from './europeanMarkToMarketRequest.js';

const common = {
  inputId: UuidSchema, composition: ReadyCompositionSchema, valuationAt: UtcInstantSchema,
  fees: NonNegativeMoneySchema, contractVersion: ContractVersionSchema,
};
const base = {
  scenarioAt: UtcInstantSchema, expirationAt: UtcInstantSchema, underlyingPrice: NonNegativeNumberSchema,
  assumptions: availabilitySchema(PricingAssumptionsSchema),
};
const assumptions = availabilitySchema(PricingAssumptionsSchema);
const terminalAssumptions = assumptions.options[1].extend({
  reason: assumptions.options[1].shape.reason.extend({ code: z.literal('NOT_APPLICABLE') }),
});
const expiryShape = z.strictObject({
  ...common, mode: z.literal('EXPIRY'),
  baseScenario: z.strictObject({ ...base, valuationMode: z.literal('EXPIRY_PAYOFF'), assumptions: terminalAssumptions }),
  axes: z.tuple([TerminalSpotAxisSchema]).readonly(),
});
const mtmAxes = z.union([
  z.tuple([EuropeanMtmAxisSchema]), z.tuple([EuropeanMtmAxisSchema, EuropeanMtmAxisSchema]),
]).superRefine((axes, ctx) => {
  if (axes.length === 2 && axes[0].dimension === axes[1].dimension)
    ctx.addIssue({ code: 'custom', path: [1, 'dimension'], message: 'Duplicate dimension' });
}).readonly();
const mtmShape = z.strictObject({
  ...common, mode: z.literal('EUROPEAN_MTM'),
  baseScenario: z.strictObject({ ...base, valuationMode: z.literal('MARK_TO_MARKET'), assumptions: assumptions.options[0] }),
  axes: mtmAxes,
});
const referenceId = '00000000-0000-8000-8000-000000000000';
function baseIssuePath(path: PropertyKey[]): PropertyKey[] {
  return path[0] === 'scenarios' ? ['baseScenario', ...path.slice(2)] : path;
}
export const ExpiryScenarioSweepRequestSchema = z.custom<z.input<typeof expiryShape>>(sweepPreflight, 'Invalid sweep cardinality')
  .pipe(expiryShape).transform((input, ctx) => {
    const { mode, axes, baseScenario, ...fields } = input;
    const parsed = ExpiryPayoffRequestSchema.safeParse({ ...fields, scenarios: [{ ...baseScenario, scenarioId: referenceId }] });
    if (!parsed.success) {
      parsed.error.issues.forEach(issue => ctx.addIssue({ code: 'custom', path: baseIssuePath(issue.path), message: issue.message }));
      return z.NEVER;
    }
    const { scenarios, ...normalized } = parsed.data;
    const { scenarioId: _id, ...normalizedBase } = scenarios[0]!;
    return { ...normalized, mode, axes, baseScenario: { ...normalizedBase, valuationMode: 'EXPIRY_PAYOFF' as const,
      assumptions: normalizedBase.assumptions as z.output<typeof terminalAssumptions> } };
  });
export const EuropeanMarkToMarketScenarioSweepRequestSchema = z.custom<z.input<typeof mtmShape>>(sweepPreflight, 'Invalid sweep cardinality')
  .pipe(mtmShape).transform((input, ctx) => {
    const { mode, axes, baseScenario, ...fields } = input;
    const parsed = EuropeanMarkToMarketRequestSchema.safeParse({ ...fields, scenarios: [{ ...baseScenario, scenarioId: referenceId }] });
    if (!parsed.success) {
      parsed.error.issues.forEach(issue => ctx.addIssue({ code: 'custom', path: baseIssuePath(issue.path), message: issue.message }));
      return z.NEVER;
    }
    const { scenarios, ...normalized } = parsed.data;
    const { scenarioId: _id, ...normalizedBase } = scenarios[0]!;
    // The F0 schema established AVAILABLE, preserve its narrowed request type here.
    return { ...normalized, mode, axes, baseScenario: { ...normalizedBase, valuationMode: 'MARK_TO_MARKET' as const,
      assumptions: normalizedBase.assumptions as Extract<typeof normalizedBase.assumptions, { availability: 'AVAILABLE' }> } };
  });

type ReadonlyInput<T> = T extends object ? { readonly [K in keyof T]: ReadonlyInput<T[K]> } : T;
export type ExpiryScenarioSweepRequest = ReadonlyInput<z.input<typeof ExpiryScenarioSweepRequestSchema>>;
export type EuropeanMarkToMarketScenarioSweepRequest = ReadonlyInput<z.input<typeof EuropeanMarkToMarketScenarioSweepRequestSchema>>;
