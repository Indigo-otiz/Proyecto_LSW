import { z } from 'zod';
import { availabilitySchema,NonNegativeNumberSchema,FiniteNumberSchema,UuidSchema,UtcInstantSchema } from '../common/index.js';
export const EntryPremiumPerUnitSchema=availabilitySchema(NonNegativeNumberSchema);
export const QuotePriceProvenanceSchema=z.discriminatedUnion('kind',[
z.strictObject({kind:z.literal('FIXTURE'),fixtureId:z.string().min(1)}),
z.strictObject({kind:z.literal('PROVIDER'),providerId:z.enum(['ALPACA','IBKR','WEBULL']),sourceRef:UuidSchema}),
z.strictObject({kind:z.literal('ESTIMATED'),method:z.string().min(1),assumptions:z.record(z.string(),z.union([FiniteNumberSchema,z.string(),z.boolean()]))})
]);
export const MarketPremiumPerUnitSchema=availabilitySchema(z.strictObject({premiumPerUnit:NonNegativeNumberSchema,selection:z.enum(['BID','ASK','LAST','MID']),quoteRef:UuidSchema,marketTimestamp:availabilitySchema(UtcInstantSchema),capturedAt:UtcInstantSchema,provenance:QuotePriceProvenanceSchema}));
