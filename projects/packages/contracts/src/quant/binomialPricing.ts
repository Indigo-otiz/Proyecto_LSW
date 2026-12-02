import { z } from 'zod';
import { ValuationInputSchema } from './valuation.js';
import { PricingAssumptionsSchema } from './pricing.js';
import { quantResultSchema, NonNegativeNumberSchema, PositiveSafeIntegerSchema, ContractVersionSchema } from '../common/index.js';
export const MAX_BINOMIAL_STEPS = 1000;
export const BinomialPricingRequestSchema = z.strictObject({
  valuation: ValuationInputSchema,
  modelId: z.string().min(1),
  contractVersion: ContractVersionSchema,
  steps: z.number().int().positive().max(MAX_BINOMIAL_STEPS).finite(),
});
export const BinomialPricingAssumptionsSchema = PricingAssumptionsSchema.extend({ effectiveSteps: PositiveSafeIntegerSchema });
export const BinomialPricingPayloadSchema = z.strictObject({ pricePerUnit: NonNegativeNumberSchema, assumptions: BinomialPricingAssumptionsSchema, warnings: z.array(z.string()) });
export const BinomialPricingResultSchema = quantResultSchema(BinomialPricingPayloadSchema);
export type BinomialPricingRequest = z.infer<typeof BinomialPricingRequestSchema>;
export type BinomialPricingResult = z.infer<typeof BinomialPricingResultSchema>;
