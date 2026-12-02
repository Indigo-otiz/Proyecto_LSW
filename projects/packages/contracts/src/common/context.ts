import { z } from 'zod';
import { UuidSchema, UtcInstantSchema, ContractVersionSchema } from './identity.js';
import { CurrencySchema } from './currency.js';
import { availabilitySchema } from './availability.js';
export const UnderlyingSymbolSchema = z.string().regex(/^[A-Z][A-Z0-9.-]{0,19}$/);
export const CalculationProvenanceSchema = z.discriminatedUnion('kind', [
z.strictObject({kind:z.literal('ALGORITHM'),algorithmId:z.string().min(1),algorithmVersion:ContractVersionSchema}),
z.strictObject({kind:z.literal('PROVIDER'),providerId:z.enum(['ALPACA','IBKR','WEBULL']),snapshotRef:UuidSchema,normalizationVersion:ContractVersionSchema}),
z.strictObject({kind:z.literal('FIXTURE'),fixtureId:z.string().min(1)}),
z.strictObject({kind:z.literal('NONE'),reason:z.enum(['NOT_IMPLEMENTED','NOT_APPLICABLE'])})
]);
export const ResultContextSchema = z.strictObject({
inputId:UuidSchema, inputRef:z.strictObject({kind:z.enum(['OPTION_CONTRACT','STRATEGY_COMPOSITION']),id:UuidSchema}),
instrument:z.strictObject({underlyingSymbol:UnderlyingSymbolSchema}),
valuationAt:UtcInstantSchema,currency:CurrencySchema,contractVersion:ContractVersionSchema,calculationProvenance:CalculationProvenanceSchema
});
export function quantResultSchema<S extends z.ZodType>(payload:S) { return z.strictObject({context:ResultContextSchema,result:availabilitySchema(payload)}); }
export type ResultContext=z.infer<typeof ResultContextSchema>;
