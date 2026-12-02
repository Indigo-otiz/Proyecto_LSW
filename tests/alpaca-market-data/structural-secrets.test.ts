import {it,expect,vi} from 'vitest';
import {inspect} from 'node:util';
import {UnderlyingQuoteSchema,NormalizedOptionSchema,OptionChainSchema} from '@sixseven/contracts/market-data';
import {available} from '@sixseven/contracts/common';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {protectPublicOutcome} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/egress.js';
import {configured,descriptor,registry,query,jsonResponse} from './support.js';

const uuid='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',symbol='SPYCALL';
const timeFor=(secret:string)=>secret==='22'?'3333-11-11T11:11:11.111Z':secret==='1'||secret==='-1'?'2222-02-22T22:22:22.222Z':'3333-11-22T22:22:22.222Z';
const configuration=(secret:string)=>configured({ALPACA_API_SECRET_KEY:secret});
const credentials=(secret:string)=>getAlpacaCredentials(configuration(secret))!;
const make=(secret:string,payload:unknown,status=200,headers:Record<string,string>={})=>{
 const at=timeFor(secret),c=configuration(secret),row={...descriptor(symbol),contract:{...descriptor(symbol).contract,contractId:uuid,expirationAt:at}};
 const fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload,status,headers));
 return {credentials:getAlpacaCredentials(c)!,fetcher,ctx:{asOf:at,maxAgeSeconds:22,premiumSelection:'MID' as const},port:createAlpacaMarketDataAdapter({configuration:c,registry:registry([row]),observations:{capture:()=>({capturedAt:at,sourceRef:uuid,snapshotId:uuid}),quoteId:()=>uuid},http:{fetch:fetcher}})};
};
const protectedText=(out:unknown,secret:string)=>{expect(JSON.stringify(out)).not.toContain(secret);expect(inspect(out,{depth:30})).not.toContain(secret);};
const positiveZero=(value:unknown)=>{expect(value).toBe(0);expect(Object.is(value,-0)).toBe(false);expect(Object.is(value,+0)).toBe(true);};

