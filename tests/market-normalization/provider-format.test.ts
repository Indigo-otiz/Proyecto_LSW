import {it,expect} from 'vitest';
import fs from 'node:fs';
import * as m from '@sixseven/contracts/market-data';
import {id,T0,optionIn,quoteIn,underlyingPayload,chainPayload,deepFreeze} from './fixtures.js';
const feed={assetClass:'OPTIONS',name:'indicative',origin:'INDICATIVE_DERIVED',verification:'REQUESTED'};
const env=(extra:Record<string,unknown>={})=>({payloadFormat:'SIXSEVEN_MARKET_DATA',payloadVersion:'1.0.0',provider:'ALPACA',profile:'MARKET_DATA',capturedAt:T0,asOf:T0,maxAgeSeconds:60,currency:'USD',underlyingSymbol:'SPY',provenance:{kind:'PROVIDER',providerId:'ALPACA',sourceRef:id(80)},feed,...extra});
it('MN-12 public provider README example normalizes without native DTOs',()=>{
 const text=fs.readFileSync('projects/packages/contracts/README.md','utf8').split('### Envelope neutral PROVIDER y lectura')[1]!;
 const example=/```json\r?\n([\s\S]*?)\r?\n```/.exec(text)?.[1];expect(example).toBeTruthy();
 const result=m.normalizeUnderlyingQuote(JSON.parse(example!));expect(result.status).toBe('SUCCESS');
 if(result.status==='SUCCESS')expect(result.data.marketMetadata.sourceTimestamp).toBe('2026-01-01T00:00:00.123456789Z');
});
it('MN-01 Envelope neutral soportado; MN-12 Schemas compartidos intactos: three existing normalizers produce approved contracts',()=>{
 const stock=m.normalizeUnderlyingQuote({...env({feed:{assetClass:'EQUITY',name:'iex',origin:'SINGLE_VENUE',verification:'REQUESTED'}}),quote:quoteIn(1)});
 const option=m.normalizeOptionContract({...env(),option:optionIn(1)});
 const chain=m.normalizeOptionChain({...env(),snapshotId:id(90),contracts:[optionIn(1)]});
 expect(stock.status).toBe('SUCCESS');expect(option.status).toBe('SUCCESS');expect(chain.status).toBe('SUCCESS');
 if(stock.status==='SUCCESS')expect(m.UnderlyingQuoteSchema.safeParse(stock.data).success).toBe(true);
 if(option.status==='SUCCESS')expect(option.data.quote.marketMetadata).toMatchObject({profile:'MARKET_DATA',provenance:{kind:'PROVIDER',sourceRef:id(80)},feed});
 if(chain.status==='SUCCESS'){expect(m.OptionChainSchema.safeParse(chain.data).success).toBe(true);expect(chain.data.marketMetadata.freshness).toBe('UNKNOWN');expect(chain.data.contractVersion).toBe('1.0.0');}
});
it('MN-07 Timestamp fuente preservado: exact nano source and per-quote times survive pure normalization',()=>{
 const raw='2026-01-01T00:00:00.123456789+00:00';
 const input=deepFreeze({...env({asOf:'2026-01-01T00:00:01Z'}),option:optionIn(1,{quote:quoteIn(1,{marketTimestamp:raw,sourceTimestamp:raw})})});
 const a=m.normalizeOptionContract(input);expect(a).toEqual(m.normalizeOptionContract(input));
 if(a.status!=='SUCCESS')throw new Error('provider example failed');
 expect(a.data.quote.marketTimestamp.value).toBe('2026-01-01T00:00:00.123Z');expect(a.data.quote.marketMetadata.sourceTimestamp).toBe(raw);
 const invalid=m.normalizeOptionContract({...input,option:optionIn(1,{quote:quoteIn(1,{sourceTimestamp:raw})})});expect(invalid.status).toBe('FAILURE');
});
it('MN-01 Formato o versión no soportados and MN-07 Proveedor y feed coherentes reject envelopes without partial data',()=>{
 for(const extra of [{payloadVersion:'2.0.0'},{payloadFormat:'REMOTE_JSON'},{profile:'PAPER'},{feed:null},{fixtureId:'cannot-label-provider-fixture'},{provenance:{kind:'ESTIMATED'}},{provenance:{kind:'PROVIDER',providerId:'IBKR',sourceRef:id(80)}},{provenance:{kind:'PROVIDER',providerId:'ALPACA',sourceRef:'bad'}}])expect(m.normalizeOptionContract({...env(extra),option:optionIn(1)}).status).toBe('FAILURE');
 const missing=env();delete (missing as Record<string,unknown>).feed;expect(m.normalizeUnderlyingQuote({...missing,quote:quoteIn(1)}).status).toBe('FAILURE');
});
it('MN-07 Procedencia no soportada: historical FIXTURE behavior is preserved',()=>{
 const original=underlyingPayload();const result=m.normalizeUnderlyingQuote(original);expect(result.status).toBe('SUCCESS');
 if(result.status==='SUCCESS'){expect(result.data.marketMetadata.provenance).toEqual({kind:'FIXTURE',fixtureId:'norm-fixture-1'});expect(result.data.marketMetadata).not.toHaveProperty('feed');}
 expect(m.normalizeUnderlyingQuote(underlyingPayload({}, {provenance:{kind:'PROVIDER'}})).status).toBe('FAILURE');
 expect(m.normalizeUnderlyingQuote(underlyingPayload({sourceTimestamp:T0})).status).toBe('FAILURE');
 expect(m.normalizeUnderlyingQuote(underlyingPayload({bid:null})).status).toBe('FAILURE');
 expect(m.normalizeOptionChain(chainPayload()).status).toBe('SUCCESS');
});
