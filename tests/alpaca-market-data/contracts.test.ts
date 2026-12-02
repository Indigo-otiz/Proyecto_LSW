import {it,expect} from 'vitest';
import * as m from '@sixseven/contracts/market-data';
import {available,unavailable} from '@sixseven/contracts/common';
import {id} from '../fixtures.js';
it('MD-01 Contexto adicional y compatibilidad; MD-06 Registro incompleto: public neutral contexts and registry validate',()=>{
 expect(m.MarketDataRequestContextSchema.safeParse({asOf:'2026-01-01T00:00:00Z',maxAgeSeconds:60,premiumSelection:'LAST'}).success).toBe(true);
 expect(m.MarketDataRequestContextSchema.safeParse({asOf:'no-offset',maxAgeSeconds:-1}).success).toBe(false);
 expect(m.MarketInstrumentDescriptorSchema.safeParse({contract:{contractId:id(1)},nativeReference:{brokerId:'ALPACA',providerSymbol:'OPAQUE'}}).success).toBe(false);
 const legacy:m.MarketDataPort={brokerId:'ALPACA',getCapabilities:()=>({status:'SUCCESS',data:m.BROKER_DESCRIPTORS[0]!,error:null}),getUnderlyingQuote:async()=>({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'PROVIDER_NOT_CONFIGURED'}}),getOptionContract:async()=>({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'UNSUPPORTED_CAPABILITY'}}),getOptionChain:async()=>({status:'FAILURE',data:null,error:{category:'EXTERNAL_PROVIDER',reasonCode:'UNSUPPORTED_CAPABILITY'}}),listExpirations:async()=>({status:'SUCCESS',data:[],error:null}),listStrikes:async()=>({status:'SUCCESS',data:[],error:null})};expect(legacy.getCapabilities().status).toBe('SUCCESS');
});
it('MD-07 Página enteramente rechazada: diagnostics distinguish empty, partial and rejected with original indices',()=>{
 const row={scope:'PAGE',received:2,accepted:0,rejected:2,rejections:[{index:0,reasonCode:'INVALID_RESPONSE'},{index:1,reasonCode:'IDENTITY_NOT_RESOLVED'}],hasMore:false};
 expect(m.MarketDataPageDiagnosticsSchema.safeParse(row).success).toBe(true);
 for(const changes of [{accepted:1},{rejections:[row.rejections[0],row.rejections[0]]},{rejections:[{index:2,reasonCode:'INVALID_RESPONSE'}]}])expect(m.MarketDataPageDiagnosticsSchema.safeParse({...row,...changes}).success).toBe(false);
 expect(m.MarketDataPageDiagnosticsSchema.safeParse({scope:'PAGE',received:0,accepted:0,rejected:0,rejections:[],hasMore:false}).success).toBe(true);
});
it('MD-08 Detalle de proveedor rechazado: safe failures forbid raw objects and unverified entitlement reasons',()=>{
 const generic={category:'EXTERNAL_PROVIDER',reasonCode:'ACCESS_FORBIDDEN',details:{httpStatus:403}};
 expect(m.BrokerFailureSchema.safeParse(generic).success).toBe(true);
 expect(m.BrokerFailureSchema.safeParse({...generic,reasonCode:'FEED_ACCESS_DENIED'}).success).toBe(false);
 expect(m.BrokerFailureSchema.safeParse({...generic,reasonCode:'FEED_ACCESS_DENIED',details:{httpStatus:403,issues:[{path:'feed',code:'DOCUMENTED_VALIDATED_ENTITLEMENT'}]}}).success).toBe(true);
 for(const details of [{headers:{}},{config:{}},{body:'do not reflect'},{issues:[{path:'https://private.invalid',code:'INVALID_VALUE'}]}])expect(m.BrokerFailureSchema.safeParse({...generic,details}).success).toBe(false);
 expect(m.BrokerFailureSchema.safeParse({...generic,retryAfterSeconds:-1}).success).toBe(false);
});
it('MD-03 Perfil y metadata de lectura; MD-01 Aislamiento del versionado en contratos públicos',()=>{
 const metadata={provider:'ALPACA',profile:'MARKET_DATA',capturedAt:'2026-01-01T00:00:00Z',marketTimestamp:unavailable('NOT_PROVIDED'),asOf:'2026-01-01T00:00:00Z',maxAgeSeconds:0,freshness:'UNKNOWN',provenance:{kind:'PROVIDER',providerId:'ALPACA',sourceRef:id(1)},feed:{assetClass:'EQUITY',name:'sip',origin:'CONSOLIDATED',verification:'REQUESTED'}};
 expect(m.MarketMetadataSchema.safeParse(metadata).success).toBe(true);
 for(const extra of [{endpointVersion:'external'},{baseUrl:'https://private.invalid'},{sourceTimestamp:'2026-01-01T00:00:00Z'}])expect(m.MarketMetadataSchema.safeParse({...metadata,...extra}).success).toBe(false);
 expect(m.MarketMetadataSchema.safeParse({...metadata,marketTimestamp:available('2026-01-01T00:00:00Z'),freshness:'FRESH',sourceTimestamp:'2026-01-01T00:00:00.000000000Z'}).success).toBe(true);
 expect(m.BROKER_DESCRIPTORS.every(x=>x.status==='PLANNED')).toBe(true);
});
