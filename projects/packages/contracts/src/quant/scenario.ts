import { z } from 'zod';
import { UuidSchema,UtcInstantSchema,NonNegativeNumberSchema,availabilitySchema,quantResultSchema } from '../common/index.js';
import { PricingAssumptionsSchema } from './pricing.js';
import { PnlResultSchema,ValuationModeSchema } from './pnlResult.js';
import { GreeksResultSchema } from './greeks.js';
import { SECONDS_PER_ACT365_YEAR } from './valuation.js';
export const ScenarioInputSchema=z.strictObject({scenarioId:UuidSchema,scenarioAt:UtcInstantSchema,expirationAt:UtcInstantSchema,underlyingPrice:NonNegativeNumberSchema,valuationMode:ValuationModeSchema,assumptions:availabilitySchema(PricingAssumptionsSchema)}).superRefine((x,ctx)=>{
if(x.valuationMode==='MARK_TO_MARKET' && (x.assumptions.availability!=='AVAILABLE' || Date.parse(x.scenarioAt)>Date.parse(x.expirationAt)))ctx.addIssue({code:'custom',path:['assumptions'],message:'Valuación previa requiere supuestos y horizonte válido'});
if(x.valuationMode==='EXPIRY_PAYOFF' && Date.parse(x.scenarioAt)<Date.parse(x.expirationAt))ctx.addIssue({code:'custom',path:['scenarioAt'],message:'Payoff terminal no puede preceder expiración'});
if(x.valuationMode==='MARK_TO_MARKET'&&x.assumptions.availability==='AVAILABLE'){
 const years=(Date.parse(x.expirationAt)-Date.parse(x.scenarioAt))/1000/SECONDS_PER_ACT365_YEAR;
 if(Math.abs(x.assumptions.value.timeToExpiryYears-years)*SECONDS_PER_ACT365_YEAR>1+1e-7)ctx.addIssue({code:'custom',path:['assumptions','value','timeToExpiryYears'],message:'Tiempo inconsistente con fechas del escenario'});
}
}).transform(x=>x.valuationMode==='MARK_TO_MARKET'&&x.assumptions.availability==='AVAILABLE'?{...x,assumptions:{...x.assumptions,value:{...x.assumptions.value,timeToExpiryYears:(Date.parse(x.expirationAt)-Date.parse(x.scenarioAt))/1000/SECONDS_PER_ACT365_YEAR}}}:x);
export const ScenarioPayloadSchema=z.strictObject({scenario:ScenarioInputSchema,pnl:availabilitySchema(PnlResultSchema),greeks:availabilitySchema(GreeksResultSchema)});
export const ScenarioResultSchema=quantResultSchema(ScenarioPayloadSchema);
export type ScenarioResult=z.infer<typeof ScenarioResultSchema>;
