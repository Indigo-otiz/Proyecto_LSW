import { z } from 'zod';
export const UnavailableReasonCodeSchema = z.enum(['NOT_PROVIDED','NOT_APPLICABLE','NOT_IMPLEMENTED','UNSUPPORTED_MODEL','INVALID_INPUT','INVALID_DATA','STALE_DATA','NO_SOLUTION','NON_CONVERGENCE','DEPENDENCY_UNAVAILABLE']);
export const UnavailableReasonSchema = z.strictObject({ code: UnavailableReasonCodeSchema, message: z.string().max(200).optional() });
export function availabilitySchema<S extends z.ZodType>(valueSchema: S) {
return z.discriminatedUnion('availability', [
z.strictObject({ availability: z.literal('AVAILABLE'), value: valueSchema.refine((v) => v !== null && v !== undefined, 'Valor disponible requerido'), reason: z.null() }),
z.strictObject({ availability: z.literal('UNAVAILABLE'), value: z.null(), reason: UnavailableReasonSchema })
]);
}
export type Availability<T> = {availability:'AVAILABLE';value:T;reason:null} | {availability:'UNAVAILABLE';value:null;reason:{code:z.infer<typeof UnavailableReasonCodeSchema>;message?:string}};
export function available<T>(value:T): Availability<NonNullable<T>> { if(value===null||value===undefined)throw new Error('Valor disponible requerido');return {availability:'AVAILABLE',value:value as NonNullable<T>,reason:null}; }
export function unavailable(code:z.infer<typeof UnavailableReasonCodeSchema>): Availability<never> { return {availability:'UNAVAILABLE',value:null,reason:{code}}; }
