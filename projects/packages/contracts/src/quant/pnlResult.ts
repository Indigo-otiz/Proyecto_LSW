import { z } from 'zod';
import { quantResultSchema,availabilitySchema,FiniteNumberSchema,NonNegativeNumberSchema,MoneySchema } from '../common/index.js';
export const ValuationModeSchema=z.enum(['EXPIRY_PAYOFF','MARK_TO_MARKET']);
export const PnlPayloadSchema=z.strictObject({total:FiniteNumberSchema,optionPnl:FiniteNumberSchema,underlyingPnl:FiniteNumberSchema,fees:NonNegativeNumberSchema,basis:z.literal('ENTRY_COST'),costBasis:availabilitySchema(MoneySchema),valuationMode:ValuationModeSchema});
export const PnlResultSchema=quantResultSchema(PnlPayloadSchema);
export type PnlResult=z.infer<typeof PnlResultSchema>;
