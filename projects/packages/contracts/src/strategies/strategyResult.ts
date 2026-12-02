import {z} from 'zod';
import {quantResultSchema,availabilitySchema,BoundSchema,NonNegativeNumberSchema,FiniteNumberSchema} from '../common/index.js';
import {ScenarioResultSchema,PnlResultSchema,PositionGreeksResultSchema} from '../quant/index.js';
import {ReadyCompositionSchema} from './readiness.js';
import {FundingContextSchema} from './positions.js';
export const StrategyMetricsSchema=z.strictObject({maxProfit:availabilitySchema(BoundSchema),maxLoss:availabilitySchema(BoundSchema),breakevens:availabilitySchema(z.array(NonNegativeNumberSchema)),netEntryPremiumCashFlow:availabilitySchema(FiniteNumberSchema),exposures:availabilitySchema(z.array(PositionGreeksResultSchema))});
export const StrategyPayloadSchema=z.strictObject({composition:ReadyCompositionSchema,fundingContext:FundingContextSchema,metrics:StrategyMetricsSchema,scenarios:z.array(ScenarioResultSchema),pnl:availabilitySchema(PnlResultSchema),warnings:z.array(z.string())});
export const StrategyResultSchema=quantResultSchema(StrategyPayloadSchema).superRefine((x,ctx)=>{
 if(x.context.inputRef.kind!=='STRATEGY_COMPOSITION')ctx.addIssue({code:'custom',path:['context','inputRef'],message:'Referencia de estrategia requerida'});
 if(x.result.availability==='AVAILABLE'&&x.result.value.composition.compositionId!==x.context.inputRef.id)ctx.addIssue({code:'custom',path:['context','inputRef','id'],message:'Referencia de composición inconsistente'});
});
export type StrategyMetrics=z.infer<typeof StrategyMetricsSchema>;
export type StrategyPayload=z.infer<typeof StrategyPayloadSchema>;
export type StrategyResult=z.infer<typeof StrategyResultSchema>;
