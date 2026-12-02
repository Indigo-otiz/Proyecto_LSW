import {afterEach,beforeAll,describe,it,expect,vi} from 'vitest';
import type {Request,Response,NextFunction} from 'express';
import {BilateralAuthController} from '../../projects/rest-api/options_api/dist/controllers/f2a/bilateralAuthController.js';
import {BilateralAuthService} from '../../projects/rest-api/options_api/dist/services/f2a/bilateralAuthService.js';
import {CspMarketController} from '../../projects/rest-api/options_api/dist/controllers/f2a/cspMarketController.js';
import {CspMarketService} from '../../projects/rest-api/options_api/dist/services/f2a/cspMarketService.js';
import {InMemoryF2ARepository} from '../../projects/rest-api/options_api/dist/repositories/f2a/inMemoryF2aRepository.js';
import {DualDatabaseManager} from '../../projects/rest-api/options_api/dist/persistence/dualDatabaseManager.js';
import {UNCONFIGURED_SHARED_PERSISTENCE,type SharedPersistencePort} from '../../projects/rest-api/options_api/dist/services/f2a/sharedPersistencePort.js';
import {EMPTY_RUNTIME_SETTINGS} from '../../projects/rest-api/options_api/dist/config/runtimeSettings.js';
import {legacyController} from './legacyControllers.js';