it.each([['one',1],['one-point-zero',1.0],['negative-one',-1],['zero',0],['signed-zero',-0],['fraction',1.25]] as const)('W4-01/AMD-05 secret one permits numeric %s without conversion',(_,value)=>{
 const input={status:'SUCCESS' as const,data:{value},error:null},out=protectPublicOutcome(input,credentials('1'));
 expect(out.status).toBe('SUCCESS');expect(typeof out.data?.value).toBe('number');expect(Object.is(out.data?.value,value===0?0:value)).toBe(true);expect(Object.is(input.data.value,value)).toBe(true);
});
it.each([['0',0],['1',1],['-1',-1],['1.25',1.25],['-0',-0]] as const)('W4-01/AMD-05 numeric material matching secret %s stays typed in nested arrays and metadata', (secret,value)=>{
 const c=credentials(secret),out=protectPublicOutcome({status:'SUCCESS',data:{array:[value,{metadata:{amount:value}},true,false,null,undefined],provenance:{magnitude:value}},error:null},c);
 expect(out.status).toBe('SUCCESS');if(out.status!=='SUCCESS')throw new Error('Expected structural outcome');
 for(const number of [out.data.array[0],(out.data.array[1] as {metadata:{amount:number}}).metadata.amount,out.data.provenance.magnitude])expect(Object.is(number,value===0?0:value)).toBe(true);
 expect(out.data.array.slice(2)).toEqual([true,false,null,undefined]);
 if(secret==='-0'){positiveZero(out.data.array[0]);protectedText(out,secret);}
});
it.each(['0','1','-1','1.25','-0'])('W4-01/AMD-16 homonymous free string %s stays protected in nested values',secret=>{
 const c=credentials(secret);
 for(const data of [{text:secret},{metadata:{nested:[{sourceRef:secret}]}},{provenance:{sourceRef:secret}}]){
  const out=protectPublicOutcome({status:'SUCCESS',data,error:null},c);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');expect(out.data).toBeNull();protectedText(out,secret);
 }
});
it.each(['true','false','null','undefined'])('W4-01/AMD-16 nontextual scalar and array positions are not the string %s',secret=>{
 const out=protectPublicOutcome({status:'SUCCESS',data:[true,false,null,undefined,0,1],error:null},credentials(secret));expect(out.status).toBe('SUCCESS');expect(out.data).toEqual([true,false,null,undefined,0,1]);
 expect(protectPublicOutcome({status:'SUCCESS',data:{text:secret},error:null},credentials(secret)).error?.reasonCode).toBe('INVALID_RESPONSE');
});
const publicCases=[['0',0],['1',1],['1.25',1.25],['-0',-0]] as const;
for(const capability of ['stock','contract','chain'] as const)it.each(publicCases)('W4-01/AMD-05 '+capability+' quote with secret %s preserves observed number',async(secret,value)=>{
 const quote={latestQuote:{bp:value,ap:value}},body=capability==='stock'?quote:{snapshots:{[symbol]:quote}},a=make(secret,body);
 // Raw -0 transport is separately covered by C3-01; this checks cross-type
 // collisions after safe HTTP projection, through all existing normalizers.
 const out=capability==='stock'?await a.port.getUnderlyingQuote(query(),a.ctx):capability==='contract'?await a.port.getOptionContract({...query(),contractId:uuid},a.ctx):await a.port.getOptionChain(query(),a.ctx);
 expect(out.status).toBe('SUCCESS');expect(a.fetcher).toHaveBeenCalledTimes(1);
 if(out.status!=='SUCCESS')throw new Error('Expected observed quote');
 const q=capability==='stock'?UnderlyingQuoteSchema.parse(out.data):capability==='contract'?NormalizedOptionSchema.parse(out.data).quote:OptionChainSchema.parse(out.data).contracts[0]!.quote;
 expect(Object.is(q.bid.value,value===0?0:value)).toBe(true);expect(Object.is(q.ask.value,value===0?0:value)).toBe(true);expect(q.last.availability).toBe('UNAVAILABLE');
 if(capability==='chain'){expect(out.diagnostics?.accepted).toBe(1);expect(out.diagnostics?.rejected).toBe(0);}
});
it('W4-01/AMD-05 a valid numeric context matching a secret passes preflight without coercion',async()=>{
 const a=make('22',{latestQuote:{bp:2,ap:3}}),out=await a.port.getUnderlyingQuote(query(),a.ctx);expect(out.status).toBe('SUCCESS');if(out.status==='SUCCESS')expect(out.data.marketMetadata.maxAgeSeconds).toBe(22);expect(a.fetcher).toHaveBeenCalledTimes(1);
});
it('W4-01/AMD-05 negative prices remain invalid despite textual numeric secrets',async()=>{
 const a=make('-1',{latestQuote:{bp:-1,ap:2}}),out=await a.port.getUnderlyingQuote(query(),a.ctx);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');expect(a.fetcher).toHaveBeenCalledTimes(1);
});
it.each(['bid','ask','value','availability','reason','marketMetadata','provenance','sourceRef','status','data','error'])('W4-01/AMD-16 schema-owned key %s is trusted only in its structural position',async secret=>{
 const a=make(secret,{latestQuote:{bp:2,ap:3}}),out=await a.port.getUnderlyingQuote(query(),a.ctx);expect(out.status).toBe('SUCCESS');
 const dynamic=protectPublicOutcome({status:'SUCCESS',data:{[secret]:'unrelated'},error:null},a.credentials);
 // The dynamic key is discarded. Owned failure keys such as status/error/
 // reasonCode still appear by protocol and are not echoes of private input.
 expect(dynamic).toEqual({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'INVALID_RESPONSE'}});
});
it.each(['0','1','-1','1.25'])('W4-01/AMD-16 dynamic property key %s is textual while array indices are structural',secret=>{
 const c=credentials(secret),out=protectPublicOutcome({status:'SUCCESS',data:{[secret]:7},error:null},c);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');protectedText(out,secret);
 expect(protectPublicOutcome({status:'SUCCESS',data:[7,8],error:null},c).status).toBe('SUCCESS');
 const array:number[]=[];Object.defineProperty(array,'private-'+secret,{value:7,enumerable:true});
 expect(protectPublicOutcome({status:'SUCCESS',data:array,error:null},c).error?.reasonCode).toBe('INVALID_RESPONSE');
});
it.each(['0','1','-1','1.25'])('W4-01/AMD-16 remote string %s in ignored fields still cannot echo private text',async secret=>{
 const a=make(secret,{latestQuote:{bp:2,ap:3},free:{text:secret}}),out=await a.port.getUnderlyingQuote(query(),a.ctx);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');protectedText(out,secret);
});
it.each(['0','1','-1','1.25'])('W4-01/AMD-16 provider token string %s remains private and rejected',async secret=>{
 const a=make(secret,{snapshots:{},next_page_token:secret}),out=await a.port.getOptionChain(query(),a.ctx);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');protectedText(out,secret);
});
it('W4-01/AMD-16 text in query context and sourceRef remains protected',async()=>{
 const c=credentials('123');for(const data of [{symbol:'A123'},{query:{value:'123'}},{capture:{at:'123'}},{context:{value:'123'}},{provenance:{sourceRef:'123'}},{diagnostics:{free:'123'}},{error:{free:'123'}}])expect(protectPublicOutcome({status:'SUCCESS',data,error:null},c).error?.reasonCode).toBe('INVALID_RESPONSE');
 const a=make('123',{latestQuote:{bp:2,ap:3}}),out=await a.port.getUnderlyingQuote(query({underlyingSymbol:'A123'}),a.ctx);expect(out.error?.reasonCode).toBe('INVALID_REQUEST');expect(a.fetcher).not.toHaveBeenCalled();
});
it('W4-01/AMD-16 exact substrings and known eight-character prefixes retain their policy',()=>{
 const marker='WFOUR_SYNTHETIC_PRIVATE_TEXT',c=credentials(marker);
 for(const text of [marker,'before-'+marker+'-after',marker.slice(0,8),'prefix-'+marker.slice(0,8)])expect(protectPublicOutcome({status:'SUCCESS',data:{text},error:null},c).error?.reasonCode).toBe('INVALID_RESPONSE');
 for(const text of [marker.slice(0,7),'looks-like-api-key','ordinary secret label'])expect(protectPublicOutcome({status:'SUCCESS',data:{text},error:null},c).status).toBe('SUCCESS');
});
it('W4-01/AMD-16 structural traversal never invokes accessors proxy traps toJSON or toString for matching',()=>{
 const marker='WFOUR_PRIVATE_CALLBACK_TEXT',c=credentials(marker);let calls=0;
 const getter={get text(){calls++;throw new Error(marker);}};
 expect(c.containsSensitiveSerialization(getter)).toBe(true);expect(calls).toBe(0);
 const proxy=new Proxy({},{get(){calls++;throw new Error(marker);},ownKeys(){calls++;throw new Error(marker);}});expect(c.containsSensitiveSerialization(proxy)).toBe(true);expect(calls).toBe(0);
 for(const object of [{toJSON(){calls++;throw new Error(marker);}},{toString(){calls++;throw new Error(marker);}}]){
  c.containsSensitiveSerialization(object);expect(calls).toBe(0);const out=protectPublicOutcome({status:'SUCCESS',data:object,error:null},c);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');protectedText(out,marker);expect(calls).toBe(0);
 }
});
it('W4-01/AMD-16 shared and circular objects are bounded without losing nested string protection',()=>{
 const c=credentials('private-circular-marker'),shared={number:1},cycle:{self?:unknown;text?:string}={};cycle.self=cycle;
 expect(c.containsSensitiveSerialization([shared,shared,cycle])).toBe(false);cycle.text='private-circular-marker';expect(c.containsSensitiveSerialization(cycle)).toBe(true);
 const out=protectPublicOutcome({status:'SUCCESS',data:cycle,error:null},c);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');protectedText(out,'private-circular-marker');
});
it('W4-01/AMD-05 typed zero rate metadata preserves error classification',async()=>{
 const a=make('0',{},429,{'X-RateLimit-Remaining':'0','Retry-After':'0'}),out=await a.port.getUnderlyingQuote(query(),a.ctx);expect(out.error?.reasonCode).toBe('RATE_LIMITED');positiveZero(out.error?.details?.rateLimit?.remaining);positiveZero(out.error?.retryAfterSeconds);
});
it('W4-01/AMD-05 numeric scope values do not block authenticated pagination',async()=>{
 const a=make('0',{snapshots:{},next_page_token:'literal-next'}),first=await a.port.getOptionChain(query(),a.ctx);expect(first.status).toBe('SUCCESS');if(first.status!=='SUCCESS'||first.data.nextCursor.availability!=='AVAILABLE')throw new Error('Expected cursor');
 const b=make('0',{snapshots:{}}),second=await b.port.getOptionChain(query({cursor:available(first.data.nextCursor.value)}),b.ctx);expect(second.status).toBe('SUCCESS');expect(new URL(String(b.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe('literal-next');
});
it('W4-01/AMD-16 normal schema constants preserve W2-01 without a global whitelist',()=>{
 const c=credentials('EXTERNAL_PROVIDER'),out=protectPublicOutcome({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'AUTHENTICATION_FAILED'}},c);expect(out.error?.reasonCode).toBe('AUTHENTICATION_FAILED');
 expect(protectPublicOutcome({status:'SUCCESS',data:{free:'EXTERNAL_PROVIDER'},error:null},c).error?.reasonCode).toBe('INVALID_RESPONSE');
});
