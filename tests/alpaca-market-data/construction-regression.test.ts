import {it,expect,vi} from 'vitest';
import {inspect} from 'node:util';
import {createAlpacaMarketDataAdapter,type AlpacaMarketDataAdapterOptions} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {ConfigurationError} from '../../projects/rest-api/options_api/dist/config/appConfig.js';
import {configured,observations,registry,query,context,jsonResponse} from './support.js';

const key=['CONSTRUCTION','PRIVATE','KEY'].join('_'),secret=['CONSTRUCTION','PRIVATE','SECRET'].join('_');
const options=():AlpacaMarketDataAdapterOptions=>({configuration:configured({ALPACA_API_KEY_ID:key,ALPACA_API_SECRET_KEY:secret}),registry:registry(),observations:observations(),http:{fetch:vi.fn<typeof globalThis.fetch>(async()=>jsonResponse({snapshots:{}}))}});
const safe=(value:unknown)=>{for(const text of [JSON.stringify(value),inspect(value,{depth:20}),String(value)])for(const marker of [key,secret])expect(text?.includes(marker)??false,'original private material must not escape').toBe(false);};
function rejects(read:()=>unknown){let error:unknown;try{read();}catch(e){error=e;}
 expect(error).toBeInstanceOf(ConfigurationError);expect((error as ConfigurationError).variables).toEqual(['ALPACA_ENABLED']);
 expect((error as Error).cause).toBeUndefined();expect((error as Error).stack).toBeUndefined();safe(error);safe({message:(error as Error).message,stack:(error as Error).stack});
}
it.each(['configuration','http','registry','observations'] as const)('C2-01/AMD-16 construction property %s getter discards Error/cause without HTTP',field=>{
 const input=options(),fetcher=input.http!.fetch as ReturnType<typeof vi.fn>;
 Object.defineProperty(input,field,{get(){const e=new Error(field==='configuration'?key:secret,{cause:new Error(key)});Object.assign(e,{diagnostic:secret});throw e;}});
 rejects(()=>createAlpacaMarketDataAdapter(input));expect(fetcher).not.toHaveBeenCalled();
});
it.each(['fetch','monotonicNow'] as const)('C2-01/AMD-16 transport %s getter is covered before construction completes',field=>{
 const input=options();Object.defineProperty(input.http,field,{get(){throw new Error(secret,{cause:key});}});rejects(()=>createAlpacaMarketDataAdapter(input));
});
it.each(['findByContractId','findByNativeReference','expirationDateFor'] as const)('C2-01/AMD-16 registry callback %s getter is read under boundary',field=>{
 const input=options();Object.defineProperty(input.registry,field,{get(){throw secret;}});rejects(()=>createAlpacaMarketDataAdapter(input));
});
it.each(['capture','quoteId'] as const)('C2-01/AMD-16 observation callback %s getter is read under boundary',field=>{
 const input=options();Object.defineProperty(input.observations,field,{get(){throw {get message(){throw key;}};}});rejects(()=>createAlpacaMarketDataAdapter(input));
});
it.each(['string','object','toString','proxy','revoked'] as const)('C2-01/AMD-16 arbitrary thrown %s is never inspected or coerced',kind=>{
 let touched=0;const input=options();let thrown:unknown;
 if(kind==='string')thrown=secret;
 else if(kind==='object')thrown={get message(){touched++;throw secret;},get cause(){touched++;throw key;},get stack(){touched++;throw secret;},toJSON(){touched++;throw key;}};
 else if(kind==='toString')thrown={toString(){touched++;throw secret;},[Symbol.toPrimitive](){touched++;throw key;}};
 else if(kind==='proxy')thrown=new Proxy({}, {get(){touched++;throw secret;},getPrototypeOf(){touched++;throw secret;},ownKeys(){touched++;throw key;}});
 else{const revocable=Proxy.revocable({},{});thrown=revocable.proxy;revocable.revoke();}
 Object.defineProperty(input,'http',{get(){throw thrown;}});rejects(()=>createAlpacaMarketDataAdapter(input));expect(touched).toBe(0);
});
it('C2-01/AMD-16 config/settings and options proxies fail safely without traversing thrown values',()=>{
 const input=options();input.configuration=new Proxy(input.configuration!,{get(){throw new Error(key);}});rejects(()=>createAlpacaMarketDataAdapter(input));
 rejects(()=>createAlpacaMarketDataAdapter(new Proxy(options(),{get(){throw secret;}})));
 const second=options();second.configuration={get alpacaMarketData(){throw secret;}} as typeof second.configuration;rejects(()=>createAlpacaMarketDataAdapter(second));
});
it('C2-01/AMD-16 normal factory retains callback binding and snapshots dependency access once',async()=>{
 const input=options(),base=observations();let reads=0;
 const source={base,capture(){return this.base.capture();},quoteId:base.quoteId};
 Object.defineProperty(input,'observations',{get(){reads++;if(reads>1)throw secret;return source;}});
 const port=createAlpacaMarketDataAdapter(input);expect(reads).toBe(1);expect(port.getCapabilities().status).toBe('SUCCESS');
 const a=await port.getOptionChain(query(),context),b=await port.getOptionChain(query(),context);expect(a.status).toBe('SUCCESS');expect(b).toEqual(a);safe(a);expect(reads).toBe(1);
});
