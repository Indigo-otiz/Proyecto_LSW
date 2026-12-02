import {z} from 'zod';
import {PositiveSafeIntegerSchema} from '@sixseven/contracts/common';
import type {EnvironmentInput} from './envLoader.js';
export const DEFAULT_JSON_PAYLOAD_MAX_BYTES=1_048_576;
export function envInteger(defaultValue:number,max=Number.MAX_SAFE_INTEGER){
 return z.preprocess(x=>x===undefined?String(defaultValue):x,z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(PositiveSafeIntegerSchema.max(max)));
}
export const BaseEnvironmentSchema=z.strictObject({NODE_ENV:z.enum(['development','test','production']).default('development'),PORT:envInteger(3000,65535),HOST:z.string().min(1).default('0.0.0.0'),LOG_LEVEL:z.enum(['debug','info','warn','error']).default('info'),JSON_PAYLOAD_MAX_BYTES:envInteger(DEFAULT_JSON_PAYLOAD_MAX_BYTES)});
export class ConfigurationError extends Error {
 readonly variables:readonly string[];
 constructor(variables:string[]){super('Configuración inválida: '+variables.join(', '));this.name='ConfigurationError';this.variables=Object.freeze([...variables]);}
}
export function deepFreeze<T>(value:T):Readonly<T>{if(value!==null&&typeof value==='object'){for(const child of Object.values(value))deepFreeze(child);Object.freeze(value);}return value;}
export const BASE_ENVIRONMENT_KEYS=Object.keys(BaseEnvironmentSchema.shape);
export function parseBaseConfiguration(input:EnvironmentInput){
 const selected=Object.fromEntries(BASE_ENVIRONMENT_KEYS.filter(k=>input[k]!==undefined).map(k=>[k,input[k]]));
 const result=BaseEnvironmentSchema.safeParse(selected);
 if(!result.success)throw new ConfigurationError([...new Set(result.error.issues.map(x=>String(x.path[0])))]);
 const x=result.data;
 return deepFreeze({nodeEnv:x.NODE_ENV,port:x.PORT,host:x.HOST,logLevel:x.LOG_LEVEL,jsonPayloadMaxBytes:x.JSON_PAYLOAD_MAX_BYTES});
}
export type BaseAppConfig=ReturnType<typeof parseBaseConfiguration>;
