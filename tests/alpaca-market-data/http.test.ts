import {it,expect,vi,afterEach} from 'vitest';
import {createAlpacaHttpTransport} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/httpTransport.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {configured,observations,jsonResponse} from './support.js';
const request={operation:'CHAIN' as const,symbol:'SPY',feed:'indicative',pageSize:100};
const make=(fetcher:typeof globalThis.fetch,extra:Record<string,string>={},now?:()=>number)=>{const c=configured(extra);return createAlpacaHttpTransport(c.alpacaMarketData,getAlpacaCredentials(c)!,{fetch:fetcher,...(now?{monotonicNow:now}:{})});};
const decode=(raw:unknown)=>({status:'SUCCESS' as const,data:raw,error:null});
afterEach(()=>vi.useRealTimers());
it('AMD-01 Host o método no permitido; AMD-12 auth headers are built only at the HTTP boundary',async()=>{
 const f=vi.fn<typeof globalThis.fetch>(async(_,init)=>{expect(init?.method).toBe('GET');expect(init?.redirect).toBe('error');expect(Object.keys(init?.headers??{}).sort()).toEqual(['APCA-API-KEY-ID','APCA-API-SECRET-KEY','Accept']);return jsonResponse({ok:true});});
 const transport=make(f);expect(f).not.toHaveBeenCalled();expect((await transport.run(request,observations(),decode)).status).toBe('SUCCESS');
 expect(new URL(String(f.mock.calls[0]![0])).origin).toBe('https://data.alpaca.markets');
 const wrong=await transport.run({...request,feed:'opra'},observations(),decode);expect(wrong.error?.reasonCode).toBe('INVALID_REQUEST');expect(f).toHaveBeenCalledTimes(1);
});
it.each([[400,'INVALID_REQUEST'],[401,'AUTHENTICATION_FAILED'],[403,'ACCESS_FORBIDDEN'],[404,'DATA_NOT_FOUND'],[429,'RATE_LIMITED'],[500,'PROVIDER_UNAVAILABLE'],[503,'PROVIDER_UNAVAILABLE'],[302,'HTTP_ERROR']])('AMD-12/13 Status clasificados: HTTP %s -> %s',async(status,code)=>{
 const f=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse({message:'untrusted OPRA entitlement secret text'},Number(status)));
 const out=await make(f).run({...request,feed:'opra'},observations(),decode);
 // Match configured feed explicitly; OPRA+403 remains conservative.
 const c=configured({ALPACA_OPTIONS_FEED:'opra'});const actual=await createAlpacaHttpTransport(c.alpacaMarketData,getAlpacaCredentials(c)!,{fetch:f}).run({...request,feed:'opra'},observations(),decode);
 expect(out.error?.reasonCode).toBe('INVALID_REQUEST');expect(actual.error?.reasonCode).toBe(code);expect(JSON.stringify(actual)).not.toContain('untrusted');expect(f).toHaveBeenCalledTimes(1);
});
it('AMD-06 Acceso prohibido sin causa fiable: ignores free-text entitlement and does not read failed body',async()=>{
 let cancelled=false;
 const body=new ReadableStream<Uint8Array>({cancel(){cancelled=true;}});
 const f=vi.fn<typeof globalThis.fetch>(async()=>new Response(body,{status:403}));
 const decodeSpy=vi.fn(decode);const out=await make(f).run(request,observations(),decodeSpy);expect(out.error?.reasonCode).toBe('ACCESS_FORBIDDEN');expect(cancelled).toBe(true);expect(f).toHaveBeenCalledTimes(1);expect(decodeSpy).not.toHaveBeenCalled();
});
it('AMD-15 429 con headers y sin ellos; Fecha de retry uses explicit capturedAt and never retries',async()=>{
 const f=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse({},429,{'X-RateLimit-Limit':'100','X-RateLimit-Remaining':'0','X-RateLimit-Reset':'bad','Retry-After':'Thu, 01 Jan 2026 00:00:05 GMT'}));
 const out=await make(f).run(request,observations(),decode);expect(out.error).toMatchObject({reasonCode:'RATE_LIMITED',retryAfterSeconds:5,details:{rateLimit:{limit:100,remaining:0}}});expect(out.error?.details?.rateLimit).not.toHaveProperty('resetEpochSeconds');expect(f).toHaveBeenCalledTimes(1);
 for(const retry of ['bad','-1','1.5']){const bad=await make(async()=>jsonResponse({},429,{'Retry-After':retry})).run(request,observations(),decode);expect(bad.error).not.toHaveProperty('retryAfterSeconds');}
 const seconds=await make(async()=>jsonResponse({},429,{'Retry-After':'7'})).run(request,observations(),decode);expect(seconds.error?.retryAfterSeconds).toBe(7);
});
it('AMD-13 Transporte o éxito sin contenido usable sanitizes network and malformed responses',async()=>{
 const broken=await make(async()=>{throw new Error(['SYNTHETIC','PRIVATE','EXCEPTION'].join('_'));}).run(request,observations(),decode);expect(broken.error?.reasonCode).toBe('NETWORK_ERROR');expect(JSON.stringify(broken)).not.toContain('SYNTHETIC');
 for(const response of [new Response('broken',{headers:{'Content-Type':'application/json'}}),new Response('{}',{headers:{'Content-Type':'text/html'}}),new Response(null,{status:204}),new Response(new Uint8Array([255]),{headers:{'Content-Type':'application/json'}})]){expect((await make(async()=>response).run(request,observations(),decode)).error?.reasonCode).toBe('INVALID_RESPONSE');}
});
it('AMD-14 Timeout y preabort: cancels fetch, callers and body reads without waiting for real network',async()=>{
 vi.useFakeTimers();const f=vi.fn<typeof globalThis.fetch>(()=>new Promise(()=>{}));
 const transport=make(f);const pending=transport.run(request,observations(),decode);await vi.advanceTimersByTimeAsync(10000);expect((await pending).error?.reasonCode).toBe('TIMEOUT');
 const ctrl=new AbortController();ctrl.abort();expect((await transport.run(request,observations(),decode,ctrl.signal)).error?.reasonCode).toBe('CANCELLED');expect(f).toHaveBeenCalledTimes(1);
 const active=new AbortController();const second=transport.run(request,observations(),decode,active.signal);active.abort();expect((await second).error?.reasonCode).toBe('CANCELLED');expect(vi.getTimerCount()).toBe(0);
 let cancelled=false;const stream=new ReadableStream<Uint8Array>({cancel(){cancelled=true;}});const read=make(async()=>new Response(stream,{headers:{'Content-Type':'application/json'}})).run(request,observations(),decode);await vi.advanceTimersByTimeAsync(10000);expect((await read).error?.reasonCode).toBe('TIMEOUT');expect(cancelled).toBe(true);
});
it('AMD-14 Validación termina después del deadline; Cuerpo excesivo discards data and closes resources',async()=>{
 let clock=0;const transport=make(async()=>jsonResponse({ok:true}),{},()=>clock);
 const expired=await transport.run(request,observations(),raw=>{clock=10000;return decode(raw);});expect(expired.error?.reasonCode).toBe('TIMEOUT');
 const huge=await make(async()=>jsonResponse({text:'x'.repeat(100)},200,{'Content-Length':'1'}),{ALPACA_HTTP_MAX_RESPONSE_BYTES:'16'}).run(request,observations(),decode);expect(huge.error?.reasonCode).toBe('RESPONSE_TOO_LARGE');
});
