import type {z} from 'zod';
import {UtcInstantSchema} from '../../common/index.js';
import type {IssueLog} from './issues.js';
export type Rec=Record<string,unknown>;
export const join=(base:string,key:string):string=>base===''?key:base+'.'+key;
const isRec=(v:unknown):v is Rec=>typeof v==='object'&&v!==null&&!Array.isArray(v);
export function record(log:IssueLog,value:unknown,path:string,allowed:readonly string[]):Rec|undefined{
if(value===null||value===undefined){log.add(path,'NULL_NOT_ALLOWED');return undefined;}
if(!isRec(value)){log.add(path,'INVALID_VALUE');return undefined;}
for(const key of Object.keys(value))if(!allowed.includes(key))log.add(join(path,key),'UNKNOWN_KEY');
return value;
}
// Omitting the key is the only way to express absence; null/undefined are present-but-invalid.
export function field(log:IssueLog,r:Rec,base:string,key:string,required:boolean):unknown{
const path=join(base,key);
if(!Object.hasOwn(r,key)){if(required)log.add(path,'REQUIRED');return undefined;}
const value=r[key];
if(value===null||value===undefined){log.add(path,'NULL_NOT_ALLOWED');return undefined;}
return value;
}
export function parse<S extends z.ZodType>(log:IssueLog,schema:S,value:unknown,path:string):z.output<S>|undefined{
if(value===undefined)return undefined;// already reported by field() as REQUIRED or NULL_NOT_ALLOWED
const result=schema.safeParse(value);
if(!result.success){log.add(path,'INVALID_VALUE');return undefined;}
return result.data;
}
export const instant=(log:IssueLog,value:unknown,path:string):string|undefined=>parse(log,UtcInstantSchema,value,path);
export interface Measure{readonly value:number;readonly unit:string;readonly raw:Rec}
export function measure(log:IssueLog,value:unknown,path:string,units:readonly string[],valueSchema:z.ZodType<number>,extraKeys:readonly string[]=[]):Measure|undefined{
if(typeof value==='number'){log.add(path,'UNIT_REQUIRED');return undefined;}
const r=record(log,value,path,['value','unit',...extraKeys]);
if(!r)return undefined;
const rawValue=field(log,r,path,'value',true);
const number=rawValue===undefined?undefined:parse(log,valueSchema,rawValue,join(path,'value'));
let unit:string|undefined;
if(!Object.hasOwn(r,'unit'))log.add(join(path,'unit'),'UNIT_REQUIRED');
else{
const rawUnit=field(log,r,path,'unit',false);
if(rawUnit!==undefined){
if(typeof rawUnit!=='string')log.add(join(path,'unit'),'INVALID_VALUE');
else if(!units.includes(rawUnit))log.add(join(path,'unit'),'UNKNOWN_UNIT');
else unit=rawUnit;
}
}
return number===undefined||unit===undefined?undefined:{value:number,unit,raw:r};
}
