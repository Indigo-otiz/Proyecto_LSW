import {z} from 'zod';
import {UuidSchema} from '@sixseven/contracts/common';
import {PublicErrorCodeSchema} from '@sixseven/contracts/rest';
import {ENVIRONMENT_KEYS} from './configuration.js';
export const SafeLogEventSchema=z.strictObject({level:z.enum(['info','warn','error']),action:z.enum(['START','START_FAILED','STOP','CONFIG_INVALID','REQUEST_ERROR','SHUTDOWN_TIMEOUT']),requestId:UuidSchema.optional(),code:PublicErrorCodeSchema.optional(),variables:z.array(z.enum(ENVIRONMENT_KEYS)).optional()});
export type SafeLogEvent=z.infer<typeof SafeLogEventSchema>;
export interface SafeLogger {log(event:unknown):void;}
export function createSafeLogger(sink:(event:SafeLogEvent)=>void=(event)=>console.log(JSON.stringify(event))):SafeLogger{
 return {log(input){
  const raw=typeof input==='object'&&input!==null?input as Record<string,unknown>:{};
  const selected=Object.fromEntries(['level','action','requestId','code','variables'].filter(k=>raw[k]!==undefined).map(k=>[k,raw[k]]));
  const parsed=SafeLogEventSchema.safeParse(selected);
  sink(parsed.success?parsed.data:{level:'error',action:'REQUEST_ERROR',code:'INTERNAL_ERROR'});
 }};
}
