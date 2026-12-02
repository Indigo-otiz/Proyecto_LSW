import type {SafeLogger} from './logger.js';
export interface LifecycleResource {readonly isOpen:boolean;close():Promise<void>;}
export interface ShutdownOptions {stopAccepting():Promise<void>;resources:readonly LifecycleResource[];logger:SafeLogger;timeoutMs?:number;}
export async function shutdown(options:ShutdownOptions):Promise<{status:'CLOSED'|'TIMED_OUT'|'FAILED';closedResources:number}>{
 let closedResources=0,handle:ReturnType<typeof setTimeout>|undefined;
 const work=(async()=>{await options.stopAccepting();for(const resource of options.resources){if(resource.isOpen){await resource.close();closedResources++;}}return 'CLOSED' as const;})().catch(()=> 'FAILED' as const);
 const timeout=new Promise<'TIMED_OUT'>(resolve=>{handle=setTimeout(()=>resolve('TIMED_OUT'),options.timeoutMs??10_000);});
 const status=await Promise.race([work,timeout]);
 if(handle)clearTimeout(handle);
 options.logger.log({level:status==='CLOSED'?'info':'error',action:status==='TIMED_OUT'?'SHUTDOWN_TIMEOUT':'STOP',...(status==='FAILED'?{code:'INTERNAL_ERROR'}:{})});
 return {status,closedResources};
}
