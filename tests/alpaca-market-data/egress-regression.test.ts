import {it,expect,vi} from 'vitest';
import {inspect} from 'node:util';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {protectPublicOutcome} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/egress.js';
import {HttpFault} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/httpTransport.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {configured,observations,registry,query,context,fixture,jsonResponse} from './support.js';
const absent=(value:unknown,marker:string)=>{for(const text of [JSON.stringify(value),inspect(value,{depth:20})])expect(text.includes(marker),'configured material must not escape').toBe(false);};
const make=(payload:unknown,extra:Record<string,string>={},capture=observations())=>{
 const configuration=configured(extra),fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload));
 return {configuration,fetcher,port:createAlpacaMarketDataAdapter({configuration,observations:capture,registry:registry(),http:{fetch:fetcher}})};
};
it('C-01/AMD-16 configured API key in request symbol/query fails before HTTP and cannot reach cursor',async()=>{
 const marker=['AUDITKEY','ONLY','SYNTH','001'].join('');
 const a=make({latestQuote:{bp:1,ap:2}},{ALPACA_API_KEY_ID:marker});
 const stock=await a.port.getUnderlyingQuote(query({underlyingSymbol:marker}),context);
 expect(stock.error?.reasonCode).toBe('INVALID_REQUEST');absent(stock,marker);expect(a.fetcher).not.toHaveBeenCalled();
 const c=make({snapshots:{},next_page_token:'opaque'},{ALPACA_API_KEY_ID:marker});
 const chain=await c.port.getOptionChain(query({underlyingSymbol:marker}),context);
 expect(chain.error?.reasonCode).toBe('INVALID_REQUEST');absent(chain,marker);expect(c.fetcher).not.toHaveBeenCalled();
});
it.each(['sourceRef','snapshotId','quoteId'] as const)('C-01/AMD-16 secret in capture %s cannot reach metadata/provenance or success',async field=>{
 const marker=['20000000','0000','4000','8000','000000000099'].join('-'),base=observations();
 const capture={capture:()=>({...base.capture(),...(field!=='quoteId'?{[field]:marker}:{})}),quoteId:()=>field==='quoteId'?marker:base.quoteId({brokerId:'ALPACA',providerSymbol:'SPY'},base.capture())};
 const a=make(field==='snapshotId'?{snapshots:{}}:fixture('stock'),{ALPACA_API_SECRET_KEY:marker},capture);
 const result=field==='snapshotId'?await a.port.getOptionChain(query(),context):await a.port.getUnderlyingQuote(query(),context);
 expect(result.error?.reasonCode).toBe('INVALID_RESPONSE');absent(result,marker);
});
it('C-01/AMD-16 configured secret in caller context is rejected with no secret-bearing error',async()=>{
 const marker=context.asOf, a=make(fixture('stock'),{ALPACA_API_SECRET_KEY:marker});
 const out=await a.port.getUnderlyingQuote(query(),context);expect(out.error?.reasonCode).toBe('INVALID_REQUEST');absent(out,marker);expect(a.fetcher).not.toHaveBeenCalled();
});
it('C-01/AMD-16 failures from registry/capture getters cannot bypass guarded egress',async()=>{
 const marker=['SYNTHETIC','SECRET','MEMORY'].join('_'),broken=new HttpFault('INVALID_RESPONSE');
 Object.defineProperty(broken,'reasonCode',{get(){throw new Error(marker);}});
 const fetcher=vi.fn<typeof globalThis.fetch>();
 const port=createAlpacaMarketDataAdapter({configuration:configured(),observations:observations(),registry:{...registry(),findByContractId:async()=>{throw broken;}},http:{fetch:fetcher}});
 const out=await port.getOptionContract({...query(),contractId:'10000000-0000-4000-8000-000000000101'},context);
 expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');absent(out,marker);expect(fetcher).not.toHaveBeenCalled();
 const a=make(fixture('stock'),{}, {...observations(),capture:()=>{throw new Error(marker);}});
 const failed=await a.port.getUnderlyingQuote(query(),context);expect(failed.error?.reasonCode).toBe('INVALID_RESPONSE');absent(failed,marker);
});
it.each(['data','metadata','provenance','cursor','diagnostics','error','propertyName','nestedText'] as const)('C-01/AMD-16 egress protects complete serializable %s independently of source',field=>{
 const marker=['PRIVATE','EGRESS','MEMORY'].join('_');
 const c=configured({ALPACA_API_SECRET_KEY:marker}),credentials=getAlpacaCredentials(c)!;
 const data=field==='propertyName'?{[marker]:'harmless'}:{[field]:{nested:marker}};
 const out=protectPublicOutcome({status:'SUCCESS',data,error:null},credentials);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');absent(out,marker);
 const failed=protectPublicOutcome({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'RATE_LIMITED',details:{rateLimit:{remaining:1}}}},credentials);
 absent(failed,marker);
});
it('C-01/AMD-16 egress covers escaped strings and fails closed for nonserializable values while preserving trusted fallback',()=>{
 const marker=['PRIVATE','"','MEMORY','\\','ONLY'].join(''),c=configured({ALPACA_API_SECRET_KEY:marker}),credentials=getAlpacaCredentials(c)!;
 const normal=protectPublicOutcome({status:'SUCCESS',data:{nested:marker},error:null},credentials);absent(normal,marker);expect(normal.error?.reasonCode).toBe('INVALID_RESPONSE');
 const circular:Record<string,unknown>={};circular.self=circular;
 expect(protectPublicOutcome({status:'SUCCESS',data:circular,error:null},credentials).error?.reasonCode).toBe('INVALID_RESPONSE');
 const colliding=getAlpacaCredentials(configured({ALPACA_API_SECRET_KEY:'EXTERNAL_PROVIDER'}))!;
 expect(protectPublicOutcome({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'INVALID_RESPONSE'}},colliding)).toEqual({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'INVALID_RESPONSE'}});
 expect(protectPublicOutcome({status:'SUCCESS',data:{free:'EXTERNAL_PROVIDER'},error:null},colliding).error?.reasonCode).toBe('INVALID_RESPONSE');
});
it('C-01/AMD-16 normal output is unchanged, keys/known prefixes do not leak and arbitrary key-like strings are not guessed',async()=>{
 const a=make(fixture('stock')),out=await a.port.getUnderlyingQuote(query(),context);expect(out.status).toBe('SUCCESS');expect(out.data?.bid.value).toBe(100);
 const credentials=getAlpacaCredentials(a.configuration)!;
 // Safe values remain equal; executable caller objects no longer survive the snapshot.
 expect(protectPublicOutcome(out,credentials)).toEqual(out);
 const unrelated={status:'SUCCESS' as const,data:{text:'PK1234567890UNRELATED_PRIVATE_LOOKING_VALUE'},error:null};
 expect(protectPublicOutcome(unrelated,credentials)).toEqual(unrelated);
 expect(inspect(credentials)).toBe('[REDACTED]');expect(JSON.stringify(credentials)).toBe('"[REDACTED]"');
 const secret=['SYNTHETIC','SECRET','MEMORY'].join('_');absent(out,secret);absent(out,secret.slice(0,8));
});
