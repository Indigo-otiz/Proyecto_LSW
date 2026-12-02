import {it,expect} from 'vitest';
import {EventEmitter} from 'node:events';
import net from 'node:net';
import {spawn} from 'node:child_process';

it('V-10.9 logs START only after listening and sanitizes asynchronous startup failure',async()=>{
 const {bootstrap}=await import('../projects/rest-api/options_api/dist/index.js');
 const {createSafeLogger}=await import('../projects/rest-api/options_api/dist/config/logger.js');
 const logs:unknown[]=[];
 const server=Object.assign(new EventEmitter(),{close:(done:()=>void)=>done()});
 const runtime=bootstrap({environment:()=>({}),listen:()=>server,logger:createSafeLogger(event=>logs.push(event))});
 expect(logs).toEqual([]);
 server.emit('listening');
 expect(await runtime.started).toEqual({status:'LISTENING'});
 expect(logs).toEqual([{level:'info',action:'START'}]);
 await runtime.stop();
 logs.length=0;
 const failingServer=Object.assign(new EventEmitter(),{close:(done:()=>void)=>done()});
 const failing=bootstrap({environment:()=>({}),listen:()=>failingServer,logger:createSafeLogger(event=>logs.push(event))});
 failingServer.emit('error',Object.assign(new Error('SYNTHETIC_PRIVATE_STARTUP'),{code:'EADDRINUSE',token:'SYNTHETIC_PRIVATE_STARTUP'}));
 failingServer.emit('listening');
 expect(await failing.started).toEqual({status:'FAILED',code:'INTERNAL_ERROR'});
 expect(logs).toEqual([{level:'error',action:'START_FAILED',code:'INTERNAL_ERROR'}]);
 expect(JSON.stringify(logs)).not.toMatch(/SYNTHETIC|stack|token|EADDRINUSE/);
},10_000);

it('V-10.9 exits with failure and no raw stack when the local port is occupied',async()=>{
 const holder=net.createServer();
 await new Promise<void>(resolve=>holder.listen(0,'127.0.0.1',resolve));
 let child:ReturnType<typeof spawn>|undefined;
 try{
  const address=holder.address();if(!address||typeof address==='string')throw Error('fixture');
  // El cargador combina el .env local con este entorno. El caso de puerto ocupado
  // necesita un perfil CONTRACT_ONLY válido aunque el desarrollador tenga integraciones habilitadas.
  child=spawn(process.execPath,['projects/rest-api/options_api/dist/index.js'],{env:{
   NODE_ENV:'test',HOST:'127.0.0.1',PORT:String(address.port),INTEGRATION_PROFILE:'CONTRACT_ONLY',
   SUPABASE_ENABLED:'false',MONGODB_ENABLED:'false',ALPACA_ENABLED:'false',IBKR_ENABLED:'false',WEBULL_ENABLED:'false',
   ENABLE_ORDER_TRANSMISSION:'false',TRANSMISSION_GATE_OPEN:'false',
  },stdio:['ignore','pipe','pipe'],windowsHide:true});
  let stdout='',stderr='';child.stdout?.on('data',data=>stdout+=data);child.stderr?.on('data',data=>stderr+=data);
  const code=await new Promise<number|null>((resolve,reject)=>{child!.once('error',reject);child!.once('close',resolve);});
  expect(code).toBe(1);expect(stderr).toBe('');
  expect(stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line))).toEqual([{level:'error',action:'START_FAILED',code:'INTERNAL_ERROR'}]);
 }finally{
  if(child&&child.exitCode===null)child.kill();
  await new Promise<void>((resolve,reject)=>holder.close(error=>error?reject(error):resolve()));
 }
},10_000);
