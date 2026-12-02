import {it,expect,vi} from 'vitest';
import {available} from '@sixseven/contracts/common';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {configured,observations,registry,descriptor,query,context,fixture,jsonResponse} from './support.js';
it('W-01/AMD-04 invalid request or registered native casing is INVALID_SYMBOL before HTTP',async()=>{
 const fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(fixture('contract')));
 const port=createAlpacaMarketDataAdapter({configuration:configured(),observations:observations(),registry:{...registry(),findByContractId:async()=>available({...descriptor(),nativeReference:{brokerId:'ALPACA',providerSymbol:'spy270101c00100000'}})},http:{fetch:fetcher}});
 expect((await port.getOptionContract({...query(),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('INVALID_SYMBOL');
 expect((await port.getOptionContract({...query({underlyingSymbol:'spy'}),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('INVALID_SYMBOL');
 expect(fetcher).not.toHaveBeenCalled();
});
it('W-01/AMD-04 malformed remote payload and remote identity mismatch stay INVALID_RESPONSE',async()=>{
 for(const payload of [{snapshots:{[descriptor().nativeReference.providerSymbol]:{latestQuote:{bp:'wrong'}}}},{snapshots:{SPY270101C00100001:{latestQuote:{bp:1,ap:2}}}}]){
  const fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload));
  const port=createAlpacaMarketDataAdapter({configuration:configured(),observations:observations(),registry:registry(),http:{fetch:fetcher}});
  expect((await port.getOptionContract({...query(),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('INVALID_RESPONSE');expect(fetcher).toHaveBeenCalledTimes(1);
 }
 const f=vi.fn<typeof globalThis.fetch>();
 const port=createAlpacaMarketDataAdapter({configuration:configured(),observations:observations(),registry:{...registry(),findByContractId:async()=>available({...descriptor(),contract:{...descriptor().contract,underlyingSymbol:'QQQ'}})},http:{fetch:f}});
 expect((await port.getOptionContract({...query(),contractId:descriptor().contract.contractId},context)).error?.reasonCode).toBe('INVALID_RESPONSE');expect(f).not.toHaveBeenCalled();
});
