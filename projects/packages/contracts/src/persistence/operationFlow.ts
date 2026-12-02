import {z} from 'zod';
import {UuidSchema} from '../common/index.js';
import {DataStoreSchema} from './connections.js';
import {PersistenceFailureSchema} from './preconditions.js';
const stepBase={stepId:z.string().regex(/^[A-Z0-9_-]{1,64}$/),store:DataStoreSchema,role:z.enum(['PRIMARY','SECONDARY']),operation:z.string().regex(/^[A-Z0-9_-]{1,64}$/)};
export const OperationStepSchema=z.discriminatedUnion('status',[
 z.strictObject({...stepBase,status:z.enum(['PENDING','SUCCEEDED','NOT_ATTEMPTED']),error:z.null()}),
 z.strictObject({...stepBase,status:z.literal('FAILED'),error:PersistenceFailureSchema})
]);
export const OperationFlowSchema=z.strictObject({correlationId:UuidSchema,primaryStore:DataStoreSchema,steps:z.array(OperationStepSchema).min(1)}).superRefine((x,ctx)=>{
 const primary=x.steps.filter(s=>s.role==='PRIMARY');
 if(primary.length!==1||primary[0]?.store!==x.primaryStore)ctx.addIssue({code:'custom',path:['primaryStore'],message:'Almacén primario inconsistente'});
 if(new Set(x.steps.map(s=>s.stepId)).size!==x.steps.length)ctx.addIssue({code:'custom',path:['steps'],message:'Identidad de paso duplicada'});
});
export type OperationFlowContract=z.infer<typeof OperationFlowSchema>;
