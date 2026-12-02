import {describe,it,expect,vi} from 'vitest';
import fs from 'node:fs';
import {inspect} from 'node:util';
import {parse} from 'dotenv';
import {parseConfiguration,getRuntimeSettings,ENVIRONMENT_KEYS} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {createEnvironmentLoader} from '../../projects/rest-api/options_api/dist/config/envLoader.js';

const readOnly={INTEGRATION_PROFILE:'MARKET_DATA_READ_ONLY',ALPACA_ENABLED:'true',ALPACA_API_KEY_ID:'SYNTHETIC_KEY_ID',ALPACA_API_SECRET_KEY:'SYNTHETIC_SECRET',ALPACA_STOCK_FEED:'iex',ALPACA_OPTIONS_FEED:'indicative'};
describe('shared configuration contract',()=>{
 const flags=['SUPABASE_ENABLED','MONGODB_ENABLED','ALPACA_ENABLED','IBKR_ENABLED','WEBULL_ENABLED'];
 it.each(flags)('rejects %s in CONTRACT_ONLY',flag=>{
  expect(()=>parseConfiguration({[flag]:'true'})).toThrow(flag);
 });
 it.each(flags.filter(x=>x!=='ALPACA_ENABLED'))('rejects %s in read-only',flag=>{
  expect(()=>parseConfiguration({...readOnly,[flag]:'true'})).toThrow(flag);
 });
 it('keeps read-only opt-in valid and rejects undefined profile without echo',()=>{
  expect(parseConfiguration(readOnly).alpacaMarketData.enabled).toBe(true);
  expect(()=>parseConfiguration({INTEGRATION_PROFILE:'PERSISTENCE'})).toThrow('INTEGRATION_PROFILE');
  try{parseConfiguration({...readOnly,IBKR_ENABLED:'true',WEBULL_APP_SECRET:'PRIVATE_TEST_MATERIAL'});}catch(error){expect(String(error)).not.toContain('PRIVATE_TEST_MATERIAL');}
 });
 it('keeps host defaults and explicit process > file > defaults independently of cwd',()=>{
  expect(parseConfiguration({}).host).toBe('0.0.0.0');
  const readFile=vi.fn(()=>'HOST=127.0.0.1\nPORT=3000');
  const loader=createEnvironmentLoader({processValues:{PORT:'4000'},readFile});
  expect(parseConfiguration(loader())).toMatchObject({host:'127.0.0.1',port:4000});
  expect(loader()).toBe(loader());expect(readFile).toHaveBeenCalledTimes(1);
 });
 it('never mutates process env, including an injected process snapshot',()=>{
  const before={...process.env};
  const loader=createEnvironmentLoader({processValues:{PORT:'4001'},readFile:()=> 'PORT=3000\nSYNTHETIC_LOADER_ONLY=not-global'});
  expect(loader()).toMatchObject({PORT:'4001',SYNTHETIC_LOADER_ONLY:'not-global'});
  expect(process.env).toEqual(before);expect(Object.isFrozen(loader())).toBe(true);
 });
 it('keeps private settings immutable and redacted from public/JSON/inspection',()=>{
  const config=parseConfiguration({IBKR_API_KEY:'SYNTHETIC_IBKR_KEY',SUPABASE_DB_URL:'SYNTHETIC_DB_URI',IBKR_TWS_PORT:'7497',IBKR_CLIENT_ID:'1'});
  const settings=getRuntimeSettings(config);
  expect(settings.get('IBKR_API_KEY')).toBe('SYNTHETIC_IBKR_KEY');
  expect(settings.get('IBKR_TWS_PORT')).toBe('7497');expect(settings.get('IBKR_CLIENT_ID')).toBe('1');
  expect(Object.isFrozen(settings)).toBe(true);
  for(const output of [JSON.stringify(config),JSON.stringify(settings),inspect(settings)]){
   expect(output).not.toContain('SYNTHETIC_IBKR_KEY');expect(output).not.toContain('SYNTHETIC_DB_URI');
  }
 });
 it.each(['0','-1','1.5','2147483648','x'])('rejects invalid private integer %s safely',value=>{
  expect(()=>parseConfiguration({IBKR_CLIENT_ID:value})).toThrow('IBKR_CLIENT_ID');
 });
 it('compares the environment inventory to an independent closed list',()=>{
  const expected=`NODE_ENV PORT HOST LOG_LEVEL JSON_PAYLOAD_MAX_BYTES INTEGRATION_PROFILE SUPABASE_ENABLED MONGODB_ENABLED ALPACA_ENABLED IBKR_ENABLED WEBULL_ENABLED SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY MONGODB_URI MONGODB_DATABASE SUPABASE_DB_URL SUPABASE_DB_POOL_MAX DB_CONNECT_TIMEOUT_MS DB_TRANSACTION_MAX_RETRIES AUTH_SESSION_TTL_SECONDS AUTH_COOKIE_ORIGIN AUTH_TRUST_PROXY_LOOPBACK ALPACA_ENVIRONMENT IBKR_ENVIRONMENT WEBULL_ENVIRONMENT ALPACA_CONTRACTS_ENVIRONMENT ALPACA_API_KEY_ID ALPACA_API_SECRET_KEY FINNHUB_API_KEY TRADIER_API_TOKEN GEMINI_API_KEY GEMINI_MODEL ALPACA_STOCK_FEED ALPACA_OPTIONS_FEED ALPACA_HTTP_TIMEOUT_MS ALPACA_HTTP_MAX_RESPONSE_BYTES WEBULL_APP_KEY WEBULL_APP_SECRET WEBULL_TRADING_ACCOUNT_ID WEBULL_MARKET_DATA_ENVIRONMENT WEBULL_HTTP_TIMEOUT_MS WEBULL_HTTP_MAX_RESPONSE_BYTES ALPACA_DATA_URL IBKR_GATEWAY_URL IBKR_SANDBOX_MODE IBKR_API_KEY IBKR_SECRET_KEY IBKR_TWS_HOST IBKR_TWS_PORT IBKR_CLIENT_ID IBKR_PAPER_ACCOUNT_ID CREDENTIAL_ENCRYPTION_KEY SESSION_SIGNING_KEY`.split(' ').sort();
  const example=parse(fs.readFileSync('projects/rest-api/options_api/.env.example'));
  expect([...ENVIRONMENT_KEYS].sort()).toEqual(expected);expect(Object.keys(example).sort()).toEqual(expected);
  for(const key of ['SUPABASE_DB_URL','ALPACA_API_KEY_ID','ALPACA_API_SECRET_KEY','WEBULL_APP_KEY','WEBULL_APP_SECRET','IBKR_API_KEY','IBKR_SECRET_KEY'])expect(example[key]).toBe('');
  expect(parseConfiguration(example).integrationProfile).toBe('CONTRACT_ONLY');
 });
});
