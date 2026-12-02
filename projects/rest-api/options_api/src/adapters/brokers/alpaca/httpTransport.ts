import {performance} from 'node:perf_hooks';
import {BrokerFailureSchema,MarketDataObservationSchema} from '@sixseven/contracts/market-data';
import type {BrokerOutcome,BrokerReasonCode,BrokerFailure,MarketDataObservationContextPort,MarketDataObservation} from '@sixseven/contracts/market-data';
import {AlpacaPublicSettingsSchema,type AlpacaPublicSettings} from '../../../config/configuration.js';
import {ConfigurationError} from '../../../config/appConfig.js';
import type {AlpacaCredentials} from './credentials.js';
import {isProviderToken} from './providerToken.js';

export interface AlpacaHttpDependencies {fetch?:typeof globalThis.fetch;monotonicNow?:()=>number;}
export interface DataRequest {operation:'UNDERLYING'|'CHAIN'|'CONTRACT';symbol:string;feed:string;pageSize:number;token?:string;expirationDate?:string;}
export class HttpFault extends Error {
 constructor(readonly reasonCode:BrokerReasonCode,readonly details?:BrokerFailure['details']){super(reasonCode);this.name='MarketDataHttpFailure';}
}
export function failure<T>(reasonCode:BrokerReasonCode,details?:BrokerFailure['details'],retryAfterSeconds?:number):BrokerOutcome<T>{
 const parsed=BrokerFailureSchema.safeParse({category:'EXTERNAL_PROVIDER',reasonCode,...(details?{details}:{}),...(retryAfterSeconds!==undefined?{retryAfterSeconds}:{})});
 return {status:'FAILURE',data:null,error:parsed.success?parsed.data:{category:'EXTERNAL_PROVIDER',reasonCode:'INVALID_RESPONSE'}};
}

