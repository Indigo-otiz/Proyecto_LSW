import {it,expect,describe} from 'vitest';
import * as m from '@sixseven/contracts/market-data';
import {GREEK_UNITS} from '@sixseven/contracts/quant';
import {id,usd,optionIn,optionPayload,underlyingPayload,quoteIn,greeksIn,CONVERSION_TABLE} from './fixtures.js';
const issues=(r:{error:unknown})=>((r.error as {details:{issues:{path:string;code:string}[]}}).details.issues);
const option=(extra:Record<string,unknown>={},env:Record<string,unknown>={})=>{const r=m.normalizeOptionContract(optionPayload(extra,env));if(r.status!=='SUCCESS')throw new Error('expected SUCCESS: '+JSON.stringify(r.error));return r.data;};
const failure=(extra:Record<string,unknown>)=>m.normalizeOptionContract(optionPayload(extra));
const reasons=(r:ReturnType<typeof failure>)=>r.status==='FAILURE'?issues(r).map(i=>({...i,path:i.path.replace(/^option\./,'')})):[];
describe('MN-03/MN-04 unit conversions (design D3 table)',()=>{
for(const row of CONVERSION_TABLE)it(row.name,()=>{
const data=row.block==='iv'?option({iv:row.input}):option({greeks:greeksIn({[row.block]:row.input})});
const actual=row.block==='iv'?data.volatilityAnnual.value:(data.greeks.value as Record<string,{value:number}>)[{vega:'vegaPerPercentagePoint',rho:'rhoPerPercentagePoint',theta:'thetaPerDay'}[row.block as 'vega'|'rho'|'theta']]?.value;
expect(Math.abs((actual as number)-row.expected)).toBeLessThan(1e-12);
});
it('keeps Theta sign negative and exposes the fixed internal units',()=>{
const data=option({greeks:greeksIn({theta:{value:-36.5,unit:'PER_YEAR',direction:'ADVANCE_VALUATION'}})});
const g=data.greeks.value!;
expect(g.thetaPerDay.value).toBeLessThan(0);
expect(g.units).toEqual(GREEK_UNITS);
expect(g.delta.value).toBe(0.5);
expect(g.gamma.value).toBe(0.02);
expect(m.NormalizedOptionSchema.safeParse(data).success).toBe(true);
});
it('rejects present-but-invalid IV by rejecting the whole contract',()=>{
expect(reasons(failure({iv:{value:25}}))).toEqual([{path:'iv.unit',code:'UNIT_REQUIRED'}]);
expect(reasons(failure({iv:25}))).toEqual([{path:'iv',code:'UNIT_REQUIRED'}]);
expect(reasons(failure({iv:{value:-1,unit:'FRACTION'}}))).toEqual([{path:'iv.value',code:'INVALID_VALUE'}]);
expect(reasons(failure({iv:{value:25,unit:'BPS'}}))).toEqual([{path:'iv.unit',code:'UNKNOWN_UNIT'}]);
expect(reasons(failure({iv:{value:Number.NaN,unit:'FRACTION'}}))).toEqual([{path:'iv.value',code:'INVALID_VALUE'}]);
expect(reasons(failure({iv:{unit:'FRACTION'}}))).toEqual([{path:'iv.value',code:'REQUIRED'}]);
});
it('rejects present-but-invalid Greeks without inverting or dropping them',()=>{
expect(reasons(failure({greeks:greeksIn({theta:{value:-36.5,unit:'PER_YEAR',direction:'REMAINING_TIME'}})}))).toEqual([{path:'greeks.theta.direction',code:'UNSUPPORTED_THETA_DIRECTION'}]);
expect(reasons(failure({greeks:greeksIn({theta:{value:-1,unit:'PER_YEAR'}})}))).toEqual([{path:'greeks.theta.direction',code:'REQUIRED'}]);
expect(reasons(failure({greeks:greeksIn({vega:{value:40}})}))).toEqual([{path:'greeks.vega.unit',code:'UNIT_REQUIRED'}]);
expect(reasons(failure({greeks:greeksIn({vega:{value:Number.POSITIVE_INFINITY,unit:'PER_ABSOLUTE_IV'}})}))).toEqual([{path:'greeks.vega.value',code:'INVALID_VALUE'}]);
expect(reasons(failure({greeks:greeksIn({rho:{value:1,unit:'PER_PERCENT'}})}))).toEqual([{path:'greeks.rho.unit',code:'UNKNOWN_UNIT'}]);
expect(reasons(failure({greeks:greeksIn({delta:{value:0.5,unit:'PER_PERCENTAGE_POINT'}})}))).toEqual([{path:'greeks.delta.unit',code:'UNKNOWN_UNIT'}]);
expect(reasons(failure({greeks:greeksIn({basis:'POSITION_EXPOSURE'})}))).toEqual([{path:'greeks.basis',code:'UNSUPPORTED_GREEKS_BASIS'}]);
expect(reasons(failure({greeks:{delta:{value:0.5,unit:'PER_UNIT_SPOT'}}}))).toEqual([{path:'greeks.basis',code:'REQUIRED'}]);
expect(reasons(failure({greeks:{basis:'LONG_PER_UNIT_UNDERLYING'}}))).toEqual([{path:'greeks',code:'EMPTY_GREEKS'}]);
});
it('does not validate financial plausibility beyond the contract (gamma negative passes)',()=>{
expect(option({greeks:greeksIn({gamma:{value:-1,unit:'PER_CURRENCY'}})}).greeks.value!.gamma.value).toBe(-1);
});
it('rejects prices with unknown units or negative values',()=>{
expect(reasons(failure({quote:quoteIn(201,{bid:{value:100,unit:'USD_CENTS'}})}))).toEqual([{path:'quote.bid.unit',code:'UNKNOWN_UNIT'}]);
expect(reasons(failure({quote:quoteIn(201,{bid:1})}))).toEqual([{path:'quote.bid',code:'UNIT_REQUIRED'}]);
expect(reasons(failure({quote:quoteIn(201,{ask:usd(-1)})}))).toEqual([{path:'quote.ask.value',code:'INVALID_VALUE'}]);
expect(reasons(failure({strike:usd(0)}))).toEqual([{path:'strike.value',code:'INVALID_VALUE'}]);
});
});
describe('MN-05 absent data and explicit null',()=>{
const na={availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'}};
it('maps omitted fields to UNAVAILABLE NOT_PROVIDED and keeps the rest intact',()=>{
const data=option({quote:quoteIn(201,{})});
expect(data.volatilityAnnual).toEqual(na);
expect(data.greeks).toEqual(na);
expect(data.quote.last).toEqual(na);
expect(data.quote.bid.value).toBe(1);
expect(data.quote.ask.value).toBe(2);
});
it('represents partial Greeks as AVAILABLE with omitted components NOT_PROVIDED',()=>{
const g=option({greeks:greeksIn()}).greeks;
expect(g.availability).toBe('AVAILABLE');
expect(g.value!.delta.value).toBe(0.5);
expect(g.value!.gamma.value).toBe(0.02);
for(const k of ['thetaPerDay','vegaPerPercentagePoint','rhoPerPercentagePoint'] as const)expect(g.value![k]).toEqual(na);
});
it('rejects explicit null and undefined values instead of treating them as absent',()=>{
expect(reasons(failure({iv:null}))).toEqual([{path:'iv',code:'NULL_NOT_ALLOWED'}]);
expect(reasons(failure({greeks:null}))).toEqual([{path:'greeks',code:'NULL_NOT_ALLOWED'}]);
expect(reasons(failure({greeks:greeksIn({rho:null})}))).toEqual([{path:'greeks.rho',code:'NULL_NOT_ALLOWED'}]);
expect(reasons(failure({quote:quoteIn(201,{last:null})}))).toEqual([{path:'quote.last',code:'NULL_NOT_ALLOWED'}]);
expect(reasons(failure({iv:undefined}))).toEqual([{path:'iv',code:'NULL_NOT_ALLOWED'}]);
});
it('never substitutes zero or another field for an omitted value',()=>{
const data=option({quote:{quoteId:id(201),marketTimestamp:'2026-01-01T00:00:00Z'},premiumSelection:'BID'});
expect(data.quote.bid).toEqual(na);
expect(data.quote.ask).toEqual(na);
expect(data.quote.marketPremiumPerUnit).toEqual(na);
});
});
describe('MN-06 selected premium and derived MID',()=>{
it('selects BID, ASK and LAST observed values with quoteRef',()=>{
const quote=quoteIn(201,{last:usd(1.7)});
for(const [selection,expected] of [['BID',1],['ASK',2],['LAST',1.7]] as const){
const p=option({quote,premiumSelection:selection}).quote.marketPremiumPerUnit;
expect(p.availability).toBe('AVAILABLE');
expect(p.value).toMatchObject({premiumPerUnit:expected,selection,quoteRef:id(201),capturedAt:'2026-01-01T00:00:00.000Z',provenance:{kind:'FIXTURE',fixtureId:'norm-fixture-1'}});
}
});
it('derives MID as 1.5 from bid 1 and ask 2, keeping observed bid and ask',()=>{
const q=option({premiumSelection:'MID'}).quote;
expect(q.marketPremiumPerUnit.value).toMatchObject({premiumPerUnit:1.5,selection:'MID'});
expect(q.bid.value).toBe(1);
expect(q.ask.value).toBe(2);
});
it('does not choose a premium by default',()=>{
const {premiumSelection,...rest}=optionIn(1);void premiumSelection;
const r=m.normalizeOptionContract({...optionPayload(),option:rest});
if(r.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(r.data.quote.marketPremiumPerUnit.reason?.code).toBe('NOT_PROVIDED');
});
it('rejects an unknown selection',()=>{
expect(reasons(failure({premiumSelection:'VWAP'}))).toEqual([{path:'premiumSelection',code:'INVALID_VALUE'}]);
});
it('does not allow MID without both sides, nor substitute ask or last',()=>{
const noAsk=option({quote:{quoteId:id(201),bid:usd(1),last:usd(1.7)},premiumSelection:'MID'});
expect(noAsk.quote.marketPremiumPerUnit.reason?.code).toBe('NOT_PROVIDED');
const noBid=option({quote:{quoteId:id(201),ask:usd(2),last:usd(1.7)},premiumSelection:'BID'});
expect(noBid.quote.marketPremiumPerUnit.reason?.code).toBe('NOT_PROVIDED');
});
it('marks every selection INVALID_DATA when bid exceeds ask, keeping both values',()=>{
for(const selection of ['BID','ASK','MID']){
const q=option({quote:quoteIn(201,{bid:usd(3),ask:usd(2)}),premiumSelection:selection}).quote;
expect(q.quality).toBe('INVALID');
expect(q.bid.value).toBe(3);
expect(q.ask.value).toBe(2);
expect(q.marketPremiumPerUnit.reason?.code).toBe('INVALID_DATA');
}
});
it('does not overflow when deriving MID from very large values',()=>{
const big=Number.MAX_VALUE;
const p=option({quote:quoteIn(201,{bid:usd(big),ask:usd(big)}),premiumSelection:'MID'}).quote.marketPremiumPerUnit;
expect(p.value!.premiumPerUnit).toBe(big);
});
});
describe('MN-08 quality and freshness',()=>{
const fresh=(marketTimestamp:string)=>m.normalizeUnderlyingQuote(underlyingPayload({marketTimestamp}));
it('derives FRESH, STALE and UNKNOWN from explicit instants only',()=>{
const cases:[string,string][]=[['2025-12-31T23:59:30Z','FRESH'],['2025-12-31T23:59:00Z','FRESH'],['2025-12-31T23:58:00Z','STALE'],['2026-01-01T00:00:30Z','UNKNOWN']];
for(const [ts,expected] of cases){const r=fresh(ts);if(r.status!=='SUCCESS')throw new Error('expected SUCCESS');expect(r.data.marketMetadata.freshness).toBe(expected);expect(r.data.bid.value).toBe(1);}
const {marketTimestamp,...noTs}=quoteIn(1);void marketTimestamp;
const absent=m.normalizeUnderlyingQuote({...underlyingPayload(),quote:noTs});
if(absent.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(absent.data.marketMetadata.freshness).toBe('UNKNOWN');
expect(absent.data.marketTimestamp.reason?.code).toBe('NOT_PROVIDED');
});
it('keeps stale data values and marks quality VALID',()=>{
const r=fresh('2025-12-31T23:58:00Z');
if(r.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(r.data.quality).toBe('VALID');
expect(r.data.marketMetadata.freshness).toBe('STALE');
});
it('marks bid 3 / ask 2 INVALID, equal bid and ask VALID',()=>{
const inverted=m.normalizeUnderlyingQuote(underlyingPayload({bid:usd(3),ask:usd(2)}));
if(inverted.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect([inverted.data.quality,inverted.data.bid.value,inverted.data.ask.value]).toEqual(['INVALID',3,2]);
const equal=m.normalizeUnderlyingQuote(underlyingPayload({bid:usd(2),ask:usd(2)}));
expect(equal.status==='SUCCESS'&&equal.data.quality).toBe('VALID');
});
});
