import {it,expect,vi} from 'vitest';
import * as c from '@sixseven/contracts/common';
import * as m from '@sixseven/contracts/market-data';
it('V-5.5 verifies tagged doubles and shared identities without provider traffic',async()=>{
 const first=m.NormalizedOptionSchema.parse(optionFixture());
 const second=m.NormalizedOptionSchema.parse({...optionFixture(),nativeReference:c.available({brokerId:'WEBULL',providerSymbol:'DIFFERENT_NATIVE_SYMBOL'})});
 expect(first.contract.contractId).toBe(second.contract.contractId);
 const double={kind:'TEST_DOUBLE' as const,resolve:async()=>c.available(first.contract.contractId)};
 expect((await double.resolve()).value).toBe(first.contract.contractId);
 const unavailable=m.BrokerFailureSchema.parse({category:'EXTERNAL_PROVIDER',reasonCode:'PROVIDER_NOT_CONFIGURED'});
 expect(unavailable.reasonCode).toBe('PROVIDER_NOT_CONFIGURED');
 const fs=await import('node:fs');
 for(const name of ['ibkr','webull']){
 const text=fs.readFileSync('projects/rest-api/options_api/src/adapters/brokers/'+name+'.ts','utf8');
 expect(text).not.toMatch(/fetch\(|submitOrder|cancelOrder|https?:/);
 }
 const {createAlpacaMarketDataAdapter}=await import('../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js');
 const traffic=vi.fn<typeof globalThis.fetch>();const disabled=createAlpacaMarketDataAdapter({http:{fetch:traffic}});
 const out=await disabled.getUnderlyingQuote({underlyingSymbol:'SPY',brokerId:'ALPACA',profile:'PAPER',pageSize:20,cursor:c.unavailable('NOT_APPLICABLE'),expirationAt:c.unavailable('NOT_APPLICABLE')});
 expect(out.error?.reasonCode).toBe('PROVIDER_NOT_CONFIGURED');expect(traffic).not.toHaveBeenCalled();expect(Object.keys(disabled)).not.toContain('submitOrder');
 expect(fs.readFileSync('projects/rest-api/options_api/src/adapters/brokers/README.md','utf8')).toContain('TEST_DOUBLE');
});
it('V-5.4 describes three future brokers and typed failures without execution methods',()=>{
expect(m.BROKER_DESCRIPTORS.map(x=>x.id)).toEqual(['ALPACA','IBKR','WEBULL']);
expect(m.BROKER_DESCRIPTORS.every(x=>x.activeProfile==='CONTRACT_ONLY'&&x.integration==='NOT_IMPLEMENTED')).toBe(true);
for(const reasonCode of ['PROVIDER_NOT_CONFIGURED','UNSUPPORTED_CAPABILITY'])expect(m.BrokerFailureSchema.safeParse({category:'EXTERNAL_PROVIDER',reasonCode}).success).toBe(true);
expect(m.BrokerDescriptorSchema.safeParse({...m.BROKER_DESCRIPTORS[0],activeProfile:'LIVE'}).success).toBe(false);
});
it('V-5.3 validates freshness from explicit dates and provenance without clock access',()=>{
const meta={provider:'ALPACA',profile:'PAPER',capturedAt:instant,marketTimestamp:c.unavailable('NOT_PROVIDED'),asOf:instant,maxAgeSeconds:60,freshness:'UNKNOWN',provenance:{kind:'FIXTURE',fixtureId:'market'}};
expect(m.MarketMetadataSchema.safeParse(meta).success).toBe(true);
expect(m.MarketMetadataSchema.safeParse({...meta,freshness:'FRESH'}).success).toBe(false);
expect(m.MarketMetadataSchema.parse({...meta,marketTimestamp:c.available('2025-12-31T00:00:00Z'),freshness:'STALE'}).freshness).toBe('STALE');
expect(m.MarketMetadataSchema.parse({...meta,marketTimestamp:c.available(instant),freshness:'FRESH'}).freshness).toBe('FRESH');
});
it('V-5.2 represents chains, expirations and strikes without native payloads',()=>{
const chain=m.OptionChainSchema.parse({snapshotId:id(50),underlyingSymbol:'SPY',currency:'USD',contractVersion:'1.0.0',marketMetadata:marketMetadata(),contracts:[optionFixture()],filtersApplied:{expirationAt:c.unavailable('NOT_APPLICABLE')},nextCursor:c.unavailable('NOT_APPLICABLE')});
expect(chain.contracts[0]?.contract.contractId).toBe(leg().contract.contractId);
expect(m.OptionChainSchema.safeParse({...chain,rawBrokerResponse:{}}).success).toBe(false);
expect(m.ExpirationsSchema.parse({underlyingSymbol:'SPY',expirations:['2027-01-01T00:00:00Z'],contractVersion:'1.0.0'}).expirations).toHaveLength(1);
expect(m.StrikesSchema.parse({underlyingSymbol:'SPY',expirationAt:'2027-01-01T00:00:00Z',strikes:[80,120],currency:'USD',contractVersion:'1.0.0'}).strikes).toHaveLength(2);
});
import {id,instant,leg} from './fixtures.js';
const marketMetadata=()=>({provider:'ALPACA',profile:'PAPER',capturedAt:instant,marketTimestamp:c.unavailable('NOT_PROVIDED'),asOf:instant,maxAgeSeconds:60,freshness:'UNKNOWN',provenance:{kind:'FIXTURE',fixtureId:'market'}});
const quoteFixture=()=>({quoteId:id(50),underlyingSymbol:'SPY',currency:'USD',bid:c.available(1),ask:c.available(2),last:c.unavailable('NOT_PROVIDED'),marketTimestamp:c.unavailable('NOT_PROVIDED'),capturedAt:instant,marketMetadata:marketMetadata(),quality:'VALID'});
const optionFixture=()=>{const {underlyingSymbol,...quote}=quoteFixture();return {contract:leg().contract,nativeReference:c.available({brokerId:'ALPACA',providerSymbol:'FIXTURE_OPTION'}),quote:{...quote,marketPremiumPerUnit:c.unavailable('NOT_PROVIDED')},volatilityAnnual:c.unavailable('NOT_PROVIDED'),greeks:c.unavailable('NOT_PROVIDED')};};
it('V-5.1 preserves missing market values and marks inverted quotes',()=>{
const quote=quoteFixture();
expect(m.UnderlyingQuoteSchema.parse(quote).last.value).toBe(null);
expect(m.UnderlyingQuoteSchema.safeParse({...quote,bid:c.available(3),ask:c.available(2)}).success).toBe(false);
expect(m.UnderlyingQuoteSchema.parse({...quote,bid:c.available(3),ask:c.available(2),quality:'INVALID'}).quality).toBe('INVALID');
expect(m.NormalizedOptionSchema.parse(optionFixture()).volatilityAnnual.reason?.code).toBe('NOT_PROVIDED');
});
it('V-5.3 requires the shared market metadata in every normalized quote and chain',()=>{
 const {marketMetadata:omitted,...quote}=quoteFixture();
 expect(m.UnderlyingQuoteSchema.safeParse(quote).success).toBe(false);
 const {underlyingSymbol,...optionQuote}=quote;
 expect(m.OptionQuoteSchema.safeParse({...optionQuote,marketPremiumPerUnit:c.unavailable('NOT_PROVIDED')}).success).toBe(false);
 const chain={snapshotId:id(50),underlyingSymbol:'SPY',currency:'USD',contractVersion:'1.0.0',contracts:[],filtersApplied:{expirationAt:c.unavailable('NOT_APPLICABLE')},nextCursor:c.unavailable('NOT_APPLICABLE')};
 expect(m.OptionChainSchema.safeParse(chain).success).toBe(false);
 expect(m.OptionChainSchema.parse({...chain,marketMetadata:omitted}).marketMetadata).toEqual(m.MarketMetadataSchema.parse(omitted));
 for(const field of ['provider','profile','provenance','freshness','asOf','maxAgeSeconds','capturedAt','marketTimestamp']){
  const incomplete={...omitted};delete (incomplete as Record<string,unknown>)[field];
  expect(m.UnderlyingQuoteSchema.safeParse({...quote,marketMetadata:incomplete}).success).toBe(false);
  expect(m.OptionChainSchema.safeParse({...chain,marketMetadata:incomplete}).success).toBe(false);
 }
 expect(m.UnderlyingQuoteSchema.safeParse({...quoteFixture(),marketMetadata:{...omitted,capturedAt:'2026-01-02T00:00:00Z'}}).success).toBe(false);
});
