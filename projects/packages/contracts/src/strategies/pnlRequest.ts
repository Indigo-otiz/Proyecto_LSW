import {z} from 'zod';
import {UuidSchema,UtcInstantSchema,ContractVersionSchema,NonNegativeMoneySchema} from '../common/index.js';
import {ScenarioInputSchema} from '../quant/index.js';
import {ReadyCompositionSchema} from './readiness.js';
export const PnlRequestSchema=z.strictObject({inputId:UuidSchema,composition:ReadyCompositionSchema,valuationAt:UtcInstantSchema,fees:NonNegativeMoneySchema,scenarios:z.array(ScenarioInputSchema).min(1),contractVersion:ContractVersionSchema}).superRefine((x,ctx)=>{
 x.composition.legs.forEach((leg,index)=>{if(leg.entryPremiumPerUnit.availability!=='AVAILABLE')ctx.addIssue({code:'custom',path:['composition','legs',index,'entryPremiumPerUnit'],message:'P&L requiere prima de entrada explícita'});});
 if(x.composition.underlyingPosition.availability==='AVAILABLE'&&x.composition.underlyingPosition.value.costBasisPerUnit.availability!=='AVAILABLE')ctx.addIssue({code:'custom',path:['composition','underlyingPosition'],message:'P&L requiere costo base explícito'});
});
export type PnlRequest=z.infer<typeof PnlRequestSchema>;
