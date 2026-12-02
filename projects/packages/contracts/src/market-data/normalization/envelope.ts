import {z} from 'zod';
import {CurrencySchema,NonNegativeNumberSchema,UnderlyingSymbolSchema,UuidSchema,UtcInstantInputSchema,available,unavailable,type Currency} from '../../common/index.js';
import {BrokerIdSchema,FutureBrokerProfileSchema,MarketFeedSchema,type MarketFeed,type MarketMetadata} from '../provenance.js';
import type {IssueLog} from './issues.js';
import {field,instant,join,measure,parse,record,type Rec} from './reader.js';
export const PAYLOAD_FORMAT='SIXSEVEN_FIXTURE';
export const PROVIDER_PAYLOAD_FORMAT='SIXSEVEN_MARKET_DATA';
export const PAYLOAD_VERSION='1.0.0';
const ENVELOPE_KEYS=['payloadFormat','payloadVersion','provider','profile','capturedAt','asOf','maxAgeSeconds','currency','underlyingSymbol','provenance'] as const;
export interface Envelope{
readonly payloadFormat:typeof PAYLOAD_FORMAT|typeof PROVIDER_PAYLOAD_FORMAT;
readonly provenance:{kind:'FIXTURE';fixtureId:string}|{kind:'PROVIDER';providerId:z.infer<typeof BrokerIdSchema>;sourceRef:string};
readonly feed?:MarketFeed;
readonly provider:z.infer<typeof BrokerIdSchema>;
readonly profile:z.infer<typeof FutureBrokerProfileSchema>|'MARKET_DATA';
readonly capturedAt:string;
readonly asOf:string;
readonly maxAgeSeconds:number;
readonly currency:Currency;
readonly underlyingSymbol:string;
}
export interface QuoteInput{
readonly quoteId:string;
readonly bid:number|undefined;
readonly ask:number|undefined;
readonly last:number|undefined;
readonly marketTimestamp:string|undefined;
readonly sourceTimestamp:string|undefined;
}
const FixtureIdSchema=z.string().min(1);
// Format and version are checked first so an unsupported payload reports only that reason.
export function openPayload(log:IssueLog,raw:unknown,extraKeys:readonly string[]):{r:Rec;env:Envelope}|undefined{
if(typeof raw!=='object'||raw===null||Array.isArray(raw)){log.add('','INVALID_VALUE');return undefined;}
const top=raw as Rec;
const format=field(log,top,'','payloadFormat',true);
if(format!==PAYLOAD_FORMAT&&format!==PROVIDER_PAYLOAD_FORMAT){if(format!==undefined)log.add('payloadFormat','UNSUPPORTED_PAYLOAD_FORMAT');return undefined;}
const version=field(log,top,'','payloadVersion',true);
if(version!==PAYLOAD_VERSION){if(version!==undefined)log.add('payloadVersion','UNSUPPORTED_PAYLOAD_VERSION');return undefined;}
const providerInput=format===PROVIDER_PAYLOAD_FORMAT;
const r=record(log,top,'',[...ENVELOPE_KEYS,...(providerInput?['feed']:['fixtureId']),...extraKeys]);
if(!r)return undefined;
const fixtureId=providerInput?undefined:parse(log,FixtureIdSchema,field(log,r,'','fixtureId',true),'fixtureId');
const provider=parse(log,BrokerIdSchema,field(log,r,'','provider',true),'provider');
const profile=parse(log,providerInput?z.literal('MARKET_DATA'):FutureBrokerProfileSchema,field(log,r,'','profile',true),'profile');
const capturedAt=instant(log,field(log,r,'','capturedAt',true),'capturedAt');
const asOf=instant(log,field(log,r,'','asOf',true),'asOf');
const maxAgeSeconds=parse(log,NonNegativeNumberSchema,field(log,r,'','maxAgeSeconds',true),'maxAgeSeconds');
const currency=parse(log,CurrencySchema,field(log,r,'','currency',true),'currency');
const underlyingSymbol=parse(log,UnderlyingSymbolSchema,field(log,r,'','underlyingSymbol',true),'underlyingSymbol');
const rawProvenance=field(log,r,'','provenance',providerInput);
let provenance:Envelope['provenance']|undefined;
let feed:MarketFeed|undefined;
if(providerInput){
 const p=rawProvenance===undefined?undefined:record(log,rawProvenance,'provenance',['kind','providerId','sourceRef']);
 if(p){
  const kind=field(log,p,'provenance','kind',true);
  if(kind!=='PROVIDER')log.add('provenance.kind','UNSUPPORTED_PROVENANCE');
  const providerId=parse(log,BrokerIdSchema,field(log,p,'provenance','providerId',true),'provenance.providerId');
  const sourceRef=parse(log,UuidSchema,field(log,p,'provenance','sourceRef',true),'provenance.sourceRef');
  if(providerId!==undefined&&providerId!==provider)log.add('provenance.providerId','INVALID_VALUE');
  if(kind==='PROVIDER'&&providerId!==undefined&&sourceRef!==undefined)provenance={kind,providerId,sourceRef};
 }
 feed=parse(log,MarketFeedSchema,field(log,r,'','feed',true),'feed');
}else{
 readProvenance(log,rawProvenance);
 if(fixtureId!==undefined)provenance={kind:'FIXTURE',fixtureId};
}
if(provenance===undefined||providerInput&&feed===undefined||provider===undefined||profile===undefined||capturedAt===undefined||asOf===undefined||maxAgeSeconds===undefined||currency===undefined||underlyingSymbol===undefined||!log.ok)return undefined;
return {r,env:{payloadFormat:format,provenance,provider,profile,capturedAt,asOf,maxAgeSeconds,currency,underlyingSymbol,...(feed?{feed}:{})}};
}
// The historical fixture format retains its original provenance boundary.
function readProvenance(log:IssueLog,value:unknown):void{
if(value===undefined)return;
if(typeof value!=='object'||value===null||Array.isArray(value)){log.add('provenance','INVALID_VALUE');return;}
const p=value as Rec;
const kind=field(log,p,'provenance','kind',true);
if(kind===undefined)return;
if(kind!=='FIXTURE'){log.add('provenance.kind',typeof kind==='string'?'UNSUPPORTED_PROVENANCE':'INVALID_VALUE');return;}
record(log,p,'provenance',['kind']);
}
const PriceSchema=z.number().finite().nonnegative();
const price=(log:IssueLog,r:Rec,base:string,key:string):number|undefined=>{
const value=field(log,r,base,key,false);
return value===undefined?undefined:measure(log,value,join(base,key),['USD'],PriceSchema)?.value;
};
export function readQuote(log:IssueLog,value:unknown,path:string,env:Envelope):QuoteInput|undefined{
const providerInput=env.payloadFormat===PROVIDER_PAYLOAD_FORMAT;
const r=record(log,value,path,['quoteId','bid','ask','last','marketTimestamp',...(providerInput?['sourceTimestamp']:[])]);
if(!r)return undefined;
const quoteId=parse(log,UuidSchema,field(log,r,path,'quoteId',true),join(path,'quoteId'));
const bid=price(log,r,path,'bid');
const ask=price(log,r,path,'ask');
const last=price(log,r,path,'last');
const ts=field(log,r,path,'marketTimestamp',false);
const marketTimestamp=ts===undefined?undefined:instant(log,ts,join(path,'marketTimestamp'));
const rawSource=providerInput?field(log,r,path,'sourceTimestamp',false):undefined;
const sourceTimestamp=rawSource===undefined?undefined:parse(log,UtcInstantInputSchema,rawSource,join(path,'sourceTimestamp'));
if(sourceTimestamp!==undefined&&(marketTimestamp===undefined||Date.parse(sourceTimestamp)!==Date.parse(marketTimestamp)))log.add(join(path,'sourceTimestamp'),'INVALID_VALUE');
if(quoteId===undefined)return undefined;
return {quoteId,bid,ask,last,marketTimestamp,sourceTimestamp};
}
// Freshness uses only the explicit asOf/maxAgeSeconds/marketTimestamp (same rule as MarketMetadataSchema); no clock.
export function buildMetadata(env:Envelope,marketTimestamp:string|undefined,sourceTimestamp?:string):MarketMetadata{
let freshness:MarketMetadata['freshness']='UNKNOWN';
if(marketTimestamp!==undefined){
const age=(Date.parse(env.asOf)-Date.parse(marketTimestamp))/1000;
freshness=age<0?'UNKNOWN':age>env.maxAgeSeconds?'STALE':'FRESH';
}
return {
provider:env.provider,profile:env.profile,capturedAt:env.capturedAt,
marketTimestamp:marketTimestamp===undefined?unavailable('NOT_PROVIDED'):available(marketTimestamp),
asOf:env.asOf,maxAgeSeconds:env.maxAgeSeconds,freshness,
provenance:env.provenance,...(env.feed?{feed:env.feed}:{}),...(sourceTimestamp!==undefined?{sourceTimestamp}:{})
};
}
const optional=(n:number|undefined)=>n===undefined?unavailable('NOT_PROVIDED'):available(n);
export function buildQuoteFields(env:Envelope,q:QuoteInput){
const marketMetadata=buildMetadata(env,q.marketTimestamp,q.sourceTimestamp);
const quality:'VALID'|'INVALID'=q.bid!==undefined&&q.ask!==undefined&&q.bid>q.ask?'INVALID':'VALID';
return {quoteId:q.quoteId,currency:env.currency,bid:optional(q.bid),ask:optional(q.ask),last:optional(q.last),marketTimestamp:marketMetadata.marketTimestamp,capturedAt:env.capturedAt,marketMetadata,quality};
}
export const PremiumSelectionSchema=z.enum(['BID','ASK','LAST','MID']);
// BID/ASK/LAST are observed. MID is derived (bid + (ask - bid) / 2) and only from two present, VALID sides; the selection marks it.
export function buildPremium(env:Envelope,q:QuoteInput,selection:z.infer<typeof PremiumSelectionSchema>|undefined,fields:ReturnType<typeof buildQuoteFields>){
if(selection===undefined)return unavailable('NOT_PROVIDED');
if(fields.quality==='INVALID')return unavailable('INVALID_DATA');
let value:number|undefined;
if(selection==='BID')value=q.bid;
else if(selection==='ASK')value=q.ask;
else if(selection==='LAST')value=q.last;
else if(q.bid!==undefined&&q.ask!==undefined)value=q.bid+(q.ask-q.bid)/2;
if(value===undefined)return unavailable('NOT_PROVIDED');
return available({premiumPerUnit:value,selection,quoteRef:q.quoteId,marketTimestamp:fields.marketTimestamp,capturedAt:env.capturedAt,provenance:fields.marketMetadata.provenance});
}
