import {vi} from 'vitest';
import fs from 'node:fs';
import {available,unavailable} from '@sixseven/contracts/common';
import type {ChainQuery,MarketDataRequestContext,MarketInstrumentRegistryPort,MarketInstrumentDescriptor,MarketDataObservationContextPort} from '@sixseven/contracts/market-data';
import {parseConfiguration} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {id} from '../fixtures.js';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
export const at='2026-01-01T00:00:00.000Z';
export const nativeSymbol='SPY270101C00100000';
export const secondSymbol='SPY270101P00110000';
export const context:MarketDataRequestContext={asOf:'2026-01-01T00:00:01Z',maxAgeSeconds:60,premiumSelection:'MID'};
export const query=(extra:Record<string,unknown>={}):ChainQuery=>({underlyingSymbol:'SPY',brokerId:'ALPACA',profile:'MARKET_DATA',pageSize:100,expirationAt:unavailable('NOT_APPLICABLE'),cursor:unavailable('NOT_APPLICABLE'),...extra});
export const descriptor=(symbol=nativeSymbol,n=1):MarketInstrumentDescriptor=>({nativeReference:{brokerId:'ALPACA',providerSymbol:symbol},contract:{contractId:id(100+n),underlyingSymbol:'SPY',currency:'USD',optionType:n===1?'CALL':'PUT',exerciseStyle:'AMERICAN',strike:n===1?100:110,expirationAt:'2027-01-01T21:00:00Z',multiplier:100}});
export function registry(rows:MarketInstrumentDescriptor[]=[descriptor(),descriptor(secondSymbol,2)]):MarketInstrumentRegistryPort{
 return {findByNativeReference:async r=>{const row=rows.find(x=>x.nativeReference.brokerId===r.brokerId&&x.nativeReference.providerSymbol===r.providerSymbol);return row?available(row):unavailable('NOT_PROVIDED');},findByContractId:async id=>{const row=rows.find(x=>x.contract.contractId===id);return row?available(row):unavailable('NOT_PROVIDED');},expirationDateFor:async(s,t)=>s==='SPY'&&t==='2027-01-01T21:00:00.000Z'?available('2027-01-01'):unavailable('NOT_PROVIDED')};
}
export const observations=():MarketDataObservationContextPort=>({capture:()=>({capturedAt:at,sourceRef:id(80),snapshotId:id(90)}),quoteId:r=>id(r.providerSymbol===secondSymbol?202:201)});
export function configured(extra:Record<string,string|undefined>={}){
 // Ephemeral, explicitly synthetic markers; no credential fixture or snapshot.
 const keyId=['SYNTHETIC','KEY','MEMORY'].join('_'),secret=['SYNTHETIC','SECRET','MEMORY'].join('_');
 return parseConfiguration({INTEGRATION_PROFILE:'MARKET_DATA_READ_ONLY',ALPACA_ENABLED:'true',ALPACA_STOCK_FEED:'iex',ALPACA_OPTIONS_FEED:'indicative',ALPACA_API_KEY_ID:keyId,ALPACA_API_SECRET_KEY:secret,...extra});
}
export const jsonResponse=(payload:unknown,status=200,headers:Record<string,string>={})=>new Response(JSON.stringify(payload),{status,headers:{'Content-Type':'application/json',...headers}});
export const fetchResponse=(payload:unknown,status=200,headers:Record<string,string>={})=>vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload,status,headers));
export const fixture=(name:string):unknown=>JSON.parse(fs.readFileSync('tests/alpaca-market-data/fixtures/'+name+'-v1.json','utf8'));
export const adapter=(payload:unknown,extra:Record<string,string>={},rows=[descriptor(),descriptor(secondSymbol,2)])=>{const fetcher=fetchResponse(payload);return {port:createAlpacaMarketDataAdapter({configuration:configured(extra),registry:registry(rows),observations:observations(),http:{fetch:fetcher}}),fetcher};};
