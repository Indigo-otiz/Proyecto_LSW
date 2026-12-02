import { z } from 'zod';
import {
  availabilitySchema, quantResultSchema, FiniteNumberSchema, NonNegativeNumberSchema,
  PositiveNumberSchema, PositiveSafeIntegerSchema, UuidSchema, UnderlyingSymbolSchema, NonNegativeMoneySchema,
} from '../common/index.js';
import { PositionSideSchema } from './option.js';
import { ScenarioInputSchema } from './scenario.js';
import { PnlPayloadSchema } from './pnlResult.js';
import { mapExpiryAmount, scaleExpiryAmount, sumExpiryAmounts, normalizeExpiryZero } from './expiryArithmetic.js';

const amount = availabilitySchema(FiniteNumberSchema.transform(normalizeExpiryZero));
type Amount = z.infer<typeof amount>;
function sameAmount(actual: Amount, expected: Amount): boolean {
  if (actual.availability === 'AVAILABLE' && expected.availability === 'AVAILABLE') return actual.value === expected.value;
  return actual.availability === 'UNAVAILABLE' && expected.availability === 'UNAVAILABLE' && actual.reason.code === expected.reason.code;
}
// Normalization only, never a separate summary calculation.
const summaryPayload = PnlPayloadSchema.transform(payload => ({ ...payload,
  total: normalizeExpiryZero(payload.total), optionPnl: normalizeExpiryZero(payload.optionPnl),
  underlyingPnl: normalizeExpiryZero(payload.underlyingPnl), fees: normalizeExpiryZero(payload.fees),
  costBasis: payload.costBasis.availability === 'AVAILABLE' ? { ...payload.costBasis,
    value: { ...payload.costBasis.value, amount: normalizeExpiryZero(payload.costBasis.value.amount) } } : payload.costBasis,
}));
const economicFields = {
  side: PositionSideSchema,
  terminalValue: amount, entryCashFlow: amount, signedEntryCost: amount, grossPnl: amount,
  pnlBasis: z.literal('BEFORE_COMPOSITION_FEES'),
};
export const ExpiryComponentSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...economicFields, kind: z.literal('OPTION'), legId: UuidSchema, contractId: UuidSchema,
    quantity: PositiveSafeIntegerSchema, multiplier: PositiveSafeIntegerSchema,
    intrinsicUnit: availabilitySchema(NonNegativeNumberSchema.transform(normalizeExpiryZero)) }),
  z.strictObject({ ...economicFields, kind: z.literal('UNDERLYING'), underlyingSymbol: UnderlyingSymbolSchema,
    quantity: PositiveNumberSchema, terminalUnitValue: availabilitySchema(NonNegativeNumberSchema.transform(normalizeExpiryZero)) }),
]).superRefine((component, ctx) => {
  if (component.kind === 'UNDERLYING' && component.side !== 'LONG')
    ctx.addIssue({ code: 'custom', path: ['side'], message: 'Terminal underlying components support LONG only' });
  if (component.kind === 'OPTION') {
    const modelFields = ['intrinsicUnit', 'terminalValue', 'grossPnl'] as const;
    if (modelFields.some(field => component[field].availability === 'UNAVAILABLE' &&
        component[field].reason.code === 'UNSUPPORTED_MODEL')) {
      // EPS-14/D2: model failure applies to all three, not to historical flows
      // or to independently representable P&L with auxiliary numeric overflow.
      for (const field of modelFields) {
        const metric = component[field];
        if (metric.availability !== 'UNAVAILABLE' || metric.reason.code !== 'UNSUPPORTED_MODEL')
          ctx.addIssue({ code: 'custom', path: [field], message: 'Unsupported option model requires coherent terminal and gross unavailability' });
      }
    }
  }
  const direction = component.side === 'LONG' ? 1 : -1;
  const unit = component.kind === 'OPTION' ? component.intrinsicUnit : component.terminalUnitValue;
  if (unit.availability === 'AVAILABLE') {
    const terminal = mapExpiryAmount(scaleExpiryAmount(unit.value, component.quantity,
      component.kind === 'OPTION' ? component.multiplier : 1), value => direction * value);
    if (!sameAmount(component.terminalValue, terminal))
      ctx.addIssue({ code: 'custom', path: ['terminalValue'], message: 'Terminal value contradicts unit, quantity, multiplier or side' });
  }
  const flow = component.entryCashFlow, cost = component.signedEntryCost;
  // Opening prices are unsigned/nonnegative; never infer them from rounded flows.
  if (flow.availability === 'AVAILABLE' && direction * flow.value > 0)
    ctx.addIssue({ code: 'custom', path: ['entryCashFlow'], message: 'Opening cash flow contradicts the position side' });
  if (flow.availability !== cost.availability ||
      (flow.availability === 'AVAILABLE' && cost.availability === 'AVAILABLE' && cost.value !== -flow.value) ||
      (flow.availability === 'UNAVAILABLE' && cost.availability === 'UNAVAILABLE' && cost.reason.code !== flow.reason.code))
    ctx.addIssue({ code: 'custom', path: ['signedEntryCost'], message: 'Cost must derive only from entryCashFlow' });
});
export const ExpiryScenarioPayloadSchema = z.strictObject({
  scenario: ScenarioInputSchema,
  components: z.array(ExpiryComponentSchema).min(1),
  aggregateTerminalValue: amount, aggregateEntryCashFlow: amount, aggregateSignedEntryCost: amount,
  optionGrossPnl: amount, underlyingGrossPnl: amount, grossPnl: amount, netPnl: amount,
  fees: NonNegativeMoneySchema.transform(money => ({ ...money, amount: normalizeExpiryZero(money.amount) })),
  summary: availabilitySchema(summaryPayload),
}).superRefine((payload, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (payload.scenario.valuationMode !== 'EXPIRY_PAYOFF' || payload.scenario.assumptions.availability !== 'UNAVAILABLE' ||
      payload.scenario.assumptions.reason.code !== 'NOT_APPLICABLE') issue(['scenario'], 'Terminal scenario required');
  const options = payload.components.filter(c => c.kind === 'OPTION');
  if (!options.length || new Set(options.map(c => c.legId)).size !== options.length)
    issue(['components'], 'Unique option components required');
  const underlying = payload.components.filter(c => c.kind === 'UNDERLYING');
  if (underlying.length > 1 || (underlying.length === 1 && payload.components.at(-1)?.kind !== 'UNDERLYING'))
    issue(['components'], 'Underlying must be unique and last');
  underlying.forEach(component => {
    if (component.terminalUnitValue.availability === 'AVAILABLE' && component.terminalUnitValue.value !== payload.scenario.underlyingPrice)
      issue(['components', payload.components.indexOf(component), 'terminalUnitValue'], 'Underlying unit value must equal the terminal scenario price');
  });
  // Position amounts are already scaled. Validate D3 reductions, not instrument P&L.
  const reductions = [
    ['optionGrossPnl', sumExpiryAmounts(options.map(c => c.grossPnl))],
    ['underlyingGrossPnl', sumExpiryAmounts(underlying.map(c => c.grossPnl))],
    ['grossPnl', sumExpiryAmounts([payload.optionGrossPnl, payload.underlyingGrossPnl])],
    ['aggregateTerminalValue', sumExpiryAmounts(payload.components.map(c => c.terminalValue))],
    ['aggregateEntryCashFlow', sumExpiryAmounts(payload.components.map(c => c.entryCashFlow))],
  ] as const;
  for (const [field, expected] of reductions) if (!sameAmount(payload[field], expected))
    issue([field], 'Aggregate value or availability contradicts its ordered source reduction');
  const flow = payload.aggregateEntryCashFlow, cost = payload.aggregateSignedEntryCost;
  if (flow.availability !== cost.availability ||
      (flow.availability === 'AVAILABLE' && cost.availability === 'AVAILABLE' && cost.value !== -flow.value) ||
      (flow.availability === 'UNAVAILABLE' && cost.availability === 'UNAVAILABLE' && cost.reason.code !== flow.reason.code))
    issue(['aggregateSignedEntryCost'], 'Aggregate cost must derive from aggregate flow');
  const requireDependencyUnavailable = (field: 'optionGrossPnl' | 'underlyingGrossPnl' | 'grossPnl' | 'netPnl') => {
    const metric = payload[field];
    if (metric.availability !== 'UNAVAILABLE' || metric.reason.code !== 'DEPENDENCY_UNAVAILABLE')
      issue([field], 'A required P&L dependency is unavailable');
  };
  // Economic dependencies only: terminal values and entry costs are not prerequisites
  // for a representable grossPnl computed from the stable unit difference.
  const missingOptionPnl = options.some(c => c.grossPnl.availability === 'UNAVAILABLE');
  const missingUnderlyingPnl = underlying.some(c => c.grossPnl.availability === 'UNAVAILABLE');
  if (missingOptionPnl) requireDependencyUnavailable('optionGrossPnl');
  if (missingUnderlyingPnl) requireDependencyUnavailable('underlyingGrossPnl');
  if (!underlying.length && (payload.underlyingGrossPnl.availability !== 'AVAILABLE' || payload.underlyingGrossPnl.value !== 0))
    issue(['underlyingGrossPnl'], 'An absent underlying contributes an available zero');
  if (missingOptionPnl || missingUnderlyingPnl || payload.optionGrossPnl.availability === 'UNAVAILABLE' ||
      payload.underlyingGrossPnl.availability === 'UNAVAILABLE') requireDependencyUnavailable('grossPnl');
  if (payload.grossPnl.availability === 'UNAVAILABLE') requireDependencyUnavailable('netPnl');
  else {
    // Validate the sole approved net operation; do not reconstruct gross or summary.
    const expectedNet = payload.grossPnl.value - payload.fees.amount;
    if (Number.isFinite(expectedNet)) {
      if (payload.netPnl.availability !== 'AVAILABLE' || payload.netPnl.value !== expectedNet)
        issue(['netPnl'], 'Net must equal the available gross less composition fees once');
    } else if (payload.netPnl.availability !== 'UNAVAILABLE' || payload.netPnl.reason.code !== 'INVALID_DATA')
      issue(['netPnl'], 'Nonfinite net subtraction requires INVALID_DATA');
  }
  const sources = [payload.optionGrossPnl, payload.underlyingGrossPnl, payload.grossPnl, payload.netPnl];
  if (payload.summary.availability === 'AVAILABLE') {
    const summary = payload.summary.value;
    if (sources.some(s => s.availability !== 'AVAILABLE')) issue(['summary'], 'Summary requires available source values');
    for (const [field, source] of [['total', payload.netPnl], ['optionPnl', payload.optionGrossPnl],
      ['underlyingPnl', payload.underlyingGrossPnl]] as const) {
      if (source.availability === 'AVAILABLE' && summary[field] !== source.value) issue(['summary', 'value', field], 'Projection mismatch');
    }
    if (summary.fees !== payload.fees.amount || summary.valuationMode !== 'EXPIRY_PAYOFF') issue(['summary'], 'Projection mismatch');
    if (summary.costBasis.availability !== cost.availability ||
      (summary.costBasis.availability === 'AVAILABLE' && cost.availability === 'AVAILABLE' &&
        (summary.costBasis.value.amount !== cost.value || summary.costBasis.value.currency !== payload.fees.currency)) ||
      (summary.costBasis.availability === 'UNAVAILABLE' && cost.availability === 'UNAVAILABLE' && summary.costBasis.reason.code !== cost.reason.code))
      issue(['summary', 'value', 'costBasis'], 'Cost projection mismatch');
  } else {
    if (sources.every(s => s.availability === 'AVAILABLE')) issue(['summary'], 'Available source values require summary');
    else if (payload.summary.reason.code !== 'DEPENDENCY_UNAVAILABLE') issue(['summary'], 'Summary has an unavailable P&L dependency');
  }
});
export const ExpiryScenarioResultSchema = quantResultSchema(ExpiryScenarioPayloadSchema).superRefine((output, ctx) => {
  if (output.result.availability === 'AVAILABLE' && output.result.value.fees.currency !== output.context.currency)
    ctx.addIssue({ code: 'custom', path: ['result', 'value', 'fees', 'currency'], message: 'Currency mismatch' });
});
export type ExpiryComponent = z.infer<typeof ExpiryComponentSchema>;
export type ExpiryScenarioPayload = z.infer<typeof ExpiryScenarioPayloadSchema>;
export type ExpiryScenarioResult = z.infer<typeof ExpiryScenarioResultSchema>;
