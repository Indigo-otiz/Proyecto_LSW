import {it,expect,describe} from 'vitest';
import * as m from '@sixseven/contracts/market-data';
import {id,T0,envelope,optionIn,optionPayload,underlyingPayload,chainPayload} from './fixtures.js';
const issues=(r:{error:unknown})=>((r.error as {details:{issues:{path:string;code:string}[]}}).details.issues);
describe('MN-01 versioned input and contract output',()=>{
it('normalizes a complete chain into a valid OptionChain',()=>{
const r=m.normalizeOptionChain(chainPayload());
expect(r.status).toBe('SUCCESS');
if(r.status!=='SUCCESS')return;
expect(m.OptionChainSchema.safeParse(r.data).success).toBe(true);
expect(r.data.contractVersion).toBe('1.0.0');
expect(r.data.contracts).toHaveLength(3);
});
it('normalizes an underlying quote and a single option',()=>{
const u=m.normalizeUnderlyingQuote(underlyingPayload());
expect(u.status).toBe('SUCCESS');
if(u.status==='SUCCESS'){expect(m.UnderlyingQuoteSchema.safeParse(u.data).success).toBe(true);expect(u.data.underlyingSymbol).toBe('SPY');expect(u.data.quoteId).toBe(id(1));}
const o=m.normalizeOptionContract(optionPayload());
expect(o.status).toBe('SUCCESS');
if(o.status==='SUCCESS')expect(m.NormalizedOptionSchema.safeParse(o.data).success).toBe(true);
});
it('rejects unsupported format, version and unknown keys without partial output',()=>{
const format=m.normalizeOptionChain({...chainPayload(),payloadFormat:'ALPACA_NATIVE'});
expect(format.status).toBe('FAILURE');
if(format.status==='FAILURE'){expect(format.error.category).toBe('VALIDATION');expect(format.error.reasonCode).toBe('UNSUPPORTED_PAYLOAD_FORMAT');expect(format.data).toBeNull();expect(format.rejections).toEqual([]);}
const version=m.normalizeUnderlyingQuote({...underlyingPayload(),payloadVersion:'2.0.0'});
expect(version.status==='FAILURE'&&version.error.reasonCode).toBe('UNSUPPORTED_PAYLOAD_VERSION');
const extra=m.normalizeOptionContract({...optionPayload(),rawBrokerResponse:{}});
expect(extra.status==='FAILURE'&&issues(extra)).toEqual([{path:'rawBrokerResponse',code:'UNKNOWN_KEY'}]);
const nested=m.normalizeUnderlyingQuote(underlyingPayload({vendorField:1}));
expect(nested.status==='FAILURE'&&issues(nested)).toEqual([{path:'quote.vendorField',code:'UNKNOWN_KEY'}]);
});
it('rejects non-object and null payloads as INVALID_PAYLOAD',()=>{
for(const raw of [null,undefined,42,'x',[]]){
const r=m.normalizeOptionChain(raw);
expect(r.status).toBe('FAILURE');
if(r.status==='FAILURE')expect(r.error.reasonCode).toBe('INVALID_PAYLOAD');
}
});
});
describe('MN-02 supplied identity',()=>{
it('keeps supplied UUIDs and never generates identifiers',()=>{
const r=m.normalizeOptionChain(chainPayload());
if(r.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(r.data.snapshotId).toBe(id(50));
expect(r.data.contracts.map(c=>c.contract.contractId)).toEqual([id(101),id(102),id(103)]);
expect(r.data.contracts.map(c=>c.quote.quoteId)).toEqual([id(201),id(202),id(203)]);
const text=JSON.stringify(r.data);
const uuids=new Set(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g));
expect([...uuids].sort()).toEqual([id(50),id(101),id(102),id(103),id(201),id(202),id(203)].sort());
});
it('gives equal contracts for equivalent payloads from different providers',()=>{
const alpaca=m.normalizeOptionContract(optionPayload({nativeSymbol:'ALPACA_SYMBOL'},{provider:'ALPACA'}));
const webull=m.normalizeOptionContract(optionPayload({nativeSymbol:'WEBULL_SYMBOL'},{provider:'WEBULL',fixtureId:'norm-fixture-2'}));
if(alpaca.status!=='SUCCESS'||webull.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(alpaca.data.contract).toEqual(webull.data.contract);
expect(alpaca.data.nativeReference.value).toEqual({brokerId:'ALPACA',providerSymbol:'ALPACA_SYMBOL'});
expect(webull.data.nativeReference.value).toEqual({brokerId:'WEBULL',providerSymbol:'WEBULL_SYMBOL'});
expect(alpaca.data.quote.marketMetadata.provenance).toEqual({kind:'FIXTURE',fixtureId:'norm-fixture-1'});
expect(webull.data.quote.marketMetadata.provenance).toEqual({kind:'FIXTURE',fixtureId:'norm-fixture-2'});
});
it('treats a missing native symbol as NOT_PROVIDED, not as identity',()=>{
const {nativeSymbol,...rest}=optionIn(1);void nativeSymbol;
const r=m.normalizeOptionContract({...envelope(),option:rest});
if(r.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(r.data.nativeReference).toEqual({availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'}});
});
it('rejects missing or invalid identity and lowercase or padded symbols without correcting them',()=>{
const {contractId,...noId}=optionIn(1);void contractId;
const missing=m.normalizeOptionContract({...envelope(),option:noId});
expect(missing.status==='FAILURE'&&issues(missing)).toEqual([{path:'option.contractId',code:'REQUIRED'}]);
const bad=m.normalizeOptionContract(optionPayload({contractId:'not-a-uuid'}));
expect(bad.status==='FAILURE'&&issues(bad)).toEqual([{path:'option.contractId',code:'INVALID_VALUE'}]);
const lower=m.normalizeUnderlyingQuote(underlyingPayload({},{underlyingSymbol:'spy'}));
expect(lower.status==='FAILURE'&&issues(lower)).toEqual([{path:'underlyingSymbol',code:'INVALID_VALUE'}]);
const padded=m.normalizeUnderlyingQuote(underlyingPayload({},{underlyingSymbol:' SPY'}));
expect(padded.status).toBe('FAILURE');
});
});
describe('MN-09 envelope errors',()=>{
it('fails on missing or unsupported currency with the field path',()=>{
const {currency,...noCurrency}=envelope();void currency;
const missing=m.normalizeOptionChain({...noCurrency,snapshotId:id(50),contracts:[]});
expect(missing.status==='FAILURE'&&issues(missing)).toEqual([{path:'currency',code:'REQUIRED'}]);
const eur=m.normalizeOptionChain(chainPayload([],{currency:'EUR'}));
expect(eur.status==='FAILURE'&&issues(eur)).toEqual([{path:'currency',code:'INVALID_VALUE'}]);
if(eur.status==='FAILURE')expect(eur.rejections).toEqual([]);
});
it('never echoes raw payload values in errors',()=>{
const secret='SECRET-VALUE-9f3a';
const r=m.normalizeOptionContract(optionPayload({strike:{value:secret,unit:'USD'},contractId:secret},{fixtureId:'ok',asOf:secret}));
expect(r.status).toBe('FAILURE');
expect(JSON.stringify(r)).not.toContain(secret);
});
it('classifies invalid user data as VALIDATION, never INTERNAL',()=>{
const bad=m.normalizeOptionChain(chainPayload([optionIn(1)],{maxAgeSeconds:-1}));
expect(bad.status==='FAILURE'&&bad.error.category).toBe('VALIDATION');
});
});
describe('MN-05 absent versus null reports exactly one issue',()=>{
it('reports a single REQUIRED for an omitted object and a single NULL_NOT_ALLOWED for null',()=>{
const {option,...noOption}=optionPayload();void option;
const omitted=m.normalizeOptionContract(noOption);
expect(omitted.status==='FAILURE'&&issues(omitted)).toEqual([{path:'option',code:'REQUIRED'}]);
const nulled=m.normalizeOptionContract({...noOption,option:null});
expect(nulled.status==='FAILURE'&&issues(nulled)).toEqual([{path:'option',code:'NULL_NOT_ALLOWED'}]);
const {quote,...noQuote}=underlyingPayload();void quote;
expect(issues(m.normalizeUnderlyingQuote(noQuote) as {error:unknown})).toEqual([{path:'quote',code:'REQUIRED'}]);
expect(issues(m.normalizeUnderlyingQuote({...noQuote,quote:null}) as {error:unknown})).toEqual([{path:'quote',code:'NULL_NOT_ALLOWED'}]);
const {quote:optionQuote,...noOptionQuote}=optionIn(1);void optionQuote;
const missing=m.normalizeOptionContract({...envelope(),option:noOptionQuote});
expect(missing.status==='FAILURE'&&issues(missing)).toEqual([{path:'option.quote',code:'REQUIRED'}]);
const nullQuote=m.normalizeOptionContract(optionPayload({quote:null}));
expect(nullQuote.status==='FAILURE'&&issues(nullQuote)).toEqual([{path:'option.quote',code:'NULL_NOT_ALLOWED'}]);
});
});
describe('MN-07 envelope instants and provenance',()=>{
it('accepts FIXTURE and rejects PROVIDER and ESTIMATED provenance',()=>{
expect(m.normalizeUnderlyingQuote(underlyingPayload({},{provenance:{kind:'FIXTURE'}})).status).toBe('SUCCESS');
for(const kind of ['PROVIDER','ESTIMATED']){
const r=m.normalizeUnderlyingQuote(underlyingPayload({},{provenance:{kind}}));
expect(r.status).toBe('FAILURE');
if(r.status==='FAILURE'){expect(r.error.reasonCode).toBe('UNSUPPORTED_PROVENANCE');expect(issues(r)).toEqual([{path:'provenance.kind',code:'UNSUPPORTED_PROVENANCE'}]);}
}
});
it('rejects CONTRACT_ONLY as provider profile',()=>{
const r=m.normalizeUnderlyingQuote(underlyingPayload({},{profile:'CONTRACT_ONLY'}));
expect(r.status==='FAILURE'&&issues(r)).toEqual([{path:'profile',code:'INVALID_VALUE'}]);
});
it('normalizes offsets to UTC and rejects instants without offset',()=>{
const r=m.normalizeUnderlyingQuote(underlyingPayload({marketTimestamp:'2025-12-31T19:00:00-05:00'},{capturedAt:'2026-01-01T01:00:00+01:00',asOf:T0}));
if(r.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(r.data.capturedAt).toBe('2026-01-01T00:00:00.000Z');
expect(r.data.marketTimestamp.value).toBe('2026-01-01T00:00:00.000Z');
expect(r.data.marketMetadata.capturedAt).toBe(r.data.capturedAt);
expect(r.data.marketMetadata.marketTimestamp).toEqual(r.data.marketTimestamp);
const naive=m.normalizeUnderlyingQuote(underlyingPayload({},{capturedAt:'2026-01-01T00:00:00'}));
expect(naive.status==='FAILURE'&&issues(naive)).toEqual([{path:'capturedAt',code:'INVALID_VALUE'}]);
});
});
