import { z } from 'zod';
import { ValuationInputSchema } from './valuation.js';
import { quantResultSchema,NonNegativeNumberSchema,FiniteNumberSchema,ContractVersionSchema } from '../common/index.js';
export const PricingRequestSchema=z.strictObject({valuation:ValuationInputSchema,modelId:z.string().min(1),contractVersion:ContractVersionSchema});
export const PricingAssumptionsSchema=z.strictObject({volatilityAnnual:NonNegativeNumberSchema,riskFreeRateAnnual:FiniteNumberSchema,dividendYieldAnnual:NonNegativeNumberSchema,timeToExpiryYears:NonNegativeNumberSchema});
export const PricingPayloadSchema=z.strictObject({pricePerUnit:NonNegativeNumberSchema,assumptions:PricingAssumptionsSchema,warnings:z.array(z.string())});
export const PricingResultSchema=quantResultSchema(PricingPayloadSchema);
export type PricingRequest=z.infer<typeof PricingRequestSchema>;
export type PricingResult=z.infer<typeof PricingResultSchema>;
