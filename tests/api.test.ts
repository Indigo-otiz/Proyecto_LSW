import {it,expect,vi} from 'vitest';
import express from 'express';
import request from 'supertest';
import {EventEmitter} from 'node:events';
import * as c from '@sixseven/contracts';
import {id,instant} from './fixtures.js';
function localServer(close:(done:()=>void)=>void,closeAllConnections?:()=>void){
 const server=Object.assign(new EventEmitter(),{close,...(closeAllConnections?{closeAllConnections}:{})});
 queueMicrotask(()=>server.emit('listening'));return server;
}
it('V-10.11 documents only the actual health route and matches its real response contract',async()=>{
 const {createOpenApi}=await import('../scripts/export-openapi.mjs');
 const doc=createOpenApi();expect(Object.keys(doc.paths)).toEqual(['/api/v1/health']);expect(doc['x-json-payload-max-bytes-default']).toBe(1048576);
 const {createApp}=await import('../projects/rest-api/options_api/dist/app.js');
 const {parseConfiguration}=await import('../projects/rest-api/options_api/dist/config/configuration.js');
 const {createHealthService}=await import('../projects/rest-api/options_api/dist/services/healthService.js');
 const out=await request(createApp(parseConfiguration({}),{healthService:createHealthService(),clock:()=>instant,logger:{log:()=>{}}})).get('/api/v1/health');
 expect(c.apiResponseSchema(c.ProcessHealthSchema).safeParse(out.body).success).toBe(true);
 const fs=await import('node:fs');expect(fs.readFileSync('projects/rest-api/options_api/requests/health.http','utf8')).toContain('/api/v1/health');
});
it('V-10.10 integrates real App with injected listener/lifecycle resources and bounded closing',async()=>{
 const {bootstrap}=await import('../projects/rest-api/options_api/dist/index.js');
 const calls:string[]=[];
 const server=localServer(done=>{calls.push('server-close');done();},()=>{calls.push('force-close');});
 const runtime=bootstrap({environment:()=>({}),listen:()=>server,logger:{log:()=>{}},clock:()=>instant,resources:[{isOpen:false,close:async()=>{calls.push('disabled');}},{isOpen:true,close:async()=>{calls.push('test-double-close');}}]});
 const out=await request(runtime.app).get('/api/v1/health');expect(out.status).toBe(200);
 expect(runtime.config.dataStores.every(x=>x.state==='DISABLED')).toBe(true);
 expect((await runtime.stop()).status).toBe('CLOSED');await runtime.stop();
 expect(calls).toEqual(['server-close','test-double-close']);
 vi.useFakeTimers();
 try{
 const hanging=bootstrap({environment:()=>({}),listen:()=>localServer(()=>{},()=>{calls.push('timeout-force');}),logger:{log:()=>{}}});
 const pending=hanging.stop();await vi.advanceTimersByTimeAsync(10_000);
 expect((await pending).status).toBe('TIMED_OUT');expect(calls).toContain('timeout-force');
 }finally{vi.useRealTimers();}
});
it('V-10.9 bootstraps only after configuration validation and never listens on import',async()=>{
 const {bootstrap}=await import('../projects/rest-api/options_api/dist/index.js');
 const listen=vi.fn(()=>localServer(done=>done()));
 expect(()=>bootstrap({environment:()=>({PORT:'bad'}),listen,logger:{log:()=>{}}})).toThrow('PORT');
 expect(listen).not.toHaveBeenCalled();
 const runtime=bootstrap({environment:()=>({}),listen,logger:{log:()=>{}},clock:()=>instant});
 expect(listen).toHaveBeenCalledOnce();expect(runtime.config.integrationProfile).toBe('CONTRACT_ONLY');
 expect((await runtime.started).status).toBe('LISTENING');
 expect((await runtime.stop()).status).toBe('CLOSED');
});
it('V-10.8 composes the real App with uniform health,404,400,413 and injected configuration',async()=>{
 const {createApp}=await import('../projects/rest-api/options_api/dist/app.js');
 const {parseConfiguration}=await import('../projects/rest-api/options_api/dist/config/configuration.js');
 const {createHealthService}=await import('../projects/rest-api/options_api/dist/services/healthService.js');
 const deps={healthService:createHealthService(),clock:()=>instant,idGenerator:()=>id(1),logger:{log:()=>{}}};
 const app=createApp(parseConfiguration({}),deps);
 const health=await request(app).get('/api/v1/health');
 expect(health.status).toBe(200);expect(health.body.data).toEqual({status:'UP',scope:'PROCESS'});expect(health.body.error).toBe(null);expect(health.headers['x-request-id']).toBe(health.body.metadata.requestId);
 const missing=await request(app).get('/api/v1/options/calculate');expect(missing.status).toBe(404);expect(missing.body.error.code).toBe('NOT_FOUND');
 const malformed=await request(app).post('/api/v1/health').set('Content-Type','application/json').send('{');expect(malformed.status).toBe(400);expect(malformed.body.metadata.requestId).toBe(id(1));
 const tooLarge=await request(app).post('/api/v1/health').send({text:'x'.repeat(1048576)});expect(tooLarge.status).toBe(413);expect(tooLarge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
 const small=createApp(parseConfiguration({JSON_PAYLOAD_MAX_BYTES:'512'}),deps);
 expect((await request(small).post('/api/v1/health').send({text:'x'.repeat(600)})).status).toBe(413);
 expect((await request(app).get('/api/v1/health?extra=value')).status).toBe(422);
 const fs=await import('node:fs');expect(fs.readFileSync('projects/rest-api/options_api/src/app.ts','utf8')).not.toMatch(/process\.env|\.listen\(/);
});
it('V-10.7 translates unexpected and known failures without leaking native details',async()=>{
const {createErrorHandler}=await import('../projects/rest-api/options_api/dist/middleware/errorHandler.js');
const {createRequestContext}=await import('../projects/rest-api/options_api/dist/middleware/requestContext.js');
const {createSafeLogger}=await import('../projects/rest-api/options_api/dist/config/logger.js');
const logs:unknown[]=[];const app=express();app.use(createRequestContext(()=>id(1)));
app.get('/unexpected',()=>{throw new Error('SYNTHETIC_PRIVATE_VALUE');});
app.get('/rate',(_req,_res,next)=>next({category:'EXTERNAL_PROVIDER',reasonCode:'RATE_LIMITED',retryAfterSeconds:7,details:{password:'SYNTHETIC_PRIVATE_VALUE'}}));
app.use(createErrorHandler(()=>instant,createSafeLogger(x=>logs.push(x))));
const unexpected=await request(app).get('/unexpected');expect(unexpected.status).toBe(500);expect(unexpected.body.error.code).toBe('INTERNAL_ERROR');
const rate=await request(app).get('/rate');expect(rate.status).toBe(429);expect(rate.headers['retry-after']).toBe('7');
expect(JSON.stringify({logs,unexpected:unexpected.body,rate:rate.body})).not.toContain('SYNTHETIC_PRIVATE');
});
it('V-10.6 returns a uniform not-found envelope without financial dummy routes',async()=>{
const {createNotFound}=await import('../projects/rest-api/options_api/dist/middleware/notFound.js');
const {createRequestContext}=await import('../projects/rest-api/options_api/dist/middleware/requestContext.js');
const app=express();app.use(createRequestContext(()=>id(1)));app.use(createNotFound(()=>instant));
const out=await request(app).get('/api/v1/pricing');
expect(out.status).toBe(404);expect(out.body).toEqual({data:null,metadata:{requestId:id(1),timestamp:instant,contractVersion:'1.0.0'},error:{code:'NOT_FOUND',message:'Recurso no encontrado.'}});
});
it('V-10.5 validates input before invoking a local service and exposes only safe field details',async()=>{
const {validateRequest}=await import('../projects/rest-api/options_api/dist/middleware/validateRequest.js');
const app=express();const called=vi.fn();app.use(express.json());app.post('/fixture',validateRequest({body:c.MoneySchema}),(_req,res)=>{called();res.json({ok:true});});
app.use((err:any,_req:any,res:any,_next:any)=>{const mapped=c.translateFailure(err);res.status(mapped.httpStatus).json(mapped.error);});
const out=await request(app).post('/fixture').send({amount:1,currency:'EUR',secret:'SYNTHETIC_PRIVATE'});
expect(out.status).toBe(422);expect(called).not.toHaveBeenCalled();expect(out.body.code).toBe('VALIDATION_FAILED');expect(JSON.stringify(out.body)).not.toContain('SYNTHETIC_PRIVATE');
});
it('V-10.4 rejects oversized and malformed JSON before a fixture handler with injected limits',async()=>{
const {createJsonParser}=await import('../projects/rest-api/options_api/dist/middleware/jsonParser.js');
const app=express();const handler=vi.fn((_req,res)=>res.json({ok:true}));
app.use(createJsonParser(512));app.post('/fixture',handler);app.use((err:any,_req:any,res:any,_next:any)=>res.status(c.translateFailure(err).httpStatus).json(c.translateFailure(err).error));
expect((await request(app).post('/fixture').send({text:'x'.repeat(600)})).status).toBe(413);
expect((await request(app).post('/fixture').set('Content-Type','application/json').send('{')).status).toBe(400);
expect(handler).not.toHaveBeenCalled();
});
it('V-10.3 uses server-generated request identity and ignores an untrusted header',async()=>{
 const {createRequestContext}=await import('../projects/rest-api/options_api/dist/middleware/requestContext.js');
 const app=express();app.use(createRequestContext(()=>id(1)));app.get('/fixture',(_req,res)=>res.json({id:res.locals.requestId}));
 const result=await request(app).get('/fixture').set('X-Request-ID','untrusted');
 expect(result.headers['x-request-id']).toBe(id(1));expect(result.body.id).toBe(id(1));
});
it('V-10.2 controller invokes its service and translates data using injected context/time',async()=>{
 const {createHealthController}=await import('../projects/rest-api/options_api/dist/controllers/healthController.js');
 const service={getHealth:vi.fn(()=>({status:'UP' as const,scope:'PROCESS' as const}))};
 const json=vi.fn();const res={locals:{requestId:id(1)},status:vi.fn(()=>res),json};const next=vi.fn();
 await createHealthController(service,()=>instant)({} as never,res as never,next);
 expect(service.getHealth).toHaveBeenCalledOnce();expect(next).not.toHaveBeenCalled();
 expect(json.mock.calls[0]?.[0]).toEqual({data:{status:'UP',scope:'PROCESS'},metadata:{requestId:id(1),timestamp:instant,contractVersion:'1.0.0'},error:null});
});
it('V-10.1 health service reports process availability only',async()=>{
 const {createHealthService}=await import('../projects/rest-api/options_api/dist/services/healthService.js');
 expect(await createHealthService().getHealth()).toEqual({status:'UP',scope:'PROCESS'});
 expect(c.ProcessHealthSchema.safeParse({status:'UP',scope:'DATABASE'}).success).toBe(false);
});
