import {it,expect,vi} from 'vitest';
import {available} from '@sixseven/contracts/common';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {protectPublicOutcome} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/egress.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {HttpFault} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/httpTransport.js';
import {configured,observations,registry,query,context,jsonResponse,fixture} from './support.js';

const make=(marker:string,payload:unknown,status=200)=>{
 const configuration=configured({ALPACA_API_SECRET_KEY:marker}),fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload,status));
 return {configuration,fetcher,port:createAlpacaMarketDataAdapter({configuration,observations:observations(),registry:registry(),http:{fetch:fetcher}})};
};
it.each(['EXTERNAL_PROVIDER','AUTHENTICATION_FAILED','ACCESS_FORBIDDEN','INVALID_RESPONSE','SUCCESS','FAILURE','ALPACA','MARKET_DATA','1.0.0','REQUESTED','NOT_PROVIDED','UNAVAILABLE','AVAILABLE','VALID','UNKNOWN','indicative','opra','iex','sip','READ_ONLY','CONFIGURED','BID','ASK','MID','CALL','PUT','AMERICAN','EUROPEAN'])('W2-01/AMD-16 trusted constant collision %s preserves classification and blocks free data',async marker=>{
 const unauthorized=make(marker,{},401);const auth=await unauthorized.port.getOptionChain(query(),context);
 expect(auth).toEqual({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'AUTHENTICATION_FAILED',details:{httpStatus:401}}});expect(unauthorized.fetcher).toHaveBeenCalledTimes(1);
 const forbidden=make(marker,{},403);expect((await forbidden.port.getOptionChain(query(),context)).error?.reasonCode).toBe('ACCESS_FORBIDDEN');
 const cap=make(marker,{});expect(cap.port.getCapabilities().status).toBe('SUCCESS');expect(cap.fetcher).not.toHaveBeenCalled();
 const stock=make(marker,fixture('stock'));expect((await stock.port.getUnderlyingQuote(query(),context)).status).toBe('SUCCESS');
 const contract=make(marker,fixture('contract'));expect((await contract.port.getOptionContract({...query(),contractId:'10000000-0000-4000-8000-000000000101'},context)).status).toBe('SUCCESS');
 const populated=make(marker,fixture('chain'));expect((await populated.port.getOptionChain(query(),context)).diagnostics).toMatchObject({accepted:2,rejected:0});
 const chain=make(marker,{snapshots:{},next_page_token:'opaque-next'});const out=await chain.port.getOptionChain(query(),context);expect(out.status).toBe('SUCCESS');
 if(out.status==='SUCCESS'){expect(out.data.contractVersion).toBe('1.0.0');expect(out.data.marketMetadata.provider).toBe('ALPACA');expect(out.data.nextCursor.availability).toBe('AVAILABLE');}
 const echo=make(marker,{snapshots:{},next_page_token:marker});const denied=await echo.port.getOptionChain(query(),context);expect(denied.error?.reasonCode).toBe('INVALID_RESPONSE');expect(denied.data).toBeNull();expect(denied.error?.details).toBeUndefined();
 const credentials=getAlpacaCredentials(cap.configuration)!;
 // No global allowlist: the same normative word at an arbitrary free field,
 // fake reason-code field or captured sourceRef is not trusted.
 for(const data of [{text:marker},{nested:{reasonCode:marker}},{provenance:{sourceRef:marker}}])expect(protectPublicOutcome({status:'SUCCESS',data,error:null},credentials).error?.reasonCode).toBe('INVALID_RESPONSE');
});
it.each(['ALPACA','SUCCESS','UNKNOWN','AVAILABLE','BID','ASK','MID'])('W2-01/AMD-16 coincident consumer symbol %s remains blocked pre-HTTP',async marker=>{
 const m=make(marker,fixture('stock'));const out=await m.port.getUnderlyingQuote(query({underlyingSymbol:marker}),context);
 expect(out.error?.reasonCode).toBe('INVALID_REQUEST');expect(out.data).toBeNull();expect(out.error?.details).toBeUndefined();expect(m.fetcher).not.toHaveBeenCalled();
});
it('W2-01/AMD-16 capture UUID remains free and cannot be relabelled as trusted provenance',async()=>{
 const marker=['20000000','0000','4000','8000','000000000099'].join('-'),configuration=configured({ALPACA_API_SECRET_KEY:marker}),base=observations();
 const port=createAlpacaMarketDataAdapter({configuration,registry:registry(),observations:{...base,capture:()=>({...base.capture(),sourceRef:marker})},http:{fetch:async()=>jsonResponse(fixture('stock'))}});
 const out=await port.getUnderlyingQuote(query(),context);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');expect(JSON.stringify(out).includes(marker)).toBe(false);
});
it('W2-01/AMD-16 egress does not retain executable serialization or getter state',()=>{
 const marker=['EGRESS','PRIVATE','TRANSIENT'].join('_'),credentials=getAlpacaCredentials(configured({ALPACA_API_SECRET_KEY:marker}))!;
 let calls=0;const out=protectPublicOutcome({status:'SUCCESS',data:{get value(){calls++;return calls===1?'ordinary':marker;}},error:null},credentials);
 expect(out.status).toBe('SUCCESS');expect(JSON.stringify(out).includes(marker)).toBe(false);expect(JSON.stringify(out).includes(marker)).toBe(false);expect(calls).toBe(1);
 const serializing=protectPublicOutcome({status:'SUCCESS',data:{toJSON(){return marker;}},error:null},credentials);expect(serializing.error?.reasonCode).toBe('INVALID_RESPONSE');
});
it('W2-01/AMD-16 signed cursor trusts generated MAC bytes but still rejects a private token',async()=>{
 const marker='BID',a=make(marker,{snapshots:{},next_page_token:'literal-valid-token'}),out=await a.port.getOptionChain(query(),context);
 if(out.status!=='SUCCESS'||out.data.nextCursor.availability!=='AVAILABLE')throw new Error('expected cursor');
 const b=make(marker,{snapshots:{}});expect((await b.port.getOptionChain(query({cursor:available(out.data.nextCursor.value)}),context)).status).toBe('SUCCESS');expect(new URL(String(b.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe('literal-valid-token');
 const rejected=make(marker,{snapshots:{},next_page_token:marker});expect((await rejected.port.getOptionChain(query(),context)).error?.reasonCode).toBe('INVALID_RESPONSE');
});
it('W2-01/AMD-16 allowlisted diagnostic path from callback is still free text, not a trusted enum',async()=>{
 const marker='quote',configuration=configured({ALPACA_API_SECRET_KEY:marker}),base=registry();
 const port=createAlpacaMarketDataAdapter({configuration,observations:observations(),registry:{...base,findByContractId:async()=>{throw new HttpFault('INVALID_RESPONSE',{issues:[{path:marker,code:'INVALID_VALUE'}]});}},http:{fetch:vi.fn<typeof globalThis.fetch>()}});
 const out=await port.getOptionContract({...query(),contractId:'10000000-0000-4000-8000-000000000101'},context);expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');expect(out.error?.details).toBeUndefined();
});
it('W2-01/AMD-16 non-JSON native Error cannot retain secret message/stack/cause in inspection',()=>{
 const marker=['PRIVATE','NATIVE','ERROR'].join('_'),credentials=getAlpacaCredentials(configured({ALPACA_API_SECRET_KEY:marker}))!;
 const out=protectPublicOutcome({status:'SUCCESS',data:{error:new Error(marker,{cause:marker})},error:null},credentials);
 expect(out).toEqual({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'INVALID_RESPONSE'}});expect(JSON.stringify(out).includes(marker)).toBe(false);
});
