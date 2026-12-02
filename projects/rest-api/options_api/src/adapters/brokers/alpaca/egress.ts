import {BrokerReasonCodeSchema,BrokerIssueCodeSchema} from '@sixseven/contracts/market-data';
import {UnavailableReasonCodeSchema} from '@sixseven/contracts/common';
import {OptionTypeSchema,ExerciseStyleSchema} from '@sixseven/contracts/quant';
import type {BrokerOutcome} from '@sixseven/contracts/market-data';
import {deepFreeze} from '../../../config/appConfig.js';
import type {AlpacaCredentials} from './credentials.js';
import {failure} from './httpTransport.js';
import {verifiedCursorEnvelope} from './cursor.js';

export type PublicOperation='UNDERLYING'|'CONTRACT'|'CHAIN'|'CAPABILITIES'|'OTHER';
type Policy={kind:'free'}|{kind:'constant';accepts:(value:unknown)=>boolean}|{kind:'shape';fields:Readonly<Record<string,Policy>>}|{kind:'list';item:Policy}|{kind:'cursor'};
const free:Policy={kind:'free'};
const constants=(...values:readonly unknown[]):Policy=>({kind:'constant',accepts:value=>values.includes(value)});
const shape=(fields:Readonly<Record<string,Policy>>):Policy=>({kind:'shape',fields});
const list=(item:Policy):Policy=>({kind:'list',item});
const validated=(accepts:(value:unknown)=>boolean):Policy=>({kind:'constant',accepts});
const availability=(value:Policy)=>shape({availability:constants('AVAILABLE','UNAVAILABLE'),value,reason:shape({code:validated(value=>UnavailableReasonCodeSchema.safeParse(value).success),message:free})});
const provenance=shape({kind:constants('PROVIDER'),providerId:constants('ALPACA'),sourceRef:free});
const metadata=shape({provider:constants('ALPACA'),profile:constants('MARKET_DATA'),capturedAt:free,marketTimestamp:availability(free),asOf:free,maxAgeSeconds:free,freshness:constants('FRESH','STALE','UNKNOWN'),provenance,sourceTimestamp:free,feed:shape({assetClass:constants('EQUITY','OPTIONS'),name:constants('iex','sip','indicative','opra'),origin:constants('SINGLE_VENUE','CONSOLIDATED','INDICATIVE_DERIVED'),verification:constants('REQUESTED')})});
const quoteFields={quoteId:free,currency:constants('USD'),bid:availability(free),ask:availability(free),last:availability(free),marketTimestamp:availability(free),capturedAt:free,marketMetadata:metadata,quality:constants('VALID','INVALID')};
const option=shape({contract:shape({contractId:free,underlyingSymbol:free,currency:constants('USD'),optionType:validated(value=>OptionTypeSchema.safeParse(value).success),exerciseStyle:validated(value=>ExerciseStyleSchema.safeParse(value).success),strike:free,expirationAt:free,multiplier:free}),nativeReference:availability(shape({brokerId:constants('ALPACA'),providerSymbol:free})),quote:shape({...quoteFields,marketPremiumPerUnit:availability(shape({premiumPerUnit:free,selection:constants('BID','ASK','MID'),quoteRef:free,marketTimestamp:availability(free),capturedAt:free,provenance}))}),volatilityAnnual:availability(free),greeks:availability(free)});
const dataPolicies:Readonly<Record<PublicOperation,Policy>>={
 UNDERLYING:shape({...quoteFields,underlyingSymbol:free}),CONTRACT:option,
 CHAIN:shape({snapshotId:free,underlyingSymbol:free,currency:constants('USD'),contractVersion:constants('1.0.0'),marketMetadata:metadata,contracts:list(option),filtersApplied:shape({expirationAt:availability(free)}),nextCursor:availability({kind:'cursor'})}),
 CAPABILITIES:shape({id:constants('ALPACA'),status:constants('PLANNED','CONFIGURED'),activeProfile:constants('CONTRACT_ONLY','MARKET_DATA_READ_ONLY'),integration:constants('NOT_IMPLEMENTED','IMPLEMENTED'),access:constants('READ_ONLY'),transport:constants('REST'),capabilities:list(constants('UNDERLYING_QUOTE','OPTION_CONTRACT','OPTION_CHAIN')),premiumSelections:list(constants('BID','ASK','MID'))}),OTHER:free
};
const reason=validated(value=>BrokerReasonCodeSchema.safeParse(value).success);
// Finite codes are canonical protocol choices. Even an allowlisted path is a
// free string (callback HttpFault details can supply one), not a trusted code.
const issue=shape({path:free,code:validated(value=>BrokerIssueCodeSchema.safeParse(value).success)});
const httpStatus=validated(value=>typeof value==='number'&&Number.isInteger(value)&&value>=100&&value<=599);
const pageCount=validated(value=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=100);
const error=shape({category:constants('EXTERNAL_PROVIDER'),reasonCode:reason,details:shape({httpStatus,issues:list(issue),rateLimit:shape({limit:free,remaining:free,resetEpochSeconds:free})}),retryAfterSeconds:free});
const diagnostics=shape({scope:constants('PAGE'),received:pageCount,accepted:pageCount,rejected:pageCount,hasMore:constants(true,false),rejections:list(shape({index:pageCount,reasonCode:reason,issues:list(issue)}))});

