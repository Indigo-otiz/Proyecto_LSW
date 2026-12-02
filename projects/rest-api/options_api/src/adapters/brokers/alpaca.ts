import {BROKER_DESCRIPTORS,ChainQuerySchema,MarketDataRequestContextSchema,ReadOnlyMarketDataDescriptorSchema} from '@sixseven/contracts/market-data';
import {UnderlyingSymbolSchema,UuidSchema} from '@sixseven/contracts/common';
import type {MarketDataPort,MarketInstrumentRegistryPort,MarketDataObservationContextPort,MarketDataRequestContext,ChainQuery,BrokerOutcome} from '@sixseven/contracts/market-data';
import {parseConfiguration,getAlpacaCredentials,AlpacaPublicSettingsSchema,type AppConfig} from '../../config/configuration.js';
import {ConfigurationError,deepFreeze} from '../../config/appConfig.js';
import {createAlpacaHttpTransport,HttpFault,failure,type AlpacaHttpDependencies} from './alpaca/httpTransport.js';
import {mapStock,mapContract,mapChain,resolveInstrument,expirationDate} from './alpaca/mapper.js';
import {decodeCursor} from './alpaca/cursor.js';
import {object} from './alpaca/payload.js';
import {protectPublicOutcome,type PublicOperation} from './alpaca/egress.js';
export const ALPACA_DESCRIPTOR=BROKER_DESCRIPTORS.find(x=>x.id==='ALPACA')!;
export type FutureAlpacaAdapter=MarketDataPort & {readonly brokerId:'ALPACA'};
export interface AlpacaMarketDataAdapterOptions {
 configuration?:AppConfig;
 registry?:MarketInstrumentRegistryPort;
 observations?:MarketDataObservationContextPort;
 http?:AlpacaHttpDependencies;
}
export function createAlpacaMarketDataAdapter(options:AlpacaMarketDataAdapterOptions={}):MarketDataPort{
 // Even property access can execute caller code. This boundary begins before
 // the first options/config read and never touches the original thrown value.
 let invalidVariables=['ALPACA_ENABLED'];
 try{
 const config=options.configuration??parseConfiguration({});
 const parsed=AlpacaPublicSettingsSchema.safeParse(config.alpacaMarketData);
 if(!parsed.success){invalidVariables=parsed.error.issues.map(i=>i.path[0]==='stockFeed'?'ALPACA_STOCK_FEED':i.path[0]==='optionsFeed'?'ALPACA_OPTIONS_FEED':'ALPACA_ENABLED');throw new ConfigurationError(invalidVariables);}
 const settings=parsed.data,credentials=getAlpacaCredentials(config);
 const transport=settings.enabled&&credentials?createAlpacaHttpTransport(settings,credentials,options.http):undefined;
 // Capture each callback once, including binding, under the construction
 // boundary. Later methods do not reread executable options/dependency fields.
 const rawRegistry=transport?options.registry:undefined,rawObservations=transport?options.observations:undefined;
 const registry:MarketInstrumentRegistryPort|undefined=rawRegistry===undefined?undefined:Object.freeze({findByContractId:rawRegistry.findByContractId.bind(rawRegistry),findByNativeReference:rawRegistry.findByNativeReference.bind(rawRegistry),expirationDateFor:rawRegistry.expirationDateFor.bind(rawRegistry)});
 const observations:MarketDataObservationContextPort|undefined=rawObservations===undefined?undefined:Object.freeze({capture:rawObservations.capture.bind(rawObservations),quoteId:rawObservations.quoteId.bind(rawObservations)});
 const descriptor=transport?deepFreeze(ReadOnlyMarketDataDescriptorSchema.parse({id:'ALPACA',status:'CONFIGURED',activeProfile:'MARKET_DATA_READ_ONLY',integration:'IMPLEMENTED',access:'READ_ONLY',transport:'REST',capabilities:['UNDERLYING_QUOTE','OPTION_CONTRACT','OPTION_CHAIN'],premiumSelections:['BID','ASK','MID']})):ALPACA_DESCRIPTOR;
 function preflight(raw:unknown,rawContext:MarketDataRequestContext|undefined,operation:'UNDERLYING'|'CHAIN'|'CONTRACT'):{query:ChainQuery;context:MarketDataRequestContext;contractId?:string}{
  if(!transport)throw new HttpFault('PROVIDER_NOT_CONFIGURED');
  if(!object(raw))throw new HttpFault('INVALID_REQUEST');
  if(!UnderlyingSymbolSchema.safeParse(raw.underlyingSymbol).success)throw new HttpFault('INVALID_SYMBOL');
  const {contractId,...base}=raw;
  if(operation!=='CONTRACT'&&contractId!==undefined)throw new HttpFault('INVALID_REQUEST');
  if(!ChainQuerySchema.shape.cursor.safeParse(base.cursor).success)throw new HttpFault('INVALID_PAGINATION');
  const query=ChainQuerySchema.safeParse(base);
  if(!query.success||query.data.brokerId!=='ALPACA'||query.data.profile!=='MARKET_DATA')throw new HttpFault('INVALID_REQUEST');
  if(operation!=='CHAIN'&&query.data.cursor.availability==='AVAILABLE')throw new HttpFault('INVALID_PAGINATION');
  if(operation!=='CHAIN'&&query.data.expirationAt.availability==='AVAILABLE')throw new HttpFault('INVALID_REQUEST');
  const identity=operation==='CONTRACT'?UuidSchema.safeParse(contractId):undefined;
  if(identity&&!identity.success)throw new HttpFault('INVALID_REQUEST');
  if(!object(rawContext)||!observations||operation!=='UNDERLYING'&&!registry)throw new HttpFault('REQUIRED_DATA_MISSING');
  const {signal,...contextValues}=rawContext;
  if(signal!==undefined&&!(signal instanceof AbortSignal))throw new HttpFault('INVALID_REQUEST');
  const context=MarketDataRequestContextSchema.safeParse(contextValues);if(!context.success)throw new HttpFault('INVALID_REQUEST');
  // Inspect free values, not internally named keys or validated protocol
  // selections. A symbol/source timestamp matching a constant is still free.
  if(credentials?.containsSensitiveSerialization([query.data.underlyingSymbol,contractId,context.data.asOf,context.data.maxAgeSeconds]))throw new HttpFault('INVALID_REQUEST');
  if(context.data.premiumSelection==='LAST')throw new HttpFault('UNSUPPORTED_CAPABILITY');
  if(signal?.aborted)throw new HttpFault('CANCELLED');
  return {query:query.data,context:{...context.data,...(signal?{signal}:{})},...(identity?.success?{contractId:identity.data}:{})};
 }
 const guarded=async<T>(action:()=>Promise<BrokerOutcome<T>>,operation:PublicOperation='OTHER'):Promise<BrokerOutcome<T>>=>{
  let outcome:BrokerOutcome<T>;
  try{outcome=await action();}catch(e){
   try{outcome=e instanceof HttpFault?failure(e.reasonCode,e.details):failure('INVALID_RESPONSE');}
   catch{outcome=failure('INVALID_RESPONSE');}
  }
  return protectPublicOutcome(outcome,credentials,operation);
 };
 return Object.freeze({
  brokerId:'ALPACA' as const,
  getCapabilities:()=>protectPublicOutcome({status:'SUCCESS' as const,data:descriptor,error:null},credentials,'CAPABILITIES'),
  getUnderlyingQuote:(q:ChainQuery,c?:MarketDataRequestContext)=>guarded(async()=>{
   const checked=preflight(q,c,'UNDERLYING');return transport!.run({operation:'UNDERLYING',symbol:checked.query.underlyingSymbol,feed:settings.stockFeed!,pageSize:1},observations!, (raw,observation)=>mapStock(raw,checked.query,checked.context,observation,observations!,settings),checked.context.signal);
  },'UNDERLYING'),
  getOptionContract:(q:ChainQuery&{contractId:string},c?:MarketDataRequestContext)=>guarded(async()=>{
   const checked=preflight(q,c,'CONTRACT');const row=await resolveInstrument(registry!,checked.query,checked.contractId!);
   return transport!.run({operation:'CONTRACT',symbol:row.nativeReference.providerSymbol,feed:settings.optionsFeed!,pageSize:1},observations!, (raw,observation)=>mapContract(raw,row,checked.query,checked.context,observation,observations!,settings),checked.context.signal);
  },'CONTRACT'),
  getOptionChain:(q:ChainQuery,c?:MarketDataRequestContext)=>guarded(async()=>{
   const checked=preflight(q,c,'CHAIN');const token=checked.query.cursor.availability==='AVAILABLE'?decodeCursor(checked.query.cursor.value,checked.query,settings.optionsFeed!,credentials!):undefined;
   const date=await expirationDate(registry!,checked.query);
   return transport!.run({operation:'CHAIN',symbol:checked.query.underlyingSymbol,feed:settings.optionsFeed!,pageSize:checked.query.pageSize,...(token!==undefined?{token}:{}),...(date!==undefined?{expirationDate:date}:{})},observations!, (raw,observation)=>mapChain(raw,checked.query,checked.context,observation,observations!,settings,registry!,credentials!,token),checked.context.signal);
  },'CHAIN'),
  listExpirations:()=>guarded(async()=>failure<string[]>('UNSUPPORTED_CAPABILITY')),listStrikes:()=>guarded(async()=>failure<number[]>('UNSUPPORTED_CAPABILITY'))
 });
 }catch{
  // Only adapter-owned variable names/class/message. No instanceof, reads,
  // stringify, toString, message, cause or stack from the discarded exception.
  const safe=new ConfigurationError(invalidVariables);
  // Public construction errors do not carry native/caller stack context.
  delete safe.stack;throw safe;
 }
}
