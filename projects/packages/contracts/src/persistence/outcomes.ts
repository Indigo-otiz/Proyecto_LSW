import {z} from 'zod';
import {PersistenceFailureSchema,type PersistenceFailure} from './preconditions.js';
export const PersistenceSuccessStatusSchema=z.enum(['FOUND','PAGE','CREATED','UPDATED','DELETED']);
export function persistenceOutcomeSchema<S extends z.ZodType>(data:S){return z.discriminatedUnion('status',[
 z.strictObject({status:PersistenceSuccessStatusSchema,data:data.refine(x=>x!==null&&x!==undefined,'Dato exitoso requerido'),error:z.null()}),
 z.strictObject({status:z.literal('FAILURE'),data:z.null(),error:PersistenceFailureSchema})
]);}
export type PersistenceOutcome<T,S extends z.infer<typeof PersistenceSuccessStatusSchema>=z.infer<typeof PersistenceSuccessStatusSchema>>={status:S;data:T;error:null}|{status:'FAILURE';data:null;error:PersistenceFailure};