// Provenance projection over normalized internal outcomes, not a normalizer.
// A word is trusted only at its internally generated protocol position. The
// same word in any free value/key still fails closed.
function sensitive(value:unknown,policy:Policy,credentials:AlpacaCredentials):boolean{
 // Null/omission are structural absence, not a remote string spelling "null".
 if(value===null||value===undefined)return false;
 if(policy.kind==='constant'&&policy.accepts(value))return false;
 if(policy.kind==='cursor'&&typeof value==='string'){
  try{verifiedCursorEnvelope(value,credentials);return false;}catch{return true;}
 }
 if(policy.kind==='list'&&Array.isArray(value))return value.some(item=>sensitive(item,policy.item,credentials));
 if(policy.kind==='shape'&&value!==null&&typeof value==='object'&&!Array.isArray(value)){
  return Object.entries(value).some(([key,child])=>Object.hasOwn(policy.fields,key)?sensitive(child,policy.fields[key]!,credentials):credentials.containsSensitiveSerialization({[key]:child}));
 }
 return credentials.containsSensitiveSerialization(value);
}
function canonicalPublicJson(value:unknown):void{
 const pending=[value];
 while(pending.length){
  const item=pending.pop();
  if(item===null||item===undefined||typeof item==='string'||typeof item==='boolean')continue;
  if(typeof item==='number'&&Number.isFinite(item))continue;
  if(typeof item!=='object')throw new TypeError('INVALID_RESPONSE');
  if(!Array.isArray(item)){const prototype=Object.getPrototypeOf(item);if(prototype!==Object.prototype&&prototype!==null)throw new TypeError('INVALID_RESPONSE');}
  for(const [key,child] of Object.entries(item)){
   // Public Market Data zero has no signed-zero meaning. Canonicalize only
   // numeric zero in this owned snapshot, without rounding/coercing any other
   // value or changing common normalization/financial calculations.
   if(typeof child==='number'&&child===0)(item as Record<string,unknown>)[key]=0;
   pending.push(child);
  }
 }
}
export function protectPublicOutcome<T>(outcome:BrokerOutcome<T>,credentials?:AlpacaCredentials,operation:PublicOperation='OTHER'):BrokerOutcome<T>{
 try{
  // Snapshot once: executable getters/toJSON/proxies cannot survive egress or
  // change serialization after the check. Never inspect a thrown value.
  const snapshot=structuredClone(outcome);JSON.stringify(snapshot);canonicalPublicJson(snapshot);
  const policy=shape({status:constants('SUCCESS','FAILURE'),data:dataPolicies[operation],error,diagnostics});
  if(!credentials||!sensitive(snapshot,policy,credentials))return operation==='CAPABILITIES'?deepFreeze(snapshot):snapshot;
 }catch{/* Discard original exception without message/cause/stack access. */}
 // Trusted protocol constants, not echoes of credential text.
 return failure<T>('INVALID_RESPONSE');
}
