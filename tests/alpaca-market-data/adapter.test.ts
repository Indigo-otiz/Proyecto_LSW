import {it,expect,vi} from 'vitest';
import {available,unavailable} from '@sixseven/contracts/common';
import * as m from '@sixseven/contracts/market-data';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {query,context,configured,registry,observations,descriptor,nativeSymbol,secondSymbol,at,adapter,fixture} from './support.js';
it('AMD-02 Subyacente y cadena; Contrato individual; AMD-05 Snapshot con métricas adicionales: full private pipeline',async()=>{
 const stock=adapter(fixture('stock'));const q=await stock.port.getUnderlyingQuote(query(),context);expect(q.status).toBe('SUCCESS');if(q.status!=='SUCCESS')return;
 expect(q.data.bid.value).toBe(100);expect(q.data.ask.value).toBe(101);expect(q.data.last.reason?.code).toBe('NOT_PROVIDED');expect(q.data.marketMetadata.sourceTimestamp).toBe('2026-01-01T00:00:00.123456789Z');expect(m.UnderlyingQuoteSchema.safeParse(q.data).success).toBe(true);
 const individual=adapter(fixture('contract'));const one=await individual.port.getOptionContract({...query(),contractId:descriptor().contract.contractId},context);expect(one.status).toBe('SUCCESS');if(one.status==='SUCCESS'){expect(one.data.contract).toEqual(m.MarketInstrumentDescriptorSchema.parse(descriptor()).contract);expect(one.data.quote.marketPremiumPerUnit.value?.premiumPerUnit).toBe(1.5);expect(one.data.volatilityAnnual.reason?.code).toBe('NOT_PROVIDED');expect(one.data.greeks.reason?.code).toBe('NOT_PROVIDED');}
 const chain=adapter(fixture('chain'));const page=await chain.port.getOptionChain(query(),context);expect(page.status).toBe('SUCCESS');if(page.status==='SUCCESS'){expect(page.diagnostics).toMatchObject({received:2,accepted:2,rejected:0,hasMore:false});expect(page.data.marketMetadata.freshness).toBe('UNKNOWN');expect(page.data.contracts[0]?.quote.marketMetadata.sourceTimestamp).not.toBe(page.data.contracts[1]?.quote.marketMetadata.sourceTimestamp);expect(m.OptionChainSchema.safeParse(page.data).success).toBe(true);}
 expect(String(stock.fetcher.mock.calls[0]![0])).toContain('/v2/stocks/SPY/snapshot');expect(String(individual.fetcher.mock.calls[0]![0])).toContain('/v1beta1/options/snapshots?');expect(String(chain.fetcher.mock.calls[0]![0])).toContain('/v1beta1/options/snapshots/SPY?');
});
it.each([['iex','indicative','SINGLE_VENUE','INDICATIVE_DERIVED'],['sip','opra','CONSOLIDATED','CONSOLIDATED']])('AMD-06 Indicative frente a OPRA; stock %s and options %s remain explicit',async(stock,option,stockOrigin,optionOrigin)=>{
 const s=adapter(fixture('stock'),{ALPACA_STOCK_FEED:stock!,ALPACA_OPTIONS_FEED:option!});const q=await s.port.getUnderlyingQuote(query(),context);if(q.status!=='SUCCESS')throw new Error('stock failed');expect(q.data.marketMetadata.feed).toMatchObject({name:stock,origin:stockOrigin,verification:'REQUESTED'});
 const p=adapter(fixture('chain'),{ALPACA_STOCK_FEED:stock!,ALPACA_OPTIONS_FEED:option!});const r=await p.port.getOptionChain(query(),context);if(r.status!=='SUCCESS')throw new Error('chain failed');expect(r.data.marketMetadata.feed).toMatchObject({name:option,origin:optionOrigin});expect(new URL(String(p.fetcher.mock.calls[0]![0])).searchParams.get('feed')).toBe(option);
});
it('AMD-12 Ausencia de configuración; AMD-18 Descriptor de instancia configurada; AMD-02 Capacidad no soportada',async()=>{
 const f=vi.fn<typeof globalThis.fetch>();const disabled=createAlpacaMarketDataAdapter({http:{fetch:f}});expect(disabled.getCapabilities().data).toEqual(m.BROKER_DESCRIPTORS[0]);expect((await disabled.getOptionChain(query(),context)).error?.reasonCode).toBe('PROVIDER_NOT_CONFIGURED');
 const {port,fetcher}=adapter(fixture('chain'));expect(port.getCapabilities().data).toMatchObject({status:'CONFIGURED',access:'READ_ONLY'});expect((await port.listExpirations(query())).error?.reasonCode).toBe('UNSUPPORTED_CAPABILITY');expect((await port.listStrikes(query())).error?.reasonCode).toBe('UNSUPPORTED_CAPABILITY');expect((await port.getOptionChain(query(),{...context,premiumSelection:'LAST'})).error?.reasonCode).toBe('UNSUPPORTED_CAPABILITY');expect((await port.getOptionChain(query())).error?.reasonCode).toBe('REQUIRED_DATA_MISSING');expect(fetcher).not.toHaveBeenCalled();expect(f).not.toHaveBeenCalled();
});
it('AMD-04 Símbolo inválido; Query o registro incoherentes; Símbolo o identidad desconocidos reject before HTTP',async()=>{
 const {port,fetcher}=adapter(fixture('chain'));
 expect((await port.getOptionChain(query({underlyingSymbol:'spy'}),context)).error?.reasonCode).toBe('INVALID_SYMBOL');
 for(const extra of [{brokerId:'WEBULL'},{profile:'PAPER'},{endpointVersion:'external'}])expect((await port.getOptionChain(query(extra),context)).error?.reasonCode).toBe('INVALID_REQUEST');
 expect((await port.getOptionContract({...query(),contractId:'bad'},context)).error?.reasonCode).toBe('INVALID_REQUEST');expect((await port.getOptionContract({...query(),contractId:'10000000-0000-4000-8000-999999999999'},context)).error?.reasonCode).toBe('IDENTITY_NOT_RESOLVED');expect(fetcher).not.toHaveBeenCalled();
 const wrong=createAlpacaMarketDataAdapter({configuration:configured(),observations:observations(),registry:{...registry(),findByContractId:async()=>available({...descriptor(),contract:{...descriptor().contract,underlyingSymbol:'QQQ'}})},http:{fetch:fetcher}});expect((await wrong.getOptionContract({...query(),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('INVALID_RESPONSE');expect(fetcher).not.toHaveBeenCalled();
});
it('AMD-04 Descriptor completo y raíz ajustada uses supplied identity and multiplier without parsing OCC',async()=>{
 const row={...descriptor('SPY1270101C00100000'),contract:{...descriptor().contract,multiplier:10}};const {port}=adapter({snapshots:{[row.nativeReference.providerSymbol]:{latestQuote:{bp:1,ap:2,t:at}}}}, {},[row]);const out=await port.getOptionChain(query(),context);if(out.status!=='SUCCESS')throw new Error('page failed');expect(out.data.contracts[0]?.contract.multiplier).toBe(10);expect(out.data.contracts[0]?.contract.underlyingSymbol).toBe('SPY');
});
it('AMD-11 Página parcial y todos rechazados; MD-07 Página enteramente rechazada preserve original indices',async()=>{
 const payload={snapshots:{UNKNOWN:{latestQuote:{bp:1}},[nativeSymbol]:{latestQuote:{bp:1,ap:2}},[secondSymbol]:{latestQuote:{bp:-1,ap:2}}}};
 const {port}=adapter(payload);const r=await port.getOptionChain(query(),context);if(r.status!=='SUCCESS')throw new Error('page failed');expect(r.diagnostics).toMatchObject({received:3,accepted:1,rejected:2,rejections:[{index:0,reasonCode:'IDENTITY_NOT_RESOLVED'},{index:2,reasonCode:'INVALID_RESPONSE'}]});
 const all=await adapter(payload,{},[]).port.getOptionChain(query(),context);if(all.status!=='SUCCESS')throw new Error('page failed');expect(all.data.contracts).toEqual([]);expect(all.diagnostics).toMatchObject({received:3,accepted:0,rejected:3});
 const dup={...descriptor(secondSymbol,2),contract:descriptor().contract};const duplicate=await adapter(fixture('chain'),{},[descriptor(),dup]).port.getOptionChain(query(),context);if(duplicate.status!=='SUCCESS')throw new Error('page failed');expect(duplicate.diagnostics?.rejections[0]).toMatchObject({index:1,issues:[{code:'DUPLICATE_CONTRACT_ID'}]});
});
it('AMD-11 Cadena vacía frente a contrato sin observación; AMD-09 individual pagination rejected',async()=>{
 const {port}=adapter({snapshots:{}});const empty=await port.getOptionChain(query(),context);expect(empty.diagnostics).toMatchObject({received:0,accepted:0,rejected:0});expect((await port.getOptionContract({...query(),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('DATA_NOT_FOUND');
 expect((await adapter({snapshots:{[nativeSymbol]:{latestQuote:{bp:1}}},next_page_token:'unexpected'}).port.getOptionContract({...query(),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('INVALID_PAGINATION');
});
it('AMD-10 Filtro de expiración uses explicit market date and rejects absent mapping or inconsistent contract',async()=>{
 const q=query({expirationAt:available('2027-01-01T21:00:00Z')});const a=adapter(fixture('chain'));const out=await a.port.getOptionChain(q,context);expect(out.status).toBe('SUCCESS');const params=new URL(String(a.fetcher.mock.calls[0]![0])).searchParams;expect(params.get('expiration_date_gte')).toBe('2027-01-01');expect(params.get('expiration_date_lte')).toBe('2027-01-01');
 const unavailableDate=adapter(fixture('chain'));expect((await unavailableDate.port.getOptionChain(query({expirationAt:available('2027-02-01T21:00:00Z')}),context)).error?.reasonCode).toBe('REQUIRED_DATA_MISSING');expect(unavailableDate.fetcher).not.toHaveBeenCalled();
 const mismatched=await adapter(fixture('chain'),{},[descriptor(),{...descriptor(secondSymbol,2),contract:{...descriptor(secondSymbol,2).contract,expirationAt:'2027-02-01T21:00:00Z'}}]).port.getOptionChain(q,context);expect(mismatched.diagnostics?.rejected).toBe(1);
});
it('AMD-01 Aislamiento del versionado en la frontera Alpaca and repeated deterministic context do not expose provider routes',async()=>{
 const {port}=adapter(fixture('chain'));const first=await port.getOptionChain(query(),context),second=await port.getOptionChain(query(),context);expect(first).toEqual(second);const serialized=JSON.stringify([first,port.getCapabilities()]);expect(serialized).not.toContain('v1beta1');expect(serialized).not.toContain('https://');expect(serialized).not.toContain('/options/');
});
