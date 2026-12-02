import {it,expect,vi,afterEach} from 'vitest';
import {ApiClient} from '../../projects/frontend/options-ui/src/services/api.js';
import type {BrokerType} from '../../projects/frontend/options-ui/src/types.js';
afterEach(()=>vi.unstubAllGlobals());
it.each([['ALPACA_PAPER','ALPACA'],['WEBULL_PAPER','WEBULL'],['IBKR_GATEWAY','IBKR'],['IBKR_TWS','IBKR']] as const)('preserves %s headers, body and normalization',async(broker:BrokerType,normalized)=>{
 const transport=vi.fn().mockResolvedValue(new Response(JSON.stringify({success:true,data:{id:'order-double'}}),{status:201}));
 vi.stubGlobal('fetch',transport);
 const client=new ApiClient('MONGODB',broker);client.setActiveCredentials('SYNTHETIC_KEY','SYNTHETIC_SECRET');
 const result=await client.submitOrder({clientOrderId:'fixed-id',accountId:'account-id',accountReference:'account-reference',broker,strategyType:'CASH_SECURED_PUT',symbol:' aapl ',optionSymbol:' AAPL261120P00100000 ',contractsCount:2,strikePriceUSD:100,limitPriceUSD:1.25});
 expect(result.success).toBe(true);expect(transport).toHaveBeenCalledTimes(1);
 const [url,request]=transport.mock.calls[0]!;expect(url).toBe('/api/v2/orders');expect(request.method).toBe('POST');
 expect(request.headers).toEqual({'Content-Type':'application/json','X-Datastore-Mode':'MONGODB','X-Broker-Target':broker,'APCA-API-KEY-ID':'SYNTHETIC_KEY','x-api-key':'SYNTHETIC_KEY','x-app-key':'SYNTHETIC_KEY','APCA-API-SECRET-KEY':'SYNTHETIC_SECRET','x-api-secret':'SYNTHETIC_SECRET'});
 expect(JSON.parse(request.body)).toEqual({clientOrderId:'fixed-id',clientIntentId:'fixed-id',accountId:'account-id',accountReference:'account-reference',broker:normalized,strategyType:'CASH_SECURED_PUT',symbol:'AAPL',underlyingSymbol:'AAPL',optionSymbol:'AAPL261120P00100000',occSymbol:'AAPL261120P00100000',orderAction:'SELL_TO_OPEN',side:'SELL_TO_OPEN',contractsCount:2,quantity:2,strikeCents:10000,strikePriceCents:10000,limitPriceCents:125,orderType:'LIMIT',autoSubmit:true});
 expect(request.body).not.toContain('credentials');expect(request.body).not.toContain('SYNTHETIC_KEY');expect(request.body).not.toContain('SYNTHETIC_SECRET');
});
