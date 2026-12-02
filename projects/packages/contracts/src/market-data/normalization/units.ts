import type {z} from 'zod';
import {FiniteNumberSchema,NonNegativeNumberSchema,available,unavailable,type Availability} from '../../common/index.js';
import {GREEK_UNITS,type GreeksPayloadSchema} from '../../quant/index.js';
import type {IssueLog} from './issues.js';
import {field,join,measure,record,type Measure,type Rec} from './reader.js';
type Greeks=z.infer<typeof GreeksPayloadSchema>;
export const GREEKS_BASIS='LONG_PER_UNIT_UNDERLYING';
export const THETA_DIRECTION='ADVANCE_VALUATION';
const PERCENT_DIVISOR=100;
const DAYS_PER_YEAR=365;
const GREEK_KEYS=['delta','gamma','theta','vega','rho'] as const;
// IV: FRACTION is kept, PERCENT is divided by 100 (QC-02).
export function readIv(log:IssueLog,value:unknown,path:string):number|undefined{
const m=measure(log,value,path,['FRACTION','PERCENT'],NonNegativeNumberSchema);
if(!m)return undefined;
return m.unit==='PERCENT'?m.value/PERCENT_DIVISOR:m.value;
}
function component(log:IssueLog,g:Rec,path:string,key:string,units:readonly string[],extra:readonly string[]=[]):Measure|undefined{
const value=field(log,g,path,key,false);
return value===undefined?undefined:measure(log,value,join(path,key),units,FiniteNumberSchema,extra);
}
const asGreek=(m:Measure|undefined,convert:(m:Measure)=>number):Availability<number>=>m===undefined?unavailable('NOT_PROVIDED'):available(convert(m));
// Greeks are LONG, per unit of underlying; converted to the fixed internal GREEK_UNITS (QC-03/QC-04). Signs are never inverted.
export function readGreeks(log:IssueLog,value:unknown,path:string):Greeks|undefined{
const g=record(log,value,path,['basis',...GREEK_KEYS]);
if(!g)return undefined;
const basis=field(log,g,path,'basis',true);
if(basis!==undefined&&basis!==GREEKS_BASIS)log.add(join(path,'basis'),typeof basis==='string'?'UNSUPPORTED_GREEKS_BASIS':'INVALID_VALUE');
if(!GREEK_KEYS.some(k=>Object.hasOwn(g,k)))log.add(path,'EMPTY_GREEKS');
const delta=component(log,g,path,'delta',['PER_UNIT_SPOT']);
const gamma=component(log,g,path,'gamma',['PER_CURRENCY']);
const vega=component(log,g,path,'vega',['PER_ABSOLUTE_IV','PER_PERCENTAGE_POINT']);
const rho=component(log,g,path,'rho',['PER_ABSOLUTE_RATE','PER_PERCENTAGE_POINT']);
const theta=component(log,g,path,'theta',['PER_YEAR','PER_CALENDAR_DAY'],['direction']);
if(theta){
const thetaPath=join(path,'theta');
const direction=field(log,theta.raw,thetaPath,'direction',true);
if(direction!==undefined&&direction!==THETA_DIRECTION)log.add(join(thetaPath,'direction'),typeof direction==='string'?'UNSUPPORTED_THETA_DIRECTION':'INVALID_VALUE');
}
return {
delta:asGreek(delta,m=>m.value),
gamma:asGreek(gamma,m=>m.value),
thetaPerDay:asGreek(theta,m=>m.unit==='PER_YEAR'?m.value/DAYS_PER_YEAR:m.value),
vegaPerPercentagePoint:asGreek(vega,m=>m.unit==='PER_ABSOLUTE_IV'?m.value/PERCENT_DIVISOR:m.value),
rhoPerPercentagePoint:asGreek(rho,m=>m.unit==='PER_ABSOLUTE_RATE'?m.value/PERCENT_DIVISOR:m.value),
units:{...GREEK_UNITS}
};
}