// Provider paths, versions, and header construction never belong to SIXSEVEN contracts.
function requestUrl(request:DataRequest):URL{
 const path=request.operation==='UNDERLYING'?'/v2/stocks/'+encodeURIComponent(request.symbol)+'/snapshot':request.operation==='CHAIN'?'/v1beta1/options/snapshots/'+encodeURIComponent(request.symbol):'/v1beta1/options/snapshots';
 const url=new URL(path,'https://data.alpaca.markets');
 url.searchParams.set('feed',request.feed);
 if(request.operation==='UNDERLYING')url.searchParams.set('currency','USD');
 else{
  url.searchParams.set('limit',String(request.pageSize));
  if(request.operation==='CONTRACT')url.searchParams.set('symbols',request.symbol);
  if(request.token!==undefined)url.searchParams.set('page_token',request.token);
  if(request.expirationDate!==undefined){url.searchParams.set('expiration_date_gte',request.expirationDate);url.searchParams.set('expiration_date_lte',request.expirationDate);}
 }
 return url;
}
const numeric=(value:string|null):number|undefined=>{
 if(value===null||!/^\d+$/.test(value))return undefined;
 const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:undefined;
};
function rateInformation(headers:Headers,capturedAt:string):{details:BrokerFailure['details'];retryAfterSeconds?:number}{
 const limit=numeric(headers.get('X-RateLimit-Limit')),remaining=numeric(headers.get('X-RateLimit-Remaining')),resetEpochSeconds=numeric(headers.get('X-RateLimit-Reset'));
 const rateLimit={...(limit!==undefined?{limit}:{}),...(remaining!==undefined?{remaining}:{}),...(resetEpochSeconds!==undefined?{resetEpochSeconds}:{})};
 const raw=headers.get('Retry-After');let retryAfterSeconds=numeric(raw);
 if(retryAfterSeconds===undefined&&raw!==null&&/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(raw)){
  const at=Date.parse(raw),captured=Date.parse(capturedAt);
  if(Number.isFinite(at)&&Number.isFinite(captured)&&new Date(at).toUTCString()===raw){const seconds=Math.max(0,Math.ceil((at-captured)/1000));if(Number.isSafeInteger(seconds))retryAfterSeconds=seconds;}
 }
 return {details:{httpStatus:429,...(Object.keys(rateLimit).length?{rateLimit}:{})},...(retryAfterSeconds!==undefined?{retryAfterSeconds}:{})};
}
export function createAlpacaHttpTransport(settings:AlpacaPublicSettings,credentials:AlpacaCredentials,dependencies:AlpacaHttpDependencies={}){
 const validSettings=AlpacaPublicSettingsSchema.safeParse(settings);
 if(!validSettings.success)throw new ConfigurationError(validSettings.error.issues.map(i=>i.path[0]==='stockFeed'?'ALPACA_STOCK_FEED':i.path[0]==='optionsFeed'?'ALPACA_OPTIONS_FEED':'ALPACA_ENABLED'));
 const fetcher=dependencies.fetch??((...args:Parameters<typeof globalThis.fetch>)=>globalThis.fetch(...args));
 const now=dependencies.monotonicNow??(()=>performance.now());
 return {
  async run<T>(request:DataRequest,observations:MarketDataObservationContextPort,decode:(raw:unknown,observation:MarketDataObservation)=>BrokerOutcome<T>|Promise<BrokerOutcome<T>>,signal?:AbortSignal):Promise<BrokerOutcome<T>>{
   if(signal?.aborted)return failure('CANCELLED');
   let reason:'TIMEOUT'|'CANCELLED'|undefined;
   const controller=new AbortController();
   const callerAbort=()=>{reason='CANCELLED';controller.abort();};
   const timer=setTimeout(()=>{reason??='TIMEOUT';controller.abort();},settings.timeoutMs);
   signal?.addEventListener('abort',callerAbort,{once:true});
   let response:Response|undefined,reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
   let rejectAbort:(error:HttpFault)=>void=()=>{};
   const aborted=new Promise<never>((_,reject)=>{rejectAbort=reject;});
   void aborted.catch(()=>{});
   const onAbort=()=>rejectAbort(new HttpFault(reason??'CANCELLED'));
   controller.signal.addEventListener('abort',onAbort,{once:true});
   const bounded=<P>(promise:Promise<P>)=>Promise.race([promise,aborted]);
   try{
    const started=now();if(!Number.isFinite(started))throw new HttpFault('INVALID_RESPONSE');
    const check=()=>{if(signal?.aborted||reason==='CANCELLED')throw new HttpFault('CANCELLED');const current=now();if(!Number.isFinite(current))throw new HttpFault('INVALID_RESPONSE');if(reason==='TIMEOUT'||current-started>=settings.timeoutMs)throw new HttpFault('TIMEOUT');};
    check();
    if(!['UNDERLYING','CHAIN','CONTRACT'].includes(request.operation)||request.feed!==(request.operation==='UNDERLYING'?settings.stockFeed:settings.optionsFeed)||!Number.isSafeInteger(request.pageSize)||request.pageSize<1||request.pageSize>100||!settings.enabled)throw new HttpFault('INVALID_REQUEST');
    if(request.token!==undefined&&!isProviderToken(request.token))throw new HttpFault('INVALID_PAGINATION');
    if(credentials.containsSensitiveSerialization([request.symbol,request.token]))throw new HttpFault('INVALID_REQUEST');
    response=await bounded(credentials.authenticate(headers=>fetcher(requestUrl(request),{method:'GET',headers,redirect:'error',signal:controller.signal})));
    check();
    if(response.redirected)throw new HttpFault('HTTP_ERROR');
    const capture=()=>{try{const result=MarketDataObservationSchema.safeParse(observations.capture());if(result.success)return result.data;}catch{/* Do not retain callback exceptions. */}throw new HttpFault('INVALID_RESPONSE');};
    if(response.status!==200){
     const observation=capture(),status=response.status;
     if(status===429){const rate=rateInformation(response.headers,observation.capturedAt);return failure('RATE_LIMITED',rate.details,rate.retryAfterSeconds);}
     const code:BrokerReasonCode=status===401?'AUTHENTICATION_FAILED':status===403?'ACCESS_FORBIDDEN':status===400?'INVALID_REQUEST':status===404?'DATA_NOT_FOUND':status>=500&&status<=599?'PROVIDER_UNAVAILABLE':status===204?'INVALID_RESPONSE':'HTTP_ERROR';
     return failure(code,status>=100&&status<=599?{httpStatus:status}:undefined);
    }
    if(!/^application\/(?:json|[\w.-]+\+json)(?:\s*;|$)/i.test(response.headers.get('Content-Type')??'')||response.body===null)throw new HttpFault('INVALID_RESPONSE');
    reader=response.body.getReader();
    const decoder=new TextDecoder('utf-8',{fatal:true});let text='',bytes=0;
    while(true){
     const part=await bounded(reader.read());check();if(part.done)break;
     bytes+=part.value.byteLength;if(bytes>settings.maxResponseBytes)throw new HttpFault('RESPONSE_TOO_LARGE');
     try{text+=decoder.decode(part.value,{stream:true});}catch{throw new HttpFault('INVALID_RESPONSE');}
    }
    try{text+=decoder.decode();}catch{throw new HttpFault('INVALID_RESPONSE');}
    const observation=capture();check();let raw:unknown;
    try{raw=JSON.parse(text);}catch{throw new HttpFault('INVALID_RESPONSE');}
    if(credentials.containsSensitiveText(raw))throw new HttpFault('INVALID_RESPONSE');
    check();const result=await bounded(Promise.resolve().then(()=>decode(raw,observation)));check();return result;
   }catch(error){
    if(reason)return failure(reason);
    if(error instanceof HttpFault)return failure(error.reasonCode,error.details);
    return failure('NETWORK_ERROR');
   }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',callerAbort);controller.signal.removeEventListener('abort',onAbort);
    try{if(reader){void reader.cancel().catch(()=>{});reader.releaseLock();}else if(response?.body){void response.body.cancel().catch(()=>{});}}catch{/* Cleanup diagnostics must not expose native errors. */}
   }
  }
 };
}
