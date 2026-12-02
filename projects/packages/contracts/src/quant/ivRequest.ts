import { z } from 'zod';
import { ValuationInputShape,SECONDS_PER_ACT365_YEAR } from './valuation.js';
import { NonNegativeNumberSchema,PositiveNumberSchema,PositiveSafeIntegerSchema,ContractVersionSchema } from '../common/index.js';
export const SolverOptionsSchema=z.strictObject({priceTolerance:PositiveNumberSchema,volatilityTolerance:PositiveNumberSchema,maxIterations:PositiveSafeIntegerSchema,bracket:z.strictObject({low:PositiveNumberSchema,high:PositiveNumberSchema}).refine(x=>x.high>x.low,'Bracket inválido').optional()});
export const IvValuationSchema=ValuationInputShape.omit({volatilityAnnual:true}).superRefine((x,ctx)=>{
const time=(Date.parse(x.contract.expirationAt)-Date.parse(x.valuationAt))/1000/SECONDS_PER_ACT365_YEAR;
if(time<0)ctx.addIssue({code:'custom',path:['contract','expirationAt'],message:'Expiración anterior a valuación'});
if(x.timeToExpiryYears!==undefined && Math.abs(x.timeToExpiryYears-time)*SECONDS_PER_ACT365_YEAR>1+1e-7)ctx.addIssue({code:'custom',path:['timeToExpiryYears'],message:'Tiempo inconsistente'});
}).transform(x=>({...x,timeToExpiryYears:(Date.parse(x.contract.expirationAt)-Date.parse(x.valuationAt))/1000/SECONDS_PER_ACT365_YEAR}));
export const ImpliedVolatilityRequestSchema=z.strictObject({valuation:IvValuationSchema,targetPremiumPerUnit:NonNegativeNumberSchema,targetPriceSource:z.enum(['INPUT','BID','ASK','LAST','MID']),solverOptions:SolverOptionsSchema,contractVersion:ContractVersionSchema});
export type ImpliedVolatilityRequest=z.infer<typeof ImpliedVolatilityRequestSchema>;
