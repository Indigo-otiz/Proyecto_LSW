import { z } from 'zod';
import { OptionContractSchema } from './option.js';
import { UuidSchema,UtcInstantSchema,NonNegativeNumberSchema,FiniteNumberSchema } from '../common/index.js';
export const SECONDS_PER_ACT365_YEAR=31_536_000;
export const ValuationInputShape=z.strictObject({inputId:UuidSchema,contract:OptionContractSchema,spot:NonNegativeNumberSchema,valuationAt:UtcInstantSchema,timeToExpiryYears:NonNegativeNumberSchema.optional(),volatilityAnnual:NonNegativeNumberSchema,riskFreeRateAnnual:FiniteNumberSchema,dividendYieldAnnual:NonNegativeNumberSchema});
export const ValuationInputSchema=ValuationInputShape.superRefine((x,ctx)=>{
const years=(Date.parse(x.contract.expirationAt)-Date.parse(x.valuationAt))/1000/SECONDS_PER_ACT365_YEAR;
if(years<0)ctx.addIssue({code:'custom',path:['contract','expirationAt'],message:'Expiración anterior a valuación'});
if(x.timeToExpiryYears!==undefined && Math.abs(x.timeToExpiryYears-years)*SECONDS_PER_ACT365_YEAR > 1+1e-7)ctx.addIssue({code:'custom',path:['timeToExpiryYears'],message:'Tiempo inconsistente con fechas'});
}).transform(x=>({...x,timeToExpiryYears:(Date.parse(x.contract.expirationAt)-Date.parse(x.valuationAt))/1000/SECONDS_PER_ACT365_YEAR}));
export type ValuationInput=z.infer<typeof ValuationInputSchema>;
export const QUANT_CONVENTIONS={volatility:'ANNUAL_FRACTION',rates:'CONTINUOUS_ANNUAL_FRACTION',time:'ACT_365_FIXED'} as const;
