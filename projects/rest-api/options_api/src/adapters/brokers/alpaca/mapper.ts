import {availabilitySchema,UuidSchema} from '@sixseven/contracts/common';
import {normalizeUnderlyingQuote,normalizeOptionContract,normalizeOptionChain,MarketInstrumentDescriptorSchema,MarketExpirationDateSchema,BrokerIssueSchema,MarketDataPageDiagnosticsSchema} from '@sixseven/contracts/market-data';
import type {BrokerOutcome,MarketInstrumentDescriptor,MarketInstrumentRegistryPort,NativeInstrumentReference,MarketDataObservation,MarketDataObservationContextPort,MarketDataRequestContext,ChainQuery,MarketDataRejection,MarketFeed,UnderlyingQuote,NormalizedOption,OptionChain,NormalizationIssue} from '@sixseven/contracts/market-data';
import type {AlpacaPublicSettings} from '../../../config/configuration.js';
import {parseStock,parseQuote,parsePage,nativeSymbolValid,object,type AlpacaQuoteDto} from './payload.js';
import {encodeCursor} from './cursor.js';
import {HttpFault,failure} from './httpTransport.js';
import type {AlpacaCredentials} from './credentials.js';

const descriptorAvailability=availabilitySchema(MarketInstrumentDescriptorSchema);
export async function resolveInstrument(registry:MarketInstrumentRegistryPort,query:ChainQuery,reference:NativeInstrumentReference|string):Promise<MarketInstrumentDescriptor>{
 try{
  const raw=typeof reference==='string'?await registry.findByContractId(reference):await registry.findByNativeReference(reference);
  const parsed=descriptorAvailability.safeParse(raw);if(!parsed.success)throw new HttpFault('INVALID_RESPONSE');
  if(parsed.data.availability==='UNAVAILABLE')throw new HttpFault('IDENTITY_NOT_RESOLVED');
  const row=parsed.data.value;
  if(!nativeSymbolValid(row.nativeReference.providerSymbol))throw new HttpFault('INVALID_SYMBOL');
  if(row.nativeReference.brokerId!=='ALPACA'||row.contract.underlyingSymbol!==query.underlyingSymbol||row.contract.currency!=='USD'||(typeof reference==='string'?row.contract.contractId!==reference:row.nativeReference.providerSymbol!==reference.providerSymbol))throw new HttpFault('INVALID_RESPONSE',{issues:[{path:'identity',code:'IDENTITY_MISMATCH'}]});
  return row;
 }catch(e){if(e instanceof HttpFault)throw e;throw new HttpFault('INVALID_RESPONSE');}
}
export async function expirationDate(registry:MarketInstrumentRegistryPort,query:ChainQuery):Promise<string|undefined>{
 if(query.expirationAt.availability==='UNAVAILABLE')return undefined;
 try{
  const raw=await registry.expirationDateFor(query.underlyingSymbol,query.expirationAt.value);
  const result=availabilitySchema(MarketExpirationDateSchema).safeParse(raw);
  if(!result.success)throw new HttpFault('INVALID_RESPONSE');
  if(result.data.availability==='UNAVAILABLE')throw new HttpFault('REQUIRED_DATA_MISSING');return result.data.value;
 }catch(e){if(e instanceof HttpFault)throw e;throw new HttpFault('INVALID_RESPONSE');}
}
export function feedMetadata(settings:AlpacaPublicSettings,stock=false):MarketFeed{
 if(stock)return {assetClass:'EQUITY',name:settings.stockFeed!,origin:settings.stockFeed==='iex'?'SINGLE_VENUE':'CONSOLIDATED',verification:'REQUESTED'};
 return {assetClass:'OPTIONS',name:settings.optionsFeed!,origin:settings.optionsFeed==='indicative'?'INDICATIVE_DERIVED':'CONSOLIDATED',verification:'REQUESTED'};
}
function envelope(query:ChainQuery,context:MarketDataRequestContext,observation:MarketDataObservation,feed:MarketFeed){
 return {payloadFormat:'SIXSEVEN_MARKET_DATA',payloadVersion:'1.0.0',provider:'ALPACA',profile:'MARKET_DATA',underlyingSymbol:query.underlyingSymbol,currency:'USD',capturedAt:observation.capturedAt,asOf:context.asOf,maxAgeSeconds:context.maxAgeSeconds,provenance:{kind:'PROVIDER',providerId:'ALPACA',sourceRef:observation.sourceRef},feed};
}
function quoteInput(quote:AlpacaQuoteDto,reference:NativeInstrumentReference,observation:MarketDataObservation,observations:MarketDataObservationContextPort){
 let quoteId:string;
 try{const result=UuidSchema.safeParse(observations.quoteId(reference,observation));if(!result.success)throw new HttpFault('INVALID_RESPONSE');quoteId=result.data;}catch{throw new HttpFault('INVALID_RESPONSE');}
 return {quoteId,...(quote.bid!==undefined?{bid:{value:quote.bid,unit:'USD'}}:{}),...(quote.ask!==undefined?{ask:{value:quote.ask,unit:'USD'}}:{}),...(quote.timestamp!==undefined?{marketTimestamp:quote.timestamp,sourceTimestamp:quote.timestamp}:{})};
}
function optionInput(descriptor:MarketInstrumentDescriptor,quote:AlpacaQuoteDto,context:MarketDataRequestContext,observation:MarketDataObservation,observations:MarketDataObservationContextPort){
 const c=descriptor.contract;
 return {...c,strike:{value:c.strike,unit:'USD'},nativeSymbol:descriptor.nativeReference.providerSymbol,quote:quoteInput(quote,descriptor.nativeReference,observation,observations),...(context.premiumSelection?{premiumSelection:context.premiumSelection}:{})};
}
function safeIssues(issues:readonly NormalizationIssue[],prefix='option'){
 return issues.slice(0,100).map(issue=>{const result=BrokerIssueSchema.safeParse({path:prefix+'.'+issue.path,code:issue.code});return result.success?result.data:{path:'payload',code:'INVALID_VALUE' as const};});
}
export function mapStock(raw:unknown,query:ChainQuery,context:MarketDataRequestContext,observation:MarketDataObservation,observations:MarketDataObservationContextPort,settings:AlpacaPublicSettings):BrokerOutcome<UnderlyingQuote>{
 const quote=parseStock(raw,query.underlyingSymbol);
 const result=normalizeUnderlyingQuote({...envelope(query,context,observation,feedMetadata(settings,true)),quote:quoteInput(quote,{brokerId:'ALPACA',providerSymbol:query.underlyingSymbol},observation,observations)});
 return result.status==='SUCCESS'?result:failure('INVALID_RESPONSE');
}
export function mapContract(raw:unknown,descriptor:MarketInstrumentDescriptor,query:ChainQuery,context:MarketDataRequestContext,observation:MarketDataObservation,observations:MarketDataObservationContextPort,settings:AlpacaPublicSettings):BrokerOutcome<NormalizedOption>{
 const page=parsePage(raw,1,true),entry=page.entries[0];
 if(!entry)return failure('DATA_NOT_FOUND');
 if(entry[0]!==descriptor.nativeReference.providerSymbol)return failure('INVALID_RESPONSE');
 const result=normalizeOptionContract({...envelope(query,context,observation,feedMetadata(settings)),option:optionInput(descriptor,parseQuote(entry[1]),context,observation,observations)});
 return result.status==='SUCCESS'?result:failure('INVALID_RESPONSE');
}
export async function mapChain(raw:unknown,query:ChainQuery,context:MarketDataRequestContext,observation:MarketDataObservation,observations:MarketDataObservationContextPort,settings:AlpacaPublicSettings,registry:MarketInstrumentRegistryPort,credentials:AlpacaCredentials,incomingToken?:string):Promise<BrokerOutcome<OptionChain>>{
 const page=parsePage(raw,query.pageSize);
 if(page.token!==undefined&&page.token===incomingToken)throw new HttpFault('INVALID_PAGINATION');
 const nextCursor=page.token===undefined?undefined:encodeCursor(page.token,query,settings.optionsFeed!,credentials);
 const mapped:unknown[]=[],originalIndices:number[]=[],rejections:MarketDataRejection[]=[];
 for(const [index,entry] of page.entries.entries()){
  const [symbol,snapshot]=entry;
  try{
   if(!nativeSymbolValid(symbol))throw new HttpFault('INVALID_SYMBOL');
   const descriptor=await resolveInstrument(registry,query,{brokerId:'ALPACA',providerSymbol:symbol});
   if(query.expirationAt.availability==='AVAILABLE'&&descriptor.contract.expirationAt!==query.expirationAt.value)throw new HttpFault('INVALID_RESPONSE',{issues:[{path:'option.expirationAt',code:'INVALID_VALUE'}]});
   const quote=parseQuote(snapshot);mapped.push(optionInput(descriptor,quote,context,observation,observations));originalIndices.push(index);
  }catch(e){const code=e instanceof HttpFault?e.reasonCode:'INVALID_RESPONSE';const details=e instanceof HttpFault?e.details:undefined;rejections.push({index,reasonCode:code,...(details?.issues?{issues:details.issues}:{})});}
 }
 const normalized=normalizeOptionChain({...envelope(query,context,observation,feedMetadata(settings)),snapshotId:observation.snapshotId,contracts:mapped,...(nextCursor!==undefined?{nextCursor}:{}),...(query.expirationAt.availability==='AVAILABLE'?{expirationFilter:query.expirationAt.value}:{})});
 if(normalized.status!=='SUCCESS')return failure('INVALID_RESPONSE');
 for(const row of normalized.rejections)rejections.push({index:originalIndices[row.index]!,reasonCode:'INVALID_RESPONSE',issues:safeIssues(row.issues)});
 rejections.sort((a,b)=>a.index-b.index);
 const diagnostics=MarketDataPageDiagnosticsSchema.safeParse({scope:'PAGE',received:page.entries.length,accepted:normalized.accepted,rejected:rejections.length,rejections,hasMore:nextCursor!==undefined});
 if(!diagnostics.success)return failure('INVALID_RESPONSE');
 return {status:'SUCCESS',data:normalized.data,error:null,diagnostics:diagnostics.data};
}
