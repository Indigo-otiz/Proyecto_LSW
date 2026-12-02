import { z } from 'zod';
import { UuidSchema, UtcInstantSchema, FiniteNumberSchema, NonNegativeMoneySchema, availabilitySchema, quantResultSchema } from '../common/index.js';
import { ScenarioInputSchema } from './scenario.js';
import { PricingResultSchema } from './pricing.js';
import { PnlPayloadSchema } from './pnlResult.js';

const metrics = { entryCashFlow: availabilitySchema(FiniteNumberSchema), scenarioValue: availabilitySchema(FiniteNumberSchema), grossPnl: availabilitySchema(FiniteNumberSchema) };
export const EuropeanMarkToMarketScenarioPayloadSchema = z.strictObject({
  scenario: ScenarioInputSchema.refine(x => x.valuationMode === 'MARK_TO_MARKET' && x.assumptions.availability === 'AVAILABLE', 'Se requiere escenario MARK_TO_MARKET'),
  baseValuationAt: UtcInstantSchema,
  optionComponents: z.array(z.strictObject({ legId: UuidSchema, pricing: PricingResultSchema, ...metrics })),
  underlyingComponent: availabilitySchema(z.strictObject(metrics)),
  optionGrossPnl: availabilitySchema(FiniteNumberSchema), underlyingGrossPnl: availabilitySchema(FiniteNumberSchema),
  totalScenarioValue: availabilitySchema(FiniteNumberSchema), totalEntryCashFlow: availabilitySchema(FiniteNumberSchema),
  grossPnl: availabilitySchema(FiniteNumberSchema), netPnl: availabilitySchema(FiniteNumberSchema),
  fees: NonNegativeMoneySchema, summary: availabilitySchema(PnlPayloadSchema),
});
export const EuropeanMarkToMarketScenarioResultSchema = quantResultSchema(EuropeanMarkToMarketScenarioPayloadSchema);
export type EuropeanMarkToMarketScenarioPayload = z.infer<typeof EuropeanMarkToMarketScenarioPayloadSchema>;
export type EuropeanMarkToMarketScenarioResult = z.infer<typeof EuropeanMarkToMarketScenarioResultSchema>;
