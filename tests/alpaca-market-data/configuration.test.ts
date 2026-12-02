import {it,expect,vi} from 'vitest';
import {inspect} from 'node:util';
import {parseConfiguration,getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {ConfigurationError} from '../../projects/rest-api/options_api/dist/config/appConfig.js';
import {createAlpacaHttpTransport} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca/httpTransport.js';
import {createSafeLogger} from '../../projects/rest-api/options_api/dist/config/logger.js';
import {configured} from './support.js';
it.each(['iex','sip'])('CFG-03 Cuenta no confundida con feed: stock %s supports both option feeds explicitly',stock=>{
 for(const option of ['indicative','opra'])expect(configured({ALPACA_STOCK_FEED:stock,ALPACA_OPTIONS_FEED:option}).alpacaMarketData).toMatchObject({stockFeed:stock,optionsFeed:option,enabled:true,timeoutMs:10000,maxResponseBytes:2097152});
});
it('AMD-06 Feed no soportado; CFG-03 Rechazo de feeds inválidos desde configuración before client or HTTP',()=>{
 const fetcher=vi.fn<typeof globalThis.fetch>();
 for(const feed of ['delayed_sip','boats','overnight','otc','future_feed'])expect(()=>configured({ALPACA_STOCK_FEED:feed})).toThrow(ConfigurationError);
 for(const feed of ['sip','iex','future_feed'])expect(()=>configured({ALPACA_OPTIONS_FEED:feed})).toThrow(ConfigurationError);
 const config=configured();expect(()=>createAlpacaHttpTransport({...config.alpacaMarketData,stockFeed:'boats' as 'iex'},getAlpacaCredentials(config)!,{fetch:fetcher})).toThrow(ConfigurationError);
 expect(fetcher).not.toHaveBeenCalled();
});
it('CFG-02 Configuración mínima, Activación exclusiva de lectura, Configuración habilitada incompleta',()=>{
 expect(parseConfiguration({}).alpacaMarketData.enabled).toBe(false);
 for(const extra of [{ALPACA_ENABLED:'false'},{ALPACA_API_KEY_ID:''},{ALPACA_API_SECRET_KEY:''},{ALPACA_STOCK_FEED:''},{ALPACA_OPTIONS_FEED:''},{ALPACA_ENVIRONMENT:'PAPER'},{SUPABASE_ENABLED:'true'},{INTEGRATION_PROFILE:'LIVE'},{ALPACA_HTTP_TIMEOUT_MS:'0'},{ALPACA_HTTP_TIMEOUT_MS:'60001'},{ALPACA_HTTP_MAX_RESPONSE_BYTES:'16777217'},{ALPACA_BASE_URL:'https://not-permitted.invalid'}])expect(()=>configured(extra)).toThrow(ConfigurationError);
 expect(()=>parseConfiguration({ALPACA_ENABLED:'true'})).toThrow(ConfigurationError);
 expect(Object.isFrozen(configured())).toBe(true);
});
it('AMD-16 Mensaje o payload malicioso: configuration and credentials redact serialization, inspection and logs',()=>{
 const config=configured(),creds=getAlpacaCredentials(config)!;
 const events:unknown[]=[];const logger=createSafeLogger(x=>events.push(x));
 logger.log({level:'error',action:'REQUEST_ERROR',config,creds});
 const text=JSON.stringify([config,creds,events])+inspect(config)+inspect(creds)+String(creds);
 expect(text).not.toContain('SYNTHETIC');expect(text).not.toContain('APCA-API');expect(text).not.toContain('SECRET_KEY');
 try{configured({ALPACA_HTTP_TIMEOUT_MS:['SYNTHETIC','INVALID'].join('_')});}catch(e){expect(JSON.stringify(e)+String(e)).not.toContain('SYNTHETIC');}
});
