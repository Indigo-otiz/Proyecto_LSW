import {it,expect,vi} from 'vitest';
import {createHmac} from 'node:crypto';
import {available} from '@sixseven/contracts/common';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {createAlpacaHttpTransport} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/httpTransport.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {configured,observations,registry,query,context,jsonResponse} from './support.js';
const make=(payload:unknown={snapshots:{}},env:Record<string,string>={})=>{
 const configuration=configured(env),fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload));
 return {configuration,fetcher,port:createAlpacaMarketDataAdapter({configuration,observations:observations(),registry:registry(),http:{fetch:fetcher}})};
};
const wrap=(value:unknown)=>Buffer.from(JSON.stringify(value),'utf8').toString('base64url');
const unwrapped=(value:string):Record<string,unknown>=>JSON.parse(Buffer.from(value,'base64url').toString('utf8'));
const issue=async(token='original-provider-token',env:Record<string,string>={})=>{
 const a=make({snapshots:{},next_page_token:token},env);const out=await a.port.getOptionChain(query(),context);
 if(out.status!=='SUCCESS'||out.data.nextCursor.availability!=='AVAILABLE')throw new Error('expected cursor');
 return out.data.nextCursor.value;
};
const reject=async(cursor:string,extra:Record<string,unknown>={},env:Record<string,string>={})=>{
 const m=make({snapshots:{}},env);expect((await m.port.getOptionChain(query({...extra,cursor:available(cursor)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(m.fetcher).not.toHaveBeenCalled();
};
it.each(['','x','x'.repeat(2049),'!',wrap({v:1,q:['SPY','indicative',null,100],t:'old-unsigned'})])('W-02/AMD-10 cursor empty/one/2049/malformed/legacy is INVALID_PAGINATION pre-HTTP (%#)',async cursor=>reject(cursor));
it('W-02/AMD-10 exactly2048 valid signed cursor accepted; invalid request families remain separate',async()=>{
 const overhead=Buffer.byteLength(JSON.stringify({v:2,s:'x'.repeat(43),t:'',a:'x'.repeat(43)}));
 const token='z'.repeat(1536-overhead),cursor=await issue(token);expect(cursor.length).toBe(2048);
 const m=make();expect((await m.port.getOptionChain(query({cursor:available(cursor)}),context)).status).toBe('SUCCESS');expect(new URL(String(m.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe(token);
 const invalid=make();expect((await invalid.port.getOptionChain(query({pageSize:101}),context)).error?.reasonCode).toBe('INVALID_REQUEST');expect((await invalid.port.getOptionChain(query({brokerId:'WEBULL'}),context)).error?.reasonCode).toBe('INVALID_REQUEST');expect(invalid.fetcher).not.toHaveBeenCalled();
});
it.each(['ASCII','%','+','/','=','::,;|?&','café☃漢字','🚀','e\u0301','{"literal":"no-parse"}','eyJvcGFxdWUiOjF9='])('W-03/AMD-10 literal opaque UTF8 token survives URL query (%#)',async token=>{
 const cursor=await issue(token),m=make();expect((await m.port.getOptionChain(query({cursor:available(cursor)}),context)).status).toBe('SUCCESS');
 expect(new URL(String(m.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe(token);
});
it.each(['\ud800','\udfff','x\ud800y','x\udfffy'])('W-03/AMD-10 malformed UTF16 refused on receive and before transport (%#)',async token=>{
 const page=make({snapshots:{},next_page_token:token});expect((await page.port.getOptionChain(query(),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(page.fetcher).toHaveBeenCalledTimes(1);
 const config=configured(),fetcher=vi.fn<typeof globalThis.fetch>();
 const transport=createAlpacaHttpTransport(config.alpacaMarketData,getAlpacaCredentials(config)!,{fetch:fetcher});
 expect((await transport.run({operation:'CHAIN',symbol:'SPY',feed:'indicative',pageSize:100,token},observations(),()=>({status:'SUCCESS',data:{},error:null}))).error?.reasonCode).toBe('INVALID_PAGINATION');expect(fetcher).not.toHaveBeenCalled();
});
it('W-04/AMD-10 original cursor works across equivalent instances and is deterministic without exposing scope/secrets',async()=>{
 const token='opaque',one=await issue(token),two=await issue(token);expect(one).toBe(two);
 const data=unwrapped(one);expect(Object.keys(data).sort()).toEqual(['a','s','t','v']);expect(data.t).toBe(token);expect(data.v).toBe(2);
 for(const forbidden of ['"underlyingSymbol"','"feed"','"capability"','SYNTHETIC','data.alpaca','v1beta1'])expect(JSON.stringify(data).includes(forbidden)).toBe(false);
 const m=make();expect((await m.port.getOptionChain(query({cursor:available(one)}),context)).status).toBe('SUCCESS');expect(new URL(String(m.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe(token);
});
it('W-04/AMD-10 query symbol/feed/expiration/pageSize/capability changed -> pre-HTTP rejection',async()=>{
 const cursor=await issue();for(const extra of [{underlyingSymbol:'QQQ'},{pageSize:99},{expirationAt:available('2027-01-01T21:00:00Z')}])await reject(cursor,extra);
 await reject(cursor,{}, {ALPACA_OPTIONS_FEED:'opra'});
 const m=make();expect((await m.port.getUnderlyingQuote(query({cursor:available(cursor)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect((await m.port.getOptionContract({...query({cursor:available(cursor)}),contractId:'10000000-0000-4000-8000-000000000101'},context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(m.fetcher).not.toHaveBeenCalled();
});
it('W-04/AMD-10 tampering token/scope/tag/version/extra capability or encoded byte is rejected',async()=>{
 const cursor=await issue(),original=unwrapped(cursor);
 const change=(name:string)=>{const value=String(original[name]);return(value[0]==='A'?'B':'A')+value.slice(1);};
 for(const altered of [{...original,t:'changed-provider-token'},{...original,s:change('s')},{...original,a:change('a')},{...original,v:3},{...original,q:['QQQ','indicative',null,100]},{...original,capability:'UNDERLYING_QUOTE'}])await reject(wrap(altered));
 await reject(cursor.slice(0,10)+(cursor[10]==='A'?'B':'A')+cursor.slice(11));
 await reject(wrap({...original,s:change('s')}),{underlyingSymbol:'QQQ'});
});
it('W-04/AMD-10 credential rotation rejects cursor; transport settings alone do not change page scope',async()=>{
 const cursor=await issue();await reject(cursor,{}, {ALPACA_API_KEY_ID:['OTHER','SYNTHETIC','KEY'].join('_')});await reject(cursor,{}, {ALPACA_API_SECRET_KEY:['OTHER','SYNTHETIC','SECRET'].join('_')});
 const m=make({snapshots:{}},{ALPACA_HTTP_TIMEOUT_MS:'20000'});expect((await m.port.getOptionChain(query({cursor:available(cursor)}),context)).status).toBe('SUCCESS');
});
it('W-04/AMD-10 distinct UTF16 credential material cannot alias cursor integrity keys',async()=>{
 for(const field of ['ALPACA_API_KEY_ID','ALPACA_API_SECRET_KEY']){
  const high=['CREDENTIAL',String.fromCharCode(0xd800),'MEMORY'].join('_'),low=['CREDENTIAL',String.fromCharCode(0xdfff),'MEMORY'].join('_');
  const cursor=await issue('opaque',{[field]:high});await reject(cursor,{}, {[field]:low});
 }
});
it('W-04/AMD-10 independent HMAC oracle binds capability and domain; public recomputable digest is insufficient',async()=>{
 const keyId=['SYNTHETIC','KEY','MEMORY'].join('_'),secret=['SYNTHETIC','SECRET','MEMORY'].join('_');
 // Independent byte framing and RFC 5869 extract/expand, not the production KDF.
 const frame=(text:string)=>{const bytes=Buffer.alloc(4+2*text.length);bytes.writeUInt32BE(2*text.length);for(let i=0;i<text.length;i++)bytes.writeUInt16LE(text.charCodeAt(i),4+2*i);return bytes;};
 const prk=createHmac('sha256',Buffer.from('SIXSEVEN/alpaca-market-data/rest/cursor-key/2/salt')).update(Buffer.concat([frame(keyId),frame(secret)])).digest();
 const key=createHmac('sha256',prk).update('SIXSEVEN/alpaca-market-data/rest/cursor-key/2/framed-utf16le').update(Buffer.from([1])).digest();
 const mac=(domain:string,text:string)=>createHmac('sha256',key).update('SIXSEVEN/alpaca-market-data/cursor/2/'+domain+'\0').update(text).digest('base64url');
 const scope={capability:'OPTION_CHAIN',brokerId:'ALPACA',profile:'MARKET_DATA',currency:'USD',underlyingSymbol:'SPY',feed:'indicative',expirationAt:null,pageSize:100};
 const t='opaque-test-token',s=mac('SCOPE',JSON.stringify(scope)),a=mac('ENVELOPE',JSON.stringify({v:2,s,t}));
 const valid=make();expect((await valid.port.getOptionChain(query({cursor:available(wrap({v:2,s,t,a}))}),context)).status).toBe('SUCCESS');
 const wrong=mac('SCOPE',JSON.stringify({...scope,capability:'UNDERLYING_QUOTE'}));
 await reject(wrap({v:2,s:wrong,t,a:mac('ENVELOPE',JSON.stringify({v:2,s:wrong,t}))}));
 await reject(wrap({v:2,s,t,a:mac('SCOPE',JSON.stringify({v:2,s,t}))}));
});
