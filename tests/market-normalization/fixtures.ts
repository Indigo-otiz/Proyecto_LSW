import {id} from '../fixtures.js';
export {id};
export const T0='2026-01-01T00:00:00.000Z';
export const usd=(value:number)=>({value,unit:'USD'});
export const envelope=(extra:Record<string,unknown>={})=>({payloadFormat:'SIXSEVEN_FIXTURE',payloadVersion:'1.0.0',fixtureId:'norm-fixture-1',provider:'ALPACA',profile:'PAPER',capturedAt:T0,asOf:T0,maxAgeSeconds:60,currency:'USD',underlyingSymbol:'SPY',...extra});
export const quoteIn=(n:number,extra:Record<string,unknown>={})=>({quoteId:id(n),bid:usd(1),ask:usd(2),marketTimestamp:T0,...extra});
export const optionIn=(n:number,extra:Record<string,unknown>={})=>({contractId:id(100+n),underlyingSymbol:'SPY',currency:'USD',optionType:'CALL',exerciseStyle:'EUROPEAN',strike:usd(100),expirationAt:'2027-01-01T00:00:00Z',multiplier:100,nativeSymbol:'SPY270101C00100000',quote:quoteIn(200+n),premiumSelection:'MID',...extra});
export const underlyingPayload=(quote:Record<string,unknown>={},env:Record<string,unknown>={})=>({...envelope(env),quote:quoteIn(1,quote)});
export const optionPayload=(option:Record<string,unknown>={},env:Record<string,unknown>={})=>({...envelope(env),option:optionIn(1,option)});
export const chainPayload=(contracts:unknown[]=[optionIn(1),optionIn(2,{strike:usd(110),optionType:'PUT'}),optionIn(3,{strike:usd(120)})],env:Record<string,unknown>={})=>({...envelope(env),snapshotId:id(50),contracts});
export const greeksIn=(extra:Record<string,unknown>={})=>({basis:'LONG_PER_UNIT_UNDERLYING',delta:{value:0.5,unit:'PER_UNIT_SPOT'},gamma:{value:0.02,unit:'PER_CURRENCY'},...extra});
export const deepFreeze=<T>(value:T):T=>{if(typeof value==='object'&&value!==null){for(const v of Object.values(value))deepFreeze(v);Object.freeze(value);}return value;};
// Independent literal expectations (design D3): input measure -> normalized value.
export const CONVERSION_TABLE:readonly {name:string;block:'iv'|'vega'|'rho'|'theta';input:Record<string,unknown>;expected:number}[]=[
{name:'IV 25 PERCENT',block:'iv',input:{value:25,unit:'PERCENT'},expected:0.25},
{name:'IV 0.25 FRACTION',block:'iv',input:{value:0.25,unit:'FRACTION'},expected:0.25},
{name:'IV 0 FRACTION',block:'iv',input:{value:0,unit:'FRACTION'},expected:0},
{name:'Vega 40 PER_ABSOLUTE_IV',block:'vega',input:{value:40,unit:'PER_ABSOLUTE_IV'},expected:0.4},
{name:'Vega 0.4 PER_PERCENTAGE_POINT',block:'vega',input:{value:0.4,unit:'PER_PERCENTAGE_POINT'},expected:0.4},
{name:'Rho 25 PER_ABSOLUTE_RATE',block:'rho',input:{value:25,unit:'PER_ABSOLUTE_RATE'},expected:0.25},
{name:'Theta -36.5 PER_YEAR',block:'theta',input:{value:-36.5,unit:'PER_YEAR',direction:'ADVANCE_VALUATION'},expected:-0.1},
{name:'Theta -0.1 PER_CALENDAR_DAY',block:'theta',input:{value:-0.1,unit:'PER_CALENDAR_DAY',direction:'ADVANCE_VALUATION'},expected:-0.1}
];
