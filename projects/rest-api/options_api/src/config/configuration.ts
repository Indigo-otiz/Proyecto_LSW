import {z} from 'zod';
import {DATABASE_DESCRIPTORS} from '@sixseven/contracts/persistence';
import {BROKER_DESCRIPTORS} from '@sixseven/contracts/market-data';
import {BaseEnvironmentSchema,parseBaseConfiguration,ConfigurationError,deepFreeze,envInteger} from './appConfig.js';
import {AlpacaCredentials} from '../adapters/brokers/alpaca/credentials.js';
import type {EnvironmentInput} from './envLoader.js';
import {RuntimeSettings,RUNTIME_SETTING_KEYS,EMPTY_RUNTIME_SETTINGS} from './runtimeSettings.js';
import {FLAG_NAMES,PROFILE_FLAGS,invalidPersistenceVariables} from './persistenceProfile.js';
const disabled=z.literal('false').default('false');
const futureProfile=z.preprocess(x=>x===''?undefined:x,z.enum(['DEMO','PAPER','SANDBOX']).optional());
const optionalFeed=<T extends z.ZodType>(schema:T)=>z.preprocess(x=>x===''?undefined:x,schema.optional());
export const AlpacaPublicSettingsSchema=z.strictObject({enabled:z.boolean(),stockFeed:z.enum(['iex','sip']).optional(),optionsFeed:z.enum(['indicative','opra']).optional(),timeoutMs:z.number().int().min(1).max(60000),maxResponseBytes:z.number().int().min(1).max(16777216)}).superRefine((x,ctx)=>{if(x.enabled&&(!x.stockFeed||!x.optionsFeed))ctx.addIssue({code:'custom',path:['enabled'],message:'Lectura habilitada exige feeds'});});
export type AlpacaPublicSettings=z.infer<typeof AlpacaPublicSettingsSchema>;
const credentials=new WeakMap<object,AlpacaCredentials>();
const runtimeSettings=new WeakMap<object,RuntimeSettings>();
export function getRuntimeSettings(config:object):RuntimeSettings{return runtimeSettings.get(config)??EMPTY_RUNTIME_SETTINGS;}
export function getAlpacaCredentials(config:object):AlpacaCredentials|undefined{return credentials.get(config);}
export const EnvironmentSchema=BaseEnvironmentSchema.extend({
 INTEGRATION_PROFILE:z.enum(['CONTRACT_ONLY','MARKET_DATA_READ_ONLY','F2A_PERSISTENCE']).default('CONTRACT_ONLY'),
 SUPABASE_ENABLED:z.enum(['false','true']).default('false'),MONGODB_ENABLED:z.enum(['false','true']).default('false'),ALPACA_ENABLED:z.enum(['false','true']).default('false'),IBKR_ENABLED:z.enum(['false','true']).default('false'),WEBULL_ENABLED:z.enum(['false','true']).default('false'),
 SUPABASE_URL:z.string().optional(),SUPABASE_SERVICE_ROLE_KEY:z.string().optional(),MONGODB_URI:z.string().optional(),MONGODB_DATABASE:z.string().optional(),
 SUPABASE_DB_URL:z.string().optional(),SUPABASE_DB_POOL_MAX:envInteger(5,50).optional(),DB_CONNECT_TIMEOUT_MS:envInteger(5000,60000).optional(),DB_TRANSACTION_MAX_RETRIES:envInteger(3,10).optional(),
 AUTH_SESSION_TTL_SECONDS:envInteger(28800,86400).optional(),AUTH_COOKIE_ORIGIN:z.string().optional(),AUTH_TRUST_PROXY_LOOPBACK:z.string().optional(),
 ALPACA_ENVIRONMENT:futureProfile,IBKR_ENVIRONMENT:futureProfile,WEBULL_ENVIRONMENT:futureProfile,
 ALPACA_CONTRACTS_ENVIRONMENT:z.string().optional(),
 ALPACA_API_KEY_ID:z.string().max(4096).optional(),ALPACA_API_SECRET_KEY:z.string().max(4096).optional(),
 FINNHUB_API_KEY:z.string().max(4096).optional(),TRADIER_API_TOKEN:z.string().max(4096).optional(),
 GEMINI_API_KEY:z.string().max(4096).optional(),GEMINI_MODEL:z.string().max(128).optional(),
 ALPACA_STOCK_FEED:optionalFeed(z.enum(['iex','sip'])),ALPACA_OPTIONS_FEED:optionalFeed(z.enum(['indicative','opra'])),
 ALPACA_HTTP_TIMEOUT_MS:envInteger(10000,60000),ALPACA_HTTP_MAX_RESPONSE_BYTES:envInteger(2097152,16777216),
 WEBULL_APP_KEY:z.string().optional(),WEBULL_APP_SECRET:z.string().optional(),WEBULL_TRADING_ACCOUNT_ID:z.string().optional(),WEBULL_MARKET_DATA_ENVIRONMENT:z.string().optional(),
 WEBULL_HTTP_TIMEOUT_MS:envInteger(10000,60000).optional(),WEBULL_HTTP_MAX_RESPONSE_BYTES:envInteger(2097152,16777216).optional(),
 ALPACA_DATA_URL:z.enum(['','https://data.alpaca.markets']).optional(),
 IBKR_GATEWAY_URL:z.string().optional(),IBKR_SANDBOX_MODE:z.enum(['','false','true']).optional(),
 IBKR_API_KEY:z.string().max(4096).optional(),IBKR_SECRET_KEY:z.string().max(4096).optional(),
 IBKR_TWS_HOST:z.preprocess(x=>x===''?undefined:x,z.string().min(1).optional()),
 IBKR_TWS_PORT:z.preprocess(x=>x===''?undefined:x,envInteger(7497,65535).optional()),
 IBKR_CLIENT_ID:z.preprocess(x=>x===''?undefined:x,z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().min(1).max(2147483647)).optional()),
 IBKR_PAPER_ACCOUNT_ID:z.string().optional(),
 CREDENTIAL_ENCRYPTION_KEY:z.string().max(4096).optional(),SESSION_SIGNING_KEY:z.string().max(4096).optional()
});
export const ENVIRONMENT_KEYS=Object.freeze(Object.keys(EnvironmentSchema.shape));
export const PRIVATE_RESERVED_KEYS=Object.freeze(['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_DB_URL','MONGODB_URI','MONGODB_DATABASE','ALPACA_API_KEY_ID','ALPACA_API_SECRET_KEY','WEBULL_APP_KEY','WEBULL_APP_SECRET','WEBULL_TRADING_ACCOUNT_ID','IBKR_API_KEY','IBKR_SECRET_KEY','IBKR_GATEWAY_URL','IBKR_SANDBOX_MODE','IBKR_TWS_HOST','IBKR_TWS_PORT','IBKR_CLIENT_ID','IBKR_PAPER_ACCOUNT_ID','CREDENTIAL_ENCRYPTION_KEY','SESSION_SIGNING_KEY','FINNHUB_API_KEY','TRADIER_API_TOKEN','GEMINI_API_KEY']);
const ownPrefix=/^(?:SIXSEVEN_|SUPABASE_|MONGODB_|ALPACA_|IBKR_|WEBULL_|INTEGRATION_|JSON_PAYLOAD_|PORT_|HOST_|LOG_LEVEL_)/;
export function parseConfiguration(input:EnvironmentInput){
 const unknown=Object.keys(input).filter(k=>ownPrefix.test(k)&&!ENVIRONMENT_KEYS.includes(k));
 if(unknown.length)throw new ConfigurationError(unknown);
 const selected=Object.fromEntries(ENVIRONMENT_KEYS.filter(k=>input[k]!==undefined).map(k=>[k,input[k]]));
 const parsed=EnvironmentSchema.safeParse(selected);
 if(!parsed.success)throw new ConfigurationError([...new Set(parsed.error.issues.map(x=>String(x.path[0])))]);
 const x=parsed.data;
 const enabled=x.INTEGRATION_PROFILE==='MARKET_DATA_READ_ONLY';
 const invalid:string[]=[];
 for(const key of FLAG_NAMES){
  if(x[key]!==PROFILE_FLAGS[x.INTEGRATION_PROFILE][key])invalid.push(key);
 }
 if(x.INTEGRATION_PROFILE==='F2A_PERSISTENCE')invalid.push(...invalidPersistenceVariables(x));
 if(enabled){
  if(x.ALPACA_ENABLED!=='true')invalid.push('ALPACA_ENABLED');
  if(x.ALPACA_ENVIRONMENT!==undefined)invalid.push('ALPACA_ENVIRONMENT');
  if(!x.ALPACA_STOCK_FEED)invalid.push('ALPACA_STOCK_FEED');
  if(!x.ALPACA_OPTIONS_FEED)invalid.push('ALPACA_OPTIONS_FEED');
  for(const key of ['ALPACA_API_KEY_ID','ALPACA_API_SECRET_KEY'] as const)if(!x[key]||!/^\S+$/.test(x[key]))invalid.push(key);
 }
 if(invalid.length)throw new ConfigurationError(invalid);
 const alpacaMarketData:AlpacaPublicSettings={enabled,timeoutMs:x.ALPACA_HTTP_TIMEOUT_MS,maxResponseBytes:x.ALPACA_HTTP_MAX_RESPONSE_BYTES,...(x.ALPACA_STOCK_FEED?{stockFeed:x.ALPACA_STOCK_FEED}:{}),...(x.ALPACA_OPTIONS_FEED?{optionsFeed:x.ALPACA_OPTIONS_FEED}:{})};
 const config=deepFreeze({...parseBaseConfiguration(input),integrationProfile:x.INTEGRATION_PROFILE,dataStores:DATABASE_DESCRIPTORS,brokers:BROKER_DESCRIPTORS,alpacaMarketData});
 if(enabled)credentials.set(config,new AlpacaCredentials(x.ALPACA_API_KEY_ID!,x.ALPACA_API_SECRET_KEY!));
 runtimeSettings.set(config,new RuntimeSettings(Object.fromEntries(RUNTIME_SETTING_KEYS.flatMap(key=>x[key]===undefined?[]:[[key,String(x[key])]]))));
 return config;
}
export type AppConfig=ReturnType<typeof parseConfiguration>;
