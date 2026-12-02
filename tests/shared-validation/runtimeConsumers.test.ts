import {it,expect,vi,afterEach} from 'vitest';
import type {Request,Response} from 'express';
import {parseConfiguration,getRuntimeSettings} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {AlpacaOHLCVAdapter} from '../../projects/rest-api/options_api/dist/adapters/market/alpaca/ohlcvAdapter.js';
import {WebullSandboxService} from '../../projects/rest-api/options_api/dist/adapters/brokers/webull/webullSandboxService.js';
import {WebullPaperBrokerAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/webull/webullPaperAdapter.js';
import {IbkrGatewayBrokerAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/ibkr/ibkrGatewayAdapter.js';
import {IbkrTwsBrokerAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js';
import {DualDatabaseManager} from '../../projects/rest-api/options_api/dist/persistence/dualDatabaseManager.js';
import {createDefaultV2Router} from '../../projects/rest-api/options_api/dist/bootstrapV2.js';
import {OrderIntentController} from '../../projects/rest-api/options_api/dist/controllers/f2a/orderIntentController.js';
import {OrderIntentService} from '../../projects/rest-api/options_api/dist/services/f2a/orderIntentService.js';
import {OrderExecutionService} from '../../projects/rest-api/options_api/dist/services/f2a/orderExecutionService.js';
import {InMemoryF2ARepository} from '../../projects/rest-api/options_api/dist/repositories/f2a/inMemoryF2aRepository.js';

const worker=vi.hoisted(()=>({connections:vi.fn(),read:vi.fn().mockResolvedValue({TotalCashValue:'100',BuyingPower:'200'})}));
vi.mock('../../projects/rest-api/options_api/dist/adapters/brokers/ibkr/trading/pythonWorkerTransport.js',()=>({PythonIbkrReadTransport:class{
 constructor(connection:unknown){worker.connections(connection);}
 read=worker.read;
}}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();worker.connections.mockClear();worker.read.mockClear();});
it('constructs the composition with private settings without network or process mutation',()=>{
 const transport=vi.fn();vi.stubGlobal('fetch',transport);
 const before={...process.env};
 const config=parseConfiguration({SUPABASE_URL:'https://synthetic.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_SERVICE_KEY',ALPACA_API_KEY_ID:'SYNTHETIC_KEY',ALPACA_API_SECRET_KEY:'SYNTHETIC_SECRET'});
 expect(createDefaultV2Router(config)).toBeDefined();expect(transport).not.toHaveBeenCalled();expect(process.env).toEqual(before);expect(worker.connections).not.toHaveBeenCalled();
});
it('injects persistence settings without secondary dotenv search or ambient lookup',async()=>{
 vi.stubEnv('SUPABASE_URL','https://ambient.invalid');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','AMBIENT_KEY');
 const transport=vi.fn().mockResolvedValue(new Response(JSON.stringify([]),{status:200}));vi.stubGlobal('fetch',transport);
 DualDatabaseManager.configure(getRuntimeSettings(parseConfiguration({SUPABASE_URL:'https://synthetic.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_KEY'})));
 expect(transport).not.toHaveBeenCalled();await DualDatabaseManager.getInstance().getMarketDataProviders('POSTGRES_SUPABASE');
 expect(transport).toHaveBeenCalledExactlyOnceWith('https://synthetic.supabase.co/rest/v1/f2a_market_data_providers?select=id,code,display_name,enabled,adapter_key,capabilities&order=code.asc',{headers:{apikey:'SYNTHETIC_KEY',Authorization:'Bearer SYNTHETIC_KEY'}});
});
it('OHLCV preserves explicit options over injected keys and feed',async()=>{
 const settings=getRuntimeSettings(parseConfiguration({ALPACA_API_KEY_ID:'INJECTED_KEY',ALPACA_API_SECRET_KEY:'INJECTED_SECRET',ALPACA_STOCK_FEED:'sip'}));
 for(const override of [false,true]){
  const transport=vi.fn().mockResolvedValue(new Response(JSON.stringify({bars:[]}),{status:200}));
  const adapter=new AlpacaOHLCVAdapter({runtimeSettings:settings,fetcher:transport,...(override?{apiKey:'EXPLICIT_KEY',apiSecret:'EXPLICIT_SECRET',stockFeed:'iex' as const}:{})});
  await adapter.getCandles({symbol:'AAPL',timeframe:'1Day',limit:5});
  expect(transport).toHaveBeenCalledTimes(1);const [url,request]=transport.mock.calls[0]!;
  expect(new URL(url).searchParams.get('feed')).toBe(override?'iex':'sip');
  expect(request.headers['APCA-API-KEY-ID']).toBe(override?'EXPLICIT_KEY':'INJECTED_KEY');expect(request.headers['APCA-API-SECRET-KEY']).toBe(override?'EXPLICIT_SECRET':'INJECTED_SECRET');
 }
});
it('Webull sandbox service preserves explicit credentials over injected defaults',async()=>{
 const settings=getRuntimeSettings(parseConfiguration({WEBULL_APP_KEY:'INJECTED_KEY',WEBULL_APP_SECRET:'INJECTED_SECRET'}));WebullSandboxService.configure(settings);
 const transport=vi.fn().mockImplementation(()=>Promise.resolve(new Response(JSON.stringify({price:'100'}),{status:200})));vi.stubGlobal('fetch',transport);
 await WebullSandboxService.getInstance().getSpotQuote('AAPL');await WebullSandboxService.getInstance().getSpotQuote('AAPL','EXPLICIT_KEY','EXPLICIT_SECRET');
 expect(transport).toHaveBeenCalledTimes(2);
 const requests=transport.mock.calls.map(([,options])=>options.headers);
 expect(JSON.stringify(requests[0])).toContain('INJECTED_KEY');expect(JSON.stringify(requests[1])).toContain('EXPLICIT_KEY');
 expect(JSON.stringify(requests)).not.toContain('INJECTED_SECRET');expect(JSON.stringify(requests)).not.toContain('EXPLICIT_SECRET');
});
it('Webull/Gateway never fabricate an account: 403, sandbox flags and missing URL fail',async()=>{
 const settings=getRuntimeSettings(parseConfiguration({WEBULL_APP_KEY:'INJECTED_KEY',IBKR_SANDBOX_MODE:'true'}));const transport=vi.fn().mockResolvedValue(new Response('',{status:403}));
 const webull=new WebullPaperBrokerAdapter({runtimeSettings:settings,fetchFn:transport});
 await expect(webull.getAccount({apiKey:'INJECTED_KEY',secretKey:'synthetic',paper:true})).rejects.toThrow('403');
 const unconfigured=new IbkrGatewayBrokerAdapter({runtimeSettings:settings,fetchFn:transport});
 await expect(unconfigured.getAccount({apiKey:'other',secretKey:'synthetic',paper:true})).rejects.toThrow('no configurada');
 const gateway=new IbkrGatewayBrokerAdapter({runtimeSettings:settings,fetchFn:transport,defaultBaseUrl:'https://localhost:5000'});
 await expect(gateway.getAccount({apiKey:'other',secretKey:'synthetic',paper:true})).rejects.toThrow('403');expect(transport).toHaveBeenCalledTimes(2);
});
it('TWS has no default account, preserves injected settings, option overrides and credential endpoint precedence',async()=>{
 await expect(new IbkrTwsBrokerAdapter().getAccount({apiKey:'',secretKey:'',paper:true})).rejects.toThrow('no configurada');
 expect(worker.connections).not.toHaveBeenCalled();
 const settings=getRuntimeSettings(parseConfiguration({IBKR_TWS_HOST:'127.0.0.2',IBKR_TWS_PORT:'4002',IBKR_CLIENT_ID:'7',IBKR_PAPER_ACCOUNT_ID:'DU_SYNTHETIC'}));
 await new IbkrTwsBrokerAdapter({runtimeSettings:settings}).getAccount({apiKey:'',secretKey:'',paper:true});
 expect(worker.connections).toHaveBeenLastCalledWith({host:'127.0.0.2',port:4002,clientId:7,accountId:'DU_SYNTHETIC'});
 await new IbkrTwsBrokerAdapter({runtimeSettings:settings,defaultHost:'127.0.0.3',defaultPort:7498,defaultClientId:8}).getAccount({apiKey:'DU_EXPLICIT',secretKey:'',paper:true});
 expect(worker.connections).toHaveBeenLastCalledWith({host:'127.0.0.3',port:7498,clientId:8,accountId:'DU_EXPLICIT'});
 await new IbkrTwsBrokerAdapter({runtimeSettings:settings}).getAccount({apiKey:'DU_EXPLICIT',secretKey:'',paper:true,baseUrl:'127.0.0.4:7499'});
 expect(worker.connections).toHaveBeenLastCalledWith({host:'127.0.0.4',port:7499,clientId:7,accountId:'DU_EXPLICIT'});
});
const intentBody={clientOrderId:'synthetic-order',accountId:'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',broker:'ALPACA',strategyType:'CASH_SECURED_PUT',symbol:'AAPL',optionSymbol:'AAPL261120P00100000',orderAction:'SELL_TO_OPEN',contractsCount:1,strikeCents:10000,limitPriceCents:125,orderType:'LIMIT'};
const makeController=()=>{
 const repo=new InMemoryF2ARepository(),service=new OrderIntentService(repo,repo,repo);
 vi.spyOn(service,'createIntent').mockResolvedValue({intent:{id:'intent'} as never,isExisting:false});
 const execution=new OrderExecutionService(repo,repo,repo,new Map());
 const submit=vi.spyOn(execution,'submitOrder').mockResolvedValue({intent:{id:'intent'},submission:{},preflight:{}} as never);
 const settings=getRuntimeSettings(parseConfiguration({ALPACA_API_KEY_ID:'SETTINGS_KEY',ALPACA_API_SECRET_KEY:'SETTINGS_SECRET'}));
 return {submit,controller:new OrderIntentController(service,execution,settings)};
};
const fakeResponse=()=>({status:vi.fn().mockReturnThis(),json:vi.fn().mockReturnThis()});
it('creating an intent never transmits, even with autoSubmit, credentials or client intent ids',async()=>{
 const {submit,controller}=makeController();const response=fakeResponse(),next=vi.fn();
 await controller.createIntent({body:{...intentBody,autoSubmit:true,clientIntentId:'x',accountReference:'y',credentials:{apiKey:'K',secretKey:'S'}},headers:{'x-broker-key':'K','x-broker-secret':'S'}} as unknown as Request,response as unknown as Response,next);
 expect(submit).not.toHaveBeenCalled();expect(response.status).toHaveBeenCalledWith(201);expect(next).not.toHaveBeenCalled();
});
it.each(['request','header'] as const)('submit uses explicit credentials from %s only',async source=>{
 const {submit,controller}=makeController();const response=fakeResponse(),next=vi.fn();
 const body=source==='request'?{credentials:{apiKey:'REQUEST_KEY',secretKey:'REQUEST_SECRET'}}:{};
 const headers=source==='header'?{'x-broker-key':'HEADER_KEY','x-broker-secret':'HEADER_SECRET'}:{};
 await controller.submitOrder({params:{intentId:'intent'},body,headers} as unknown as Request,response as unknown as Response,next);
 const prefix=source.toUpperCase();expect(submit).toHaveBeenCalledExactlyOnceWith('intent',{apiKey:prefix+'_KEY',secretKey:prefix+'_SECRET',paper:true});expect(next).not.toHaveBeenCalled();
});
it('submit without explicit credentials answers 503 and never falls back to settings or placeholders',async()=>{
 const {submit,controller}=makeController();const response=fakeResponse(),next=vi.fn();
 await controller.submitOrder({params:{intentId:'intent'},body:{},headers:{}} as unknown as Request,response as unknown as Response,next);
 expect(submit).not.toHaveBeenCalled();expect(response.status).toHaveBeenCalledWith(503);
});
