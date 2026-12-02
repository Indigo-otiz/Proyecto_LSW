import { z } from 'zod';
import { quantResultSchema,availabilitySchema,NonNegativeNumberSchema,NonNegativeSafeIntegerSchema } from '../common/index.js';
export const IvDiagnosticsSchema=z.strictObject({iterations:NonNegativeSafeIntegerSchema,residual:NonNegativeNumberSchema});
export const ImpliedVolatilityResultSchema=quantResultSchema(z.strictObject({volatilityAnnual:NonNegativeNumberSchema})).extend({diagnostics:availabilitySchema(IvDiagnosticsSchema)}).superRefine((x,ctx)=>{
if(x.result.availability==='UNAVAILABLE' && !['NO_SOLUTION','NON_CONVERGENCE','NOT_IMPLEMENTED','INVALID_INPUT','UNSUPPORTED_MODEL','DEPENDENCY_UNAVAILABLE'].includes(x.result.reason.code))ctx.addIssue({code:'custom',path:['result','reason','code'],message:'Razón de IV inválida'});
});
export type ImpliedVolatilityResult=z.infer<typeof ImpliedVolatilityResultSchema>;
