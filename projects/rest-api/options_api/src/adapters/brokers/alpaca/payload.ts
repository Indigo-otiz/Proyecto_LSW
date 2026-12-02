import {UtcInstantInputSchema} from '@sixseven/contracts/common';
import {HttpFault} from './httpTransport.js';
import {isProviderToken} from './providerToken.js';

export interface AlpacaQuoteDto {bid?:number;ask?:number;timestamp?:string;}
export interface AlpacaPageDto {entries:readonly (readonly [string,unknown])[];token?:string;}
export const object=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const invalid=(path='payload'):never=>{throw new HttpFault('INVALID_RESPONSE',{issues:[{path,code:'INVALID_VALUE'}]});};
export function nativeSymbolValid(symbol:string):boolean{return /^[A-Z0-9.]{1,255}$/.test(symbol);}
export function parseQuote(snapshot:unknown):AlpacaQuoteDto{
 if(!object(snapshot))return invalid();
 const raw=snapshot.latestQuote;
 if(raw===undefined||raw===null)throw new HttpFault('REQUIRED_DATA_MISSING',{issues:[{path:'quote',code:'REQUIRED'}]});
 if(!object(raw))return invalid('quote');
 const price=(key:string,path:string):number|undefined=>{const value=raw[key];if(value===undefined||value===null)return undefined;if(typeof value!=='number'||!Number.isFinite(value)||value<0)return invalid(path);return value;};
 const bid=price('bp','quote.bid'),ask=price('ap','quote.ask');
 let timestamp:string|undefined;
 if(raw.t!==undefined&&raw.t!==null){const result=UtcInstantInputSchema.safeParse(raw.t);if(!result.success)return invalid('quote.marketTimestamp');timestamp=result.data;}
 if(bid===undefined&&ask===undefined)throw new HttpFault('REQUIRED_DATA_MISSING',{issues:[{path:'quote',code:'REQUIRED'}]});
 return {...(bid!==undefined?{bid}:{}),...(ask!==undefined?{ask}:{}),...(timestamp!==undefined?{timestamp}:{})};
}
export function parseStock(raw:unknown,symbol:string):AlpacaQuoteDto{
 if(!object(raw)||raw.symbol!==undefined&&raw.symbol!==symbol)return invalid();
 return parseQuote(raw);
}
export function parsePage(raw:unknown,pageSize:number,individual=false):AlpacaPageDto{
 if(!object(raw)||!object(raw.snapshots))return invalid();
 const entries=Object.entries(raw.snapshots);
 if(entries.length>pageSize)throw new HttpFault(individual?'INVALID_RESPONSE':'INVALID_PAGINATION');
 const value=raw.next_page_token;
 if(value!==undefined&&value!==null&&!isProviderToken(value))throw new HttpFault('INVALID_PAGINATION');
 if(individual&&value!==undefined&&value!==null)throw new HttpFault('INVALID_PAGINATION');
 return {entries,...(typeof value==='string'?{token:value}:{})};
}
