import {z} from 'zod';
import type {ChainQuery} from '@sixseven/contracts/market-data';
import type {AlpacaCredentials} from './credentials.js';
import {HttpFault} from './httpTransport.js';
import {isProviderToken} from './providerToken.js';
const macSchema=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const wrapperSchema=z.strictObject({v:z.literal(2),s:macSchema,t:z.string().refine(isProviderToken),a:macSchema});
const scope=(query:ChainQuery,feed:'indicative'|'opra')=>JSON.stringify({capability:'OPTION_CHAIN',brokerId:'ALPACA',profile:'MARKET_DATA',currency:'USD',underlyingSymbol:query.underlyingSymbol,feed,expirationAt:query.expirationAt.value,pageSize:query.pageSize});
const content=(s:string,t:string)=>JSON.stringify({v:2,s,t});
export function encodeCursor(token:string,query:ChainQuery,feed:'indicative'|'opra',credentials:AlpacaCredentials):string{
 if(!isProviderToken(token))throw new HttpFault('INVALID_PAGINATION');
 const scoped=scope(query,feed);
 // Only query values/token can carry consumer/provider material. Protocol
 // constants and the validated configured feed are owned by the adapter.
 if(credentials.containsSensitiveSerialization([query.underlyingSymbol,query.expirationAt.value,query.pageSize])||credentials.containsSensitiveText(token))throw new HttpFault('INVALID_PAGINATION');
 const s=credentials.cursorMac('SCOPE',scoped),a=credentials.cursorMac('ENVELOPE',content(s,token));
 // Only a keyed digest of the scope is present; no query/configuration is recoverable.
 const cursor=Buffer.from(JSON.stringify({v:2,s,t:token,a}),'utf8').toString('base64url');
 if(cursor.length>2048)throw new HttpFault('INVALID_PAGINATION');return cursor;
}
// Egress reuses this authentication of generated MACs/version, while the
// provider token remains untrusted and literal. No provider-token decoding.
export function verifiedCursorEnvelope(cursor:string,credentials:AlpacaCredentials):{s:string;t:string}{
 if(cursor.length===0||cursor.length>2048||!/^[A-Za-z0-9_-]+$/.test(cursor))throw new HttpFault('INVALID_PAGINATION');
 try{
  const bytes=Buffer.from(cursor,'base64url');if(bytes.toString('base64url')!==cursor)throw new HttpFault('INVALID_PAGINATION');
  const raw:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  const result=wrapperSchema.safeParse(raw);if(!result.success)throw new HttpFault('INVALID_PAGINATION');
  const {s,t,a}=result.data;
  if(!credentials.matchesCursorMac('ENVELOPE',content(s,t),a)||credentials.containsSensitiveText(t))throw new HttpFault('INVALID_PAGINATION');
  return {s,t};
 }catch{throw new HttpFault('INVALID_PAGINATION');}
}
export function decodeCursor(cursor:string,query:ChainQuery,feed:'indicative'|'opra',credentials:AlpacaCredentials):string{
 const {s,t}=verifiedCursorEnvelope(cursor,credentials);
 if(!credentials.matchesCursorMac('SCOPE',scope(query,feed),s))throw new HttpFault('INVALID_PAGINATION');
 return t;// Only the SIXSEVEN wrapper is decoded. The provider token stays literal.
}