type Handler=(req:Request,res:Response,next:NextFunction)=>Promise<void>;
async function invoke(handler:Handler,input:Record<string,unknown>={}){
 let code=0,body:unknown;const next=vi.fn();
 const response={status(n:number){code=n;return this;},json(value:unknown){body=value;return this;}};
 await handler({body:{},params:{},query:{},headers:{},...input} as Request,response as unknown as Response,next);
 return {code,body,next};
}
let LegacyAuth:typeof BilateralAuthController,LegacyMarket:typeof CspMarketController;
beforeAll(async()=>{
 LegacyAuth=(await legacyController('bilateralAuthController')).BilateralAuthController;
 LegacyMarket=(await legacyController('cspMarketController')).CspMarketController;
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

const account={id:'a',broker:'ALPACA_PAPER',accountNumber:'SYNTHETIC_ACCOUNT',alias:'Paper',environment:'PAPER',totalCashUSD:25000};
const user={id:'u',globalUserId:'g',email:'e',displayName:'Trader',role:'trader',accounts:[account]};
const success={success:true,message:'ok'};
const registered={globalUserId:'g',pgSuccess:true,mongoSuccess:false,user};
const authCases=[
 {handler:'register',operation:'registerBilateral',request:{body:{email:'e',password:'p'}},args:['e','p','Trader'],result:registered,code:201,data:registered},
 {handler:'login',operation:'loginUser',request:{body:{email:'e',password:'p'}},args:['e','p','POSTGRES_SUPABASE','ALPACA_PAPER'],result:{...success,user,token:'SYNTHETIC_TOKEN'},code:200,data:{...success,user,token:'SYNTHETIC_TOKEN'}},
 {handler:'getBrokerAccounts',operation:'getUserBrokerAccounts',request:{query:{email:'query'},headers:{'x-user-email':'header','x-datastore-mode':'MONGODB'}},args:['query','MONGODB'],result:[account],code:200,data:[account]},
 {handler:'addBrokerAccount',operation:'addBrokerAccount',request:{body:{email:'e',broker:'ALPACA',accountNumber:'n',datastore:'POSTGRES_SUPABASE',totalCashUSD:0},headers:{'x-datastore-mode':'MONGODB'}},args:[{email:'e',datastore:'MONGODB',broker:'ALPACA',accountNumber:'n',alias:'ALPACA Paper',environment:'PAPER',totalCashUSD:0,apiKey:undefined,secretKey:undefined}],legacyArgs:[{email:'e',datastore:'MONGODB',broker:'ALPACA',accountNumber:'n',alias:'ALPACA Paper',environment:'PAPER',totalCashUSD:25000,apiKey:undefined,secretKey:undefined}],result:{...success,account},code:201,data:account},
 {handler:'deleteBrokerAccount',operation:'deleteBrokerAccount',request:{params:{accountId:'a'},headers:{'x-user-email':'e'}},args:[{email:'e',accountId:'a',datastore:'POSTGRES_SUPABASE'}],result:success,code:200,data:success},
 {handler:'clearDefaultAccounts',operation:'clearDefaultBrokerAccounts',request:{body:{email:'body',datastore:'MONGODB'},headers:{'x-user-email':'header'}},args:[{email:'body',datastore:'MONGODB'}],result:success,code:200,data:success},
 {handler:'seedDemoAccounts',operation:'seedDemoBrokerAccounts',request:{body:{email:'e'}},args:[{email:'e',datastore:'POSTGRES_SUPABASE'}],result:{...success,accounts:[account]},code:200,data:{...success,accounts:[account]}},
] as const;
describe('auth persistence delegation, independently characterized against main',()=>{
 for(const row of authCases){
  it(`${row.handler}: preserves success, arguments and validation`,async()=>{
   for(const Controller of [LegacyAuth,BilateralAuthController]){
    const operation=vi.fn().mockResolvedValue(row.result);
    const port={...UNCONFIGURED_SHARED_PERSISTENCE,[row.operation]:operation};
    vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
    const service=new BilateralAuthService(new InMemoryF2ARepository(),port);
    const controller=new Controller(service);
    const out=await invoke(controller[row.handler],row.request);
    expect(out).toMatchObject({code:row.code,body:{status:'success',data:row.data}});
    expect(operation).toHaveBeenCalledExactlyOnceWith(...(Controller===LegacyAuth&&'legacyArgs' in row?row.legacyArgs:row.args));expect(out.next).not.toHaveBeenCalled();
    operation.mockClear();
    const invalid=await invoke(controller[row.handler]);expect(invalid.code).toBe(400);expect(operation).not.toHaveBeenCalled();
    operation.mockRejectedValue(new Error('synthetic failure'));
    const failure=await invoke(controller[row.handler],row.request);expect(failure).toMatchObject({code:500,body:{status:'error',error:{message:'synthetic failure'}}});
    vi.restoreAllMocks();
   }
  });
 }
 it.each([['login','loginUser',401],['addBrokerAccount','addBrokerAccount',400]] as const)('%s preserves service rejection',async(handler,operation,code)=>{
  for(const Controller of [LegacyAuth,BilateralAuthController]){
   const port={...UNCONFIGURED_SHARED_PERSISTENCE,[operation]:vi.fn().mockResolvedValue({success:false,message:'rejected'})};
   vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
   const out=await invoke(new Controller(new BilateralAuthService(new InMemoryF2ARepository(),port))[handler],{body:{email:'e',password:'p',broker:'ALPACA',accountNumber:'n'}});
   expect(out).toMatchObject({code,body:{status:'error',error:{message:'rejected'}}});vi.restoreAllMocks();
  }
 });
});

describe('market persistence delegation',()=>{
 const provider={id:'p',code:'ALPACA',displayName:'Alpaca',enabled:true,adapterKey:'a',capabilities:['QUOTE']};
 const capability={capability:'QUOTE',categoryName:'Quote',activeProviderCode:'ALPACA',activeProviderName:'Alpaca',supportedProviders:[{code:'ALPACA',name:'Alpaca'}]};
 const rows=[
  {handler:'getMarketDataProviders',operation:'getMarketDataProviders',request:{headers:{'x-datastore-mode':'MONGODB'}},args:['MONGODB'],result:[provider]},
  {handler:'getMarketCapabilities',operation:'getMarketCapabilities',request:{},args:['POSTGRES_SUPABASE'],result:[capability]},
  {handler:'setActiveCapabilityProvider',operation:'setActiveMarketProvider',request:{body:{capability:'QUOTE',providerCode:'ALPACA'}},args:['QUOTE','ALPACA','POSTGRES_SUPABASE'],result:success},
  {handler:'getCatalogs',operation:'getCatalogByKey',request:{params:{key:'k'}},args:['k','POSTGRES_SUPABASE'],result:{key:'k',value:'v'}},
  {handler:'getCatalogs',operation:'getAllCatalogs',request:{headers:{'x-datastore-mode':'MONGODB'}},args:['MONGODB'],result:[{key:'k'}]},
 ] as const;
 for(const row of rows)it(`${row.operation}: preserves response, parameters and failure`,async()=>{
  for(const Controller of [LegacyMarket,CspMarketController]){
   const operation=vi.fn().mockResolvedValue(row.result),port={...UNCONFIGURED_SHARED_PERSISTENCE,[row.operation]:operation};
   vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
   const controller=new Controller(new CspMarketService(new InMemoryF2ARepository(),EMPTY_RUNTIME_SETTINGS,port),'test');
   const out=await invoke(controller[row.handler],row.request);
   expect(out).toMatchObject({code:200,body:{status:'success',data:row.result}});expect(operation).toHaveBeenCalledExactlyOnceWith(...row.args);
   operation.mockRejectedValue(new Error('synthetic failure'));
   expect(await invoke(controller[row.handler],row.request)).toMatchObject({code:500,body:{status:'error',error:{message:'synthetic failure'}}});vi.restoreAllMocks();
  }
 });
 it('preserves missing catalog and invalid/rejected provider responses',async()=>{
  for(const Controller of [LegacyMarket,CspMarketController]){
   const port={...UNCONFIGURED_SHARED_PERSISTENCE,getCatalogByKey:vi.fn().mockResolvedValue(null),setActiveMarketProvider:vi.fn().mockResolvedValue({success:false,message:'rejected'})};
   vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
   const controller=new Controller(new CspMarketService(new InMemoryF2ARepository(),EMPTY_RUNTIME_SETTINGS,port),'test');
   expect(await invoke(controller.getCatalogs,{params:{key:'k'}})).toMatchObject({code:404,body:{status:'error',error:{message:"Catálogo 'k' no encontrado"}}});
   expect((await invoke(controller.setActiveCapabilityProvider)).code).toBe(400);expect(port.setActiveMarketProvider).not.toHaveBeenCalled();
   expect(await invoke(controller.setActiveCapabilityProvider,{body:{capability:'QUOTE',providerCode:'x'}})).toMatchObject({code:400,body:{status:'error',error:{message:'rejected'}}});vi.restoreAllMocks();
  }
 });
 it.each(['getQuote','getOptionChain'] as const)('%s preserves provider/header precedence and live option',async handler=>{
  vi.stubEnv('NODE_ENV','test');
  for(const Controller of [LegacyMarket,CspMarketController]){
   const port={...UNCONFIGURED_SHARED_PERSISTENCE,getMarketCapabilities:vi.fn().mockResolvedValue([capability,{...capability,capability:'OPTION_CHAIN'}])};
   vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
   const service=new CspMarketService(new InMemoryF2ARepository(),EMPTY_RUNTIME_SETTINGS,port);
   const chain=vi.spyOn(service,'getOptionChain').mockResolvedValue({strikes:[],source:'DOUBLE'});
   const quote=vi.spyOn(service,'getSpotQuote').mockResolvedValue({spotPriceCents:100,bidCents:99,askCents:101,timestamp:'2026-11-08T00:00:00Z',source:'DOUBLE'});
   const controller=new Controller(service,'test');
   expect((await invoke(controller[handler],{params:{symbol:'aapl',underlying:'aapl'},query:{provider:'WEBULL',live:'true'},headers:{'x-market-provider':'ALPACA','apca-api-key-id':'SYNTHETIC_KEY','apca-api-secret-key':'SYNTHETIC_SECRET'}})).code).toBe(200);
   const args=handler==='getQuote'?['AAPL',true,'ALPACA','POSTGRES_SUPABASE',{apiKey:'SYNTHETIC_KEY',secretKey:'SYNTHETIC_SECRET'}]:['AAPL',undefined,true,'ALPACA','POSTGRES_SUPABASE',{apiKey:'SYNTHETIC_KEY',secretKey:'SYNTHETIC_SECRET'}];
   const isNew=Controller!==LegacyMarket;
   // El controlador nuevo (#65) no reenvía credenciales de usuario a datos generales (#68 añade el vencimiento solicitado) y valida el proveedor LIVE contra la BD activa.
   const expected=!isNew?args:handler==='getQuote'?['AAPL',true,'ALPACA','POSTGRES_SUPABASE']:['AAPL',undefined,true,'ALPACA','POSTGRES_SUPABASE',{},undefined];
   expect(handler==='getQuote'?quote:chain).toHaveBeenCalledExactlyOnceWith(...expected);
   if(isNew)expect(port.getMarketCapabilities).toHaveBeenCalledWith('POSTGRES_SUPABASE');else expect(port.getMarketCapabilities).not.toHaveBeenCalled();
   await invoke(controller[handler],{params:{symbol:'aapl',underlying:'aapl'}});expect(port.getMarketCapabilities).toHaveBeenCalledWith('POSTGRES_SUPABASE');vi.restoreAllMocks();
  }
 });
});
