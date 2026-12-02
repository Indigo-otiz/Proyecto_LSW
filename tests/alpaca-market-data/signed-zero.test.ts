import {it,expect,vi} from 'vitest';
import {inspect} from 'node:util';
import {UnderlyingQuoteSchema,OptionChainSchema,NormalizedOptionSchema} from '@sixseven/contracts/market-data';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {protectPublicOutcome} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/egress.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {configured,registry,descriptor,query} from './support.js';

// Dates/IDs intentionally do not contain the synthetic secret "-0". Raw JSON
// carries signed zero; JSON.stringify on an input fixture would erase it.
const at='2026-11-11T11:11:11.000Z',uuid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ctx={asOf:at,maxAgeSeconds:-0,premiumSelection:'MID' as const};
const row={...descriptor(),contract:{...descriptor().contract,contractId:uuid,expirationAt:'2027-11-11T21:11:11.000Z'}};
const make=(body:string,secret='-0')=>{
 const configuration=configured({ALPACA_API_SECRET_KEY:secret});
 const fetcher=vi.fn<typeof globalThis.fetch>(async()=>new Response(body,{headers:{'Content-Type':'application/json'}}));
 const port=createAlpacaMarketDataAdapter({configuration,registry:registry([row]),observations:{capture:()=>({capturedAt:at,sourceRef:uuid,snapshotId:uuid}),quoteId:()=>uuid},http:{fetch:fetcher}});
 return {port,fetcher};
};
const positiveZero=(value:unknown)=>{expect(value).toBe(0);expect(Object.is(value,-0)).toBe(false);expect(Object.is(value,+0)).toBe(true);};
const safe=(value:unknown)=>{expect(JSON.stringify(value)).not.toContain('-0');expect(inspect(value,{depth:30})).not.toContain('-0');};
it.each(['UNDERLYING','CONTRACT','CHAIN'] as const)('C3-01/AMD-05 %s raw remote signed zero becomes public positive zero',async capability=>{
 const quote='{"latestQuote":{"bp":-0,"ap":-0,"t":"'+at+'"}}';
 const body=capability==='UNDERLYING'?quote:'{"snapshots":{"'+row.nativeReference.providerSymbol+'":'+quote+'}}';
 expect(Object.is(JSON.parse(quote).latestQuote.bp,-0)).toBe(true); // independent input oracle
 const {port,fetcher}=make(body);
 const result=capability==='UNDERLYING'?await port.getUnderlyingQuote(query(),ctx):capability==='CONTRACT'?await port.getOptionContract({...query(),contractId:uuid},ctx):await port.getOptionChain(query(),ctx);
 expect(result.status).toBe('SUCCESS');expect(fetcher).toHaveBeenCalledTimes(1);safe(result);
 if(result.status!=='SUCCESS')throw new Error('Expected normalized zero');
 if(capability==='UNDERLYING'){
  const data=UnderlyingQuoteSchema.parse(result.data);positiveZero(data.bid.value);positiveZero(data.ask.value);positiveZero(data.marketMetadata.maxAgeSeconds);expect(data.last.availability).toBe('UNAVAILABLE');
 }else{
  const data=capability==='CHAIN'?OptionChainSchema.parse(result.data).contracts[0]!:NormalizedOptionSchema.parse(result.data);
  positiveZero(data.quote.bid.value);positiveZero(data.quote.ask.value);positiveZero(data.quote.marketPremiumPerUnit.value?.premiumPerUnit);positiveZero(data.quote.marketMetadata.maxAgeSeconds);
  expect(data.quote.last.availability).toBe('UNAVAILABLE');
  if(capability==='CHAIN'){positiveZero(result.diagnostics?.rejected);expect(result.diagnostics?.accepted).toBe(1);}
 }
});
it.each(['bid','ask','last','premiumPerUnit','maxAgeSeconds','retryAfterSeconds'] as const)('C3-01/AMD-16 owned egress canonicalizes numeric %s without a cross-type secret detector',field=>{
 const credentials=getAlpacaCredentials(configured({ALPACA_API_SECRET_KEY:'-0'}))!;
 const input={status:'SUCCESS' as const,data:{quote:{[field]:{value:-0}},array:[-0,+0]},error:null};
 const result=protectPublicOutcome(input,credentials);
 expect(result.status).toBe('SUCCESS');positiveZero(result.data?.quote[field]?.value);
 for(const value of result.data?.array??[])positiveZero(value);
 expect(Object.is(input.data.quote[field]?.value,-0)).toBe(true);safe(result);
});
it.each([0,1,-1,0.125,-0.125,Number.MIN_VALUE,-Number.MIN_VALUE,Number.MAX_VALUE,-Number.MAX_VALUE])('C3-01/AMD-05 finite non-signed-zero %s remains exactly unchanged',value=>{
 // Isolate numeric preservation from existing configured-string redaction:
 // the JSON spelling of -0.125 contains "-0" even though it is not zero.
 const credentials=getAlpacaCredentials(configured())!;
 const result=protectPublicOutcome({status:'SUCCESS',data:{value},error:null},credentials);
 expect(result.status).toBe('SUCCESS');expect(Object.is(result.data?.value,value)).toBe(true);
});
it('C3-01/AMD-05 zero canonicalization also applies without enabled credentials',()=>{
 const result=protectPublicOutcome({status:'SUCCESS',data:{zero:-0},error:null});positiveZero(result.data?.zero);
});
it.each([NaN,Infinity,-Infinity])('C3-01/AMD-05 nonfinite %s still fails existing public validation',value=>{
 expect(protectPublicOutcome({status:'SUCCESS',data:{value},error:null},getAlpacaCredentials(configured())!).error?.reasonCode).toBe('INVALID_RESPONSE');
});
it.each(['symbol','sourceRef','providerToken','capture','context'] as const)('C3-01/AMD-16 actual secret string in %s remains blocked',field=>{
 const result=protectPublicOutcome({status:'SUCCESS',data:{[field]:'-0'},error:null},getAlpacaCredentials(configured({ALPACA_API_SECRET_KEY:'-0'}))!);
 expect(result.error?.reasonCode).toBe('INVALID_RESPONSE');expect(result.data).toBeNull();safe(result);
});
it('C3-01/AMD-16 remote string secret still fails while numeric zero succeeds',async()=>{
 const a=make('{"snapshots":{},"next_page_token":"-0"}');const result=await a.port.getOptionChain(query(),ctx);
 expect(result.error?.reasonCode).toBe('INVALID_RESPONSE');expect(result.data).toBeNull();safe(result);
});
it('C3-01/AMD-16 failure rate metadata and successful page diagnostics expose only positive zero',()=>{
 const credentials=getAlpacaCredentials(configured({ALPACA_API_SECRET_KEY:'-0'}))!;
 const failed=protectPublicOutcome({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'RATE_LIMITED',retryAfterSeconds:-0,details:{rateLimit:{remaining:-0}}}},credentials);
 expect(failed.error?.reasonCode).toBe('RATE_LIMITED');positiveZero(failed.error?.retryAfterSeconds);positiveZero(failed.error?.details?.rateLimit?.remaining);safe(failed);
 const page=protectPublicOutcome({status:'SUCCESS',data:{},error:null,diagnostics:{scope:'PAGE',received:-0,accepted:-0,rejected:-0,rejections:[],hasMore:false}},credentials);
 expect(page.status).toBe('SUCCESS');for(const field of ['received','accepted','rejected'] as const)positiveZero(page.diagnostics?.[field]);safe(page);
});
it('C3-01/AMD-05 ordinary positive prices remain exact and negative prices remain invalid',async()=>{
 const valid=await make('{"latestQuote":{"bp":0.125,"ap":0.25}}').port.getUnderlyingQuote(query(),ctx);
 expect(valid.status).toBe('SUCCESS');if(valid.status==='SUCCESS'){expect(valid.data.bid.value).toBe(0.125);expect(valid.data.ask.value).toBe(0.25);}
 const invalid=await make('{"latestQuote":{"bp":-1,"ap":2}}').port.getUnderlyingQuote(query(),ctx);expect(invalid.error?.reasonCode).toBe('INVALID_RESPONSE');
});
