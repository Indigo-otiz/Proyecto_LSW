import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApp} from './app.js';
import {loadEnvironment,isOrderTransmissionEnabled,type EnvironmentInput} from './config/envLoader.js';
import {parseConfiguration,ENVIRONMENT_KEYS,type AppConfig} from './config/configuration.js';
import {ConfigurationError} from './config/appConfig.js';
import {createSafeLogger,type SafeLogger} from './config/logger.js';
import {shutdown,type LifecycleResource} from './config/lifecycle.js';
import {createHealthService} from './services/healthService.js';
import {createDefaultV2Router} from './bootstrapV2.js';
export interface ServerHandle {
 close(callback:(error?:Error)=>void):void;closeAllConnections?():void;
 once(event:'listening',listener:()=>void):unknown;
 on(event:'error',listener:()=>void):unknown;
}
export type StartupResult={status:'LISTENING'}|{status:'FAILED';code:'INTERNAL_ERROR'};
export interface BootstrapOptions {
 environment?:()=>EnvironmentInput;logger?:SafeLogger;clock?:()=>string;
 listen?:(app:ReturnType<typeof createApp>,config:AppConfig)=>ServerHandle;
 resources?:readonly LifecycleResource[];
 v2Router?:import('express').Router;
}
export function bootstrap(options:BootstrapOptions={}){
 const envInput=(options.environment??loadEnvironment)();
 const config=parseConfiguration(envInput);
 const logger=options.logger??createSafeLogger();
 const ownedResources:LifecycleResource[]=[];
 const gateOpen=envInput['ENABLE_ORDER_TRANSMISSION']==='true'||envInput['TRANSMISSION_GATE_OPEN']==='true'||isOrderTransmissionEnabled();
 const v2Router=options.v2Router??createDefaultV2Router(config,{registerResource:r=>{ownedResources.push(r);},...(gateOpen?{transmissionGate:()=>true}:{})});
 const app=createApp(config,{healthService:createHealthService(),v2Router,logger,...(options.clock?{clock:options.clock}:{})});
 const server=options.listen?options.listen(app,config):app.listen(config.port,config.host);
 let startupSettled=false;
 const started=new Promise<StartupResult>(resolve=>{
  server.on('error',()=>{
   if(startupSettled){logger.log({level:'error',action:'REQUEST_ERROR',code:'INTERNAL_ERROR'});return;}
   startupSettled=true;
   logger.log({level:'error',action:'START_FAILED',code:'INTERNAL_ERROR'});
   resolve({status:'FAILED',code:'INTERNAL_ERROR'});
  });
  server.once('listening',()=>{
   if(startupSettled)return;
   startupSettled=true;logger.log({level:'info',action:'START'});resolve({status:'LISTENING'});
  });
 });
 let pending:ReturnType<typeof shutdown>|undefined;
 const stop=()=>{
  if(!pending)pending=shutdown({stopAccepting:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())),resources:[...(options.resources??[]),...ownedResources],logger}).then(result=>{if(result.status==='TIMED_OUT')server.closeAllConnections?.();return result;});
  return pending;
 };
 return {app,config,server,started,stop};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const logger=createSafeLogger();
 try{
  const runtime=bootstrap({logger});
  void runtime.started.then(result=>{if(result.status==='FAILED')process.exitCode=1;});
  const stop=()=>{void runtime.stop().then(result=>{process.exit(result.status==='CLOSED'?0:1);});};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
 }catch(error){
  const variables=error instanceof ConfigurationError?error.variables.filter(x=>ENVIRONMENT_KEYS.includes(x)):undefined;
  logger.log({level:'error',action:error instanceof ConfigurationError?'CONFIG_INVALID':'START_FAILED',code:error instanceof ConfigurationError?'VALIDATION_FAILED':'INTERNAL_ERROR',...(variables?.length?{variables}:{})});
  process.exitCode=1;
 }
}
