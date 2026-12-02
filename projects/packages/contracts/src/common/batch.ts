import {z} from 'zod';
import {DomainFailureSchema} from './failures.js';
import {NonNegativeSafeIntegerSchema,PositiveSafeIntegerSchema} from './numbers.js';
export const ResourceKindSchema=z.enum(['ANALYSIS_DRAFT','STRATEGY_DEFINITION','USER_CONFIGURATION']);
export const BatchActionSchema=z.enum(['CREATE','UPDATE','DELETE']);
export const CorrelationKeySchema=z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);
export const BatchSizeSchema=PositiveSafeIntegerSchema.max(100);
export function batchRequestSchema<S extends z.ZodType>(payload:S){return z.strictObject({resource:ResourceKindSchema,action:BatchActionSchema,items:z.array(z.strictObject({correlationKey:CorrelationKeySchema,payload:payload.refine(x=>x!==undefined,'Payload presente requerido')})).min(1).max(100)}).superRefine((x,ctx)=>{const seen=new Set<string>();x.items.forEach((item,index)=>{if(seen.has(item.correlationKey))ctx.addIssue({code:'custom',path:['items',index,'correlationKey'],message:'Correlación duplicada'});seen.add(item.correlationKey);});});}
export const BatchEnvelopeSchema=batchRequestSchema(z.unknown());
export type BatchRequest<T>={resource:z.infer<typeof ResourceKindSchema>;action:z.infer<typeof BatchActionSchema>;items:{correlationKey:string;payload:T}[]};
export function batchResultSchema<S extends z.ZodType,E extends z.ZodType=typeof DomainFailureSchema>(data:S,error:E=DomainFailureSchema as unknown as E){
const outcome=z.discriminatedUnion('status',[
z.strictObject({correlationKey:CorrelationKeySchema,index:NonNegativeSafeIntegerSchema,status:z.literal('SUCCESS'),data:data.refine(x=>x!==null&&x!==undefined,'Data exitosa requerida'),error:z.null()}),
z.strictObject({correlationKey:CorrelationKeySchema,index:NonNegativeSafeIntegerSchema,status:z.literal('FAILURE'),data:z.null(),error})
]);
return z.strictObject({outcomes:z.array(outcome).min(1).max(100),total:BatchSizeSchema,succeeded:NonNegativeSafeIntegerSchema,failed:NonNegativeSafeIntegerSchema}).superRefine((x,ctx)=>{
if(x.total!==x.outcomes.length||x.succeeded!==x.outcomes.filter(o=>o.status==='SUCCESS').length||x.failed!==x.outcomes.filter(o=>o.status==='FAILURE').length)ctx.addIssue({code:'custom',path:['total'],message:'Contadores inconsistentes'});
const keys=new Set<string>();x.outcomes.forEach((o,index)=>{if(o.index!==index||keys.has(o.correlationKey))ctx.addIssue({code:'custom',path:['outcomes',index],message:'Orden/correlación inválidos'});keys.add(o.correlationKey);});
});
}
export function validateBatchCorrespondence(input:unknown,result:unknown):boolean{
const request=BatchEnvelopeSchema.safeParse(input),out=batchResultSchema(z.unknown()).safeParse(result);
return request.success&&out.success&&request.data.items.length===out.data.outcomes.length&&request.data.items.every((x,i)=>x.correlationKey===out.data.outcomes[i]?.correlationKey);
}
export type BatchOutcome<T>={correlationKey:string;index:number;status:'SUCCESS';data:T;error:null}|{correlationKey:string;index:number;status:'FAILURE';data:null;error:z.infer<typeof DomainFailureSchema>};
export type BatchResult<T>={outcomes:BatchOutcome<T>[];total:number;succeeded:number;failed:number};
