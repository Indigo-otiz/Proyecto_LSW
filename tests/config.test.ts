import {it,expect,vi} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {id} from './fixtures.js';
it('V-9.7 drains first, closes only opened doubles and bounds shutdown to ten seconds',async()=>{
 const {shutdown}=await import('../projects/rest-api/options_api/dist/config/lifecycle.js');
 const calls:string[]=[];const logger={log:()=>{}};
 const out=await shutdown({stopAccepting:async()=>{calls.push('stop');},resources:[{isOpen:false,close:async()=>{calls.push('disabled');}},{isOpen:true,close:async()=>{calls.push('opened');}}],logger});
 expect(calls).toEqual(['stop','opened']);expect(out).toEqual({status:'CLOSED',closedResources:1});
 vi.useFakeTimers();
 try{
 const pending=shutdown({stopAccepting:()=>new Promise(()=>{}),resources:[],logger});
 await vi.advanceTimersByTimeAsync(10_000);
 expect(await pending).toEqual({status:'TIMED_OUT',closedResources:0});
 }finally{vi.useRealTimers();}
});
it('V-9.6 logs only safe structured fields and rejects secret-bearing diagnostics',async()=>{
 const {createSafeLogger}=await import('../projects/rest-api/options_api/dist/config/logger.js');
 const logs:unknown[]=[];const logger=createSafeLogger(x=>logs.push(x));
 logger.log({level:'error',action:'REQUEST_ERROR',requestId:id(1),code:'INTERNAL_ERROR',token:'SYNTHETIC_PRIVATE_VALUE',uri:'mongodb://synthetic:private@host',Authorization:'SYNTHETIC_PRIVATE_VALUE',config:{secret:'SYNTHETIC_PRIVATE_VALUE'}});
 logger.log({level:'error',action:'SYNTHETIC_PRIVATE_VALUE',code:'SYNTHETIC_PRIVATE_VALUE'});
 logger.log({level:'error',action:'CONFIG_INVALID',code:'VALIDATION_FAILED',variables:['PORT']});
 const text=JSON.stringify(logs);expect(text).not.toContain('SYNTHETIC');expect(text).not.toContain('mongodb');expect(text).not.toContain('Authorization');expect(text).toContain('PORT');
});
it('V-9.5 protects secret files while preserving the example without initializing Git',()=>{
 const patterns=fs.readFileSync('.gitignore','utf8').split(/\r?\n/);
 function ignored(name:string){let result=false;for(const rule of patterns){if(!rule)continue;const negate=rule.startsWith('!');const pattern=negate?rule.slice(1):rule;const regex=new RegExp('^'+pattern.replace(/[.+^$\{\}()|[\]\\]/g,'\\$&').replaceAll('*','.*')+'$');if(regex.test(name))result=!negate;}return result;}
 expect(ignored('.env')).toBe(true);expect(ignored('.env.test')).toBe(true);expect(ignored('.env.example')).toBe(false);
 expect(ignored('credentials.json')).toBe(true);expect(ignored('private.key')).toBe(true);
 expect(patterns).toContain('.cache/');
});
it('V-9.4 aligns the environment example to known fields without requiring secrets',async()=>{
 const c=await import('../projects/rest-api/options_api/dist/config/configuration.js');
 const dotenv=await import('dotenv');
 const vars=dotenv.parse(fs.readFileSync('projects/rest-api/options_api/.env.example'));
 expect(Object.keys(vars).sort()).toEqual([...c.ENVIRONMENT_KEYS].sort());
 expect(c.parseConfiguration(vars).jsonPayloadMaxBytes).toBe(1048576);
 for(const key of c.PRIVATE_RESERVED_KEYS)expect(vars[key]).toBe('');
});
it('V-9.3 permits only CONTRACT_ONLY with all integrations inactive',async()=>{
 const c=await import('../projects/rest-api/options_api/dist/config/configuration.js');
 const config=c.parseConfiguration({SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_PRIVATE'});
 expect(config.integrationProfile).toBe('CONTRACT_ONLY');expect(config.dataStores.every(x=>!x.isOpen)).toBe(true);
 expect(JSON.stringify(config)).not.toContain('SYNTHETIC_PRIVATE');
 for(const key of ['SUPABASE_ENABLED','MONGODB_ENABLED','ALPACA_ENABLED','IBKR_ENABLED','WEBULL_ENABLED'])expect(()=>c.parseConfiguration({[key]:'true'})).toThrow(key);
 for(const INTEGRATION_PROFILE of ['LIVE','REAL','PAPER'])expect(()=>c.parseConfiguration({INTEGRATION_PROFILE})).toThrow('INTEGRATION_PROFILE');
 expect(()=>c.parseConfiguration({ALPACA_ENVIRONMENT:'LIVE'})).toThrow('ALPACA_ENVIRONMENT');
 expect(()=>c.parseConfiguration({ALPACA_BASE_URL:'https://unapproved.example'})).toThrow('ALPACA_BASE_URL');
});
it('V-9.2 validates typed frozen configuration before use and enforces safe numeric bounds',async()=>{
 const c=await import('../projects/rest-api/options_api/dist/config/appConfig.js');
 const config=c.parseBaseConfiguration({});
 expect(config.port).toBe(3000);expect(config.host).toBe('0.0.0.0');expect(config.jsonPayloadMaxBytes).toBe(1048576);expect(Object.isFrozen(config)).toBe(true);
 expect(c.parseBaseConfiguration({HOST:'127.0.0.1'}).host).toBe('127.0.0.1');
 for(const PORT of ['0','3000junk','65536','1.5'])expect(()=>c.parseBaseConfiguration({PORT})).toThrow('PORT');
 for(const JSON_PAYLOAD_MAX_BYTES of ['0','1.5','9007199254740992'])expect(()=>c.parseBaseConfiguration({JSON_PAYLOAD_MAX_BYTES})).toThrow('JSON_PAYLOAD_MAX_BYTES');
 expect(c.parseBaseConfiguration({JSON_PAYLOAD_MAX_BYTES:'512'}).jsonPayloadMaxBytes).toBe(512);
});
it('V-9.1 loads once with process precedence and an API anchor independent of cwd/src/dist',async()=>{
 const m=await import('../projects/rest-api/options_api/dist/config/envLoader.js');
 const paths:string[]=[];
 const loader=m.createEnvironmentLoader({processValues:{PORT:'4000'},readFile:(p:string)=>{paths.push(p);return 'PORT=3000\nHOST=127.0.0.1';}});
 const cwd=vi.spyOn(process,'cwd').mockReturnValue(path.resolve('.'));
 expect(loader().PORT).toBe('4000');cwd.mockReturnValue(path.resolve('projects/rest-api/options_api'));
 expect(loader().HOST).toBe('127.0.0.1');expect(paths).toEqual([m.API_ENV_PATH]);cwd.mockRestore();
 const sourcePath=fileURLToPath(new URL('../../.env',pathToFileURL(path.resolve('projects/rest-api/options_api/src/config/envLoader.ts'))));
 expect(sourcePath).toBe(m.API_ENV_PATH);expect(Object.isFrozen(loader())).toBe(true);
});
