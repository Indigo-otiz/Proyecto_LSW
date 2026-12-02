import {describe,it,expect,vi,afterEach} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import request from 'supertest';
import {parseConfiguration,getRuntimeSettings} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {ConfigurationError} from '../../projects/rest-api/options_api/dist/config/appConfig.js';
import * as persistenceProfile from '../../projects/rest-api/options_api/dist/config/persistenceProfile.js';
import {DualDatabaseManager} from '../../projects/rest-api/options_api/dist/persistence/dualDatabaseManager.js';
import {RuntimeSettings} from '../../projects/rest-api/options_api/dist/config/runtimeSettings.js';
import {bootstrap} from '../../projects/rest-api/options_api/dist/index.js';
// @ts-expect-error módulo .mjs sin tipos
import {checkRenderContract,parseRenderServices} from '../../scripts/check-render-contract.mjs';

const PRIVATE={SUPABASE_URL:'https://synthetic-project.supabase.co',SUPABASE_DB_URL:'postgresql://synthetic-user:SYNTHETIC_PASSWORD@synthetic.invalid:5432/postgres',SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_SERVICE_ROLE',MONGODB_URI:'mongodb+srv://synthetic-user:SYNTHETIC_MONGO_PASSWORD@synthetic.invalid/synthetic',MONGODB_DATABASE:'synthetic'};
const F2A={INTEGRATION_PROFILE:'F2A_PERSISTENCE',SUPABASE_ENABLED:'true',MONGODB_ENABLED:'true',...PRIVATE};
const READ_ONLY={INTEGRATION_PROFILE:'MARKET_DATA_READ_ONLY',ALPACA_ENABLED:'true',ALPACA_API_KEY_ID:'SYNTHETIC_KEY_ID',ALPACA_API_SECRET_KEY:'SYNTHETIC_SECRET',ALPACA_STOCK_FEED:'iex',ALPACA_OPTIONS_FEED:'indicative'};
const FLAGS=persistenceProfile.FLAG_NAMES;
const thrown=(input:Record<string,string>):ConfigurationError=>{try{parseConfiguration(input);}catch(e){return e as ConfigurationError;}throw new Error('expected rejection');};
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('profile × flag matrix (CFG-02/CFG-11)',()=>{
 const base:Record<string,Record<string,string>>={CONTRACT_ONLY:{},MARKET_DATA_READ_ONLY:READ_ONLY,F2A_PERSISTENCE:F2A};
 for(const profile of Object.keys(base)){
  it.each(FLAGS)(`${profile}: rejects %s when it differs from the profile row`,flag=>{
   const expected=persistenceProfile.PROFILE_FLAGS[profile as 'CONTRACT_ONLY'][flag];
   const flipped=expected==='true'?'false':'true';
   expect(thrown({...base[profile],[flag]:flipped}).variables).toContain(flag);
  });
  it(`${profile}: accepts exactly its own row and reports it as profile`,()=>{
   expect(parseConfiguration(base[profile]!).integrationProfile).toBe(profile);
  });
 }
 it('keeps CONTRACT_ONLY and MARKET_DATA_READ_ONLY guarantees from PR #55 unchanged',()=>{
  expect(parseConfiguration({}).integrationProfile).toBe('CONTRACT_ONLY');
  expect(parseConfiguration(READ_ONLY).alpacaMarketData.enabled).toBe(true);
  expect(parseConfiguration(F2A).alpacaMarketData.enabled).toBe(false);
 });
 it.each(['PERSISTENCE','LIVE','REAL','PAPER','f2a_persistence',''])('rejects undefined profile %j without echoing it',value=>{
  const error=thrown({INTEGRATION_PROFILE:value});
  expect(error.variables).toEqual(['INTEGRATION_PROFILE']);
  if(value)expect(String(error)).not.toContain(value);
 });
});

describe('F2A_PERSISTENCE private contracts (CFG-12/CFG-14)',()=>{
 it('accepts canonical HTTPS + SUPABASE_DB_URL and the deprecated legacy SUPABASE_URL',()=>{
  expect(parseConfiguration(F2A).integrationProfile).toBe('F2A_PERSISTENCE');
  const {SUPABASE_DB_URL:_db,...withoutDb}=F2A;void _db;
  expect(parseConfiguration({...withoutDb,SUPABASE_URL:'postgresql://synthetic.invalid:5432/postgres-https://synthetic-project.supabase.co'}).integrationProfile).toBe('F2A_PERSISTENCE');
 });
 it.each(Object.keys(PRIVATE))('rejects %s when absent, empty or malformed, naming only the variable',key=>{
  const {[key]:_removed,...absent}=F2A as Record<string,string>;void _removed;
  const malformed:Record<string,string>={SUPABASE_URL:'not-a-url',SUPABASE_DB_URL:'not-a-url',SUPABASE_SERVICE_ROLE_KEY:'has space',MONGODB_URI:'not-a-url',MONGODB_DATABASE:'   '};
  // SUPABASE_DB_URL es opcional solo con SUPABASE_URL legada; con la canónica es requerida.
  for(const input of [absent,{...F2A,[key]:''},{...F2A,[key]:malformed[key]!}]){
   const error=thrown(input);
   expect(error.variables).toContain(key);
   for(const secret of ['SYNTHETIC_PASSWORD','SYNTHETIC_MONGO_PASSWORD','SYNTHETIC_SERVICE_ROLE','not-a-url','has space'])expect(String(error)).not.toContain(secret);
  }
 });
 it('rejects SUPABASE_URL that is neither canonical HTTPS nor the legacy form',()=>{
  for(const url of ['http://synthetic.supabase.co','https://example.com','ftp://x','synthetic.supabase.co'])expect(thrown({...F2A,SUPABASE_URL:url}).variables).toContain('SUPABASE_URL');
 });
 it('classifies SUPABASE_URL forms',()=>{
  const {supabaseUrlKind:kind}=persistenceProfile;
  expect([kind(undefined),kind(''),kind('https://a-b.supabase.co'),kind('postgresql://u@db.abc.supabase.co/db'),kind('postgresql://u@h/db'),kind('x')]).toEqual(['ABSENT','ABSENT','CANONICAL','LEGACY','INVALID','INVALID']);
 });
 it('does not require private variables in the other profiles (no behaviour change)',()=>{
  expect(parseConfiguration({SUPABASE_URL:'anything',MONGODB_URI:'anything'}).integrationProfile).toBe('CONTRACT_ONLY');
 });
});

describe('credential isolation and unavailable dependencies (CFG-15)',()=>{
 it('keeps profile, flags and public config unchanged when broker credentials are present',()=>{
  const brokers={ALPACA_API_KEY_ID:'SYNTHETIC_ALPACA_ID',ALPACA_API_SECRET_KEY:'SYNTHETIC_ALPACA_SECRET',WEBULL_APP_KEY:'SYNTHETIC_WEBULL',WEBULL_APP_SECRET:'SYNTHETIC_WEBULL_SECRET',IBKR_API_KEY:'SYNTHETIC_IBKR',IBKR_GATEWAY_URL:'https://synthetic.invalid/v1/api'};
  const config=parseConfiguration({...F2A,...brokers});
  expect(config.integrationProfile).toBe('F2A_PERSISTENCE');
  expect(config.alpacaMarketData.enabled).toBe(false);
  const output=JSON.stringify(config);
  for(const secret of [...Object.values(brokers),...Object.values(PRIVATE)])expect(output).not.toContain(secret);
  expect(getRuntimeSettings(config).get('ALPACA_API_KEY_ID')).toBe('SYNTHETIC_ALPACA_ID');
 });
 it('starts without opening connections and serves process health with databases unreachable',async()=>{
  const connect=vi.fn();vi.stubGlobal('fetch',connect);
  const server=Object.assign(new EventEmitter(),{close:(done:()=>void)=>done()});queueMicrotask(()=>server.emit('listening'));
  const runtime=bootstrap({environment:()=>F2A,listen:()=>server,logger:{log:()=>{}}});
  expect(await runtime.started).toEqual({status:'LISTENING'});
  expect(connect).not.toHaveBeenCalled();
  const health=await request(runtime.app).get('/api/v1/health');
  expect(health.status).toBe(200);expect(health.body.data?.status??health.body.status).toBeDefined();
  const v2=await request(runtime.app).get('/api/v2/health');
  expect(v2.status).toBe(200);
 });
 it('degrades persistence operations without secrets when nothing is configured',async()=>{
  DualDatabaseManager.configure(new RuntimeSettings({}));
  const manager=DualDatabaseManager.getInstance();
  const registered=await manager.registerBilateral('someone@example.com','SYNTHETIC_LOGIN_PASSWORD','Someone');
  expect([registered.pgSuccess,registered.mongoSuccess]).toEqual([false,false]);
  const login=await manager.loginUser('someone@example.com','SYNTHETIC_LOGIN_PASSWORD','POSTGRES_SUPABASE','ALPACA_PAPER');
  expect(login.success).toBe(false);
  expect(JSON.stringify([registered,login])).not.toContain('SYNTHETIC_LOGIN_PASSWORD');
  expect(await manager.getBrokerAccountById('missing')).toBeNull();
 });
 it('F2A catalog routes fail explicitly with 500 (no synthetic fallback, #65) and without secrets when stores are unreachable',async()=>{
  const server=Object.assign(new EventEmitter(),{close:(done:()=>void)=>done()});queueMicrotask(()=>server.emit('listening'));
  // Sin SUPABASE_URL utilizable ni MONGODB_URI alcanzable: se omiten los almacenes y se ejercita la ruta real.
  const runtime=bootstrap({environment:()=>({}),listen:()=>server,logger:{log:()=>{}}});
  await runtime.started;
  const response=await request(runtime.app).get('/api/v2/catalogs/synthetic-key').set('x-datastore-mode','MONGODB');
  expect(response.status).toBe(500);
  expect(JSON.stringify(response.body)).not.toMatch(/mongodb|postgres|password|secret/i);
 });
// Debe ir al final: abre el pool singleton y impide reconfigurar DualDatabaseManager.
 it('degrades without secrets when both stores are configured but unreachable (closed loopback ports)',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const config=parseConfiguration({...F2A,SUPABASE_URL:'https://synthetic-project.supabase.co',SUPABASE_DB_URL:'postgresql://synthetic-user:SYNTHETIC_PASSWORD@127.0.0.1:1/postgres',MONGODB_URI:'mongodb://synthetic-user:SYNTHETIC_MONGO_PASSWORD@127.0.0.1:1/synthetic'});
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('synthetic network down')));
  DualDatabaseManager.configure(getRuntimeSettings(config));
  const registered=await DualDatabaseManager.getInstance().registerBilateral('someone@example.com','SYNTHETIC_LOGIN_PASSWORD','Someone');
  expect([registered.pgSuccess,registered.mongoSuccess]).toEqual([false,false]);
  expect(JSON.stringify([registered,warn.mock.calls])).not.toMatch(/SYNTHETIC_PASSWORD|SYNTHETIC_MONGO_PASSWORD|SYNTHETIC_SERVICE_ROLE|SYNTHETIC_LOGIN_PASSWORD/);
 },30000);
});

describe('check:render-contract (CFG-13/CFG-16)',()=>{
 const real=fs.readFileSync('render.yaml','utf8');
 const configuration={parseConfiguration,ConfigurationError,...persistenceProfile};
 const run=(yaml:string)=>checkRenderContract(yaml,configuration);
 it('accepts the committed render.yaml and reports static limits and legacy warning',()=>{
  const result=run(real);
  expect(result.errors).toEqual([]);
  expect(result.effectiveOnly.join('\n')).toContain('SUPABASE_URL');
  expect(result.static.join('\n')).toContain('F2A_PERSISTENCE');
  expect(result.warnings.join('\n')).toContain('SUPABASE_URL');
 });
 it('detects the PR #55 regression class: a declared profile the schema does not accept',()=>{
  expect(run(real.replace('value: F2A_PERSISTENCE','value: PERSISTENCE')).errors.join()).toContain('INTEGRATION_PROFILE');
 });
 it('detects a profile whose flags contradict it, and an unknown own-prefix key',()=>{
  expect(run(real.replace('- key: IBKR_ENABLED\n        value: "false"','- key: IBKR_ENABLED\n        value: "true"').replace('- key: IBKR_ENABLED\r\n        value: "false"','- key: IBKR_ENABLED\r\n        value: "true"')).errors.join()).toContain('IBKR_ENABLED');
  expect(run(real.replace('- key: SUPABASE_ENABLED','- key: SUPABASE_UNKNOWN_FLAG\n        value: "x"\n      - key: SUPABASE_ENABLED')).errors.join()).toContain('SUPABASE_UNKNOWN_FLAG');
 });
 it('detects a required private variable that render.yaml no longer declares',()=>{
  const lines=real.split(/\r?\n/);const i=lines.findIndex(l=>l.includes('key: SUPABASE_DB_URL'));
  lines.splice(i,2);
  expect(run(lines.join('\n')).errors.join()).toContain('SUPABASE_DB_URL');
 });
 it('fails closed on constructs it cannot parse and never reads process.env',()=>{
  expect(()=>parseRenderServices('services:\n  - type: web\n    envVars:\n      - key: A\n          weird: x\n')).toThrow();
  const before=Object.keys(process.env);
  vi.stubEnv('SUPABASE_URL','https://ambient-must-not-be-used.invalid');
  expect(run(real).errors).toEqual([]);
  expect(Object.keys(process.env)).toEqual(expect.arrayContaining(before));
 });
 it('the real CLI passes on render.yaml and fails naming the variable on the PR #55 regression',()=>{
  const cli=(file?:string)=>spawnSync(process.execPath,['scripts/check-render-contract.mjs',...(file?[file]:[])],{encoding:'utf8',env:{PATH:process.env.PATH??''}});
  const ok=cli();expect(ok.status).toBe(0);expect(ok.stdout).toContain('check:render-contract OK');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'render-contract-'));const bad=path.join(dir,'render.yaml');
  fs.writeFileSync(bad,real.replace('value: F2A_PERSISTENCE','value: PERSISTENCE'));
  const failed=cli(bad);expect(failed.status).toBe(1);expect(failed.stderr).toContain('INTEGRATION_PROFILE');expect(failed.stderr).not.toContain('TypeError');
 });
 describe('Blueprint hygiene (W-3)',()=>{
  const nl=real.includes('\r\n')?'\r\n':'\n';
  const withEntry=(entry:string)=>real.replace('      - key: SUPABASE_ENABLED',entry.split('\n').join(nl)+nl+'      - key: SUPABASE_ENABLED');
  it('rejects duplicate environment keys in a service, naming only the key',()=>{
   const errors=run(withEntry('      - key: MONGODB_DATABASE\n        value: another-name')).errors.join('\n');
   expect(errors).toContain('duplicada');expect(errors).toContain('MONGODB_DATABASE');expect(errors).not.toContain('another-name');
  });
  it('allows the same key in different services',()=>{
   const two=real+nl+'  - type: web'+nl+'    name: other'+nl+'    envVars:'+nl+'      - key: NODE_ENV'+nl+'        value: production'+nl;
   expect(run(two).errors).toEqual([]);
  });
  it.each(['SUPABASE_SERVICE_ROLE_KEY','SUPABASE_DB_URL','MONGODB_URI','SUPABASE_URL','ALPACA_API_SECRET_KEY','WEBULL_APP_SECRET','IBKR_API_KEY'])('rejects a literal value for private variable %s without printing it',key=>{
   const secret='SYNTHETIC_LITERAL_SECRET_VALUE';
   const lines=real.split(/\r?\n/);const i=lines.findIndex(l=>l.trim()===`- key: ${key}`);
   if(i>=0){expect(lines[i+1]).toContain('sync: false');lines[i+1]=`        value: ${secret}`;}
   const yaml=i>=0?lines.join(nl):withEntry(`      - key: ${key}\n        value: ${secret}`);
   const errors=run(yaml).errors.join('\n');
   expect(errors).toContain(key);expect(errors).toContain('sync: false');expect(errors).not.toContain(secret);
  });
  it('keeps sync:false and public literals valid, and rejects value+sync together',()=>{
   expect(run(real).errors).toEqual([]);
   expect(real).toMatch(/key: SUPABASE_SERVICE_ROLE_KEY\r?\n\s+sync: false/);
   expect(run(withEntry('      - key: HOST\n        value: 0.0.0.0\n        sync: false')).errors.join()).toContain('ambiguos');
  });
  it('fails closed with a clear message (no stack trace) on unsupported YAML via the CLI',()=>{
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'render-contract-'));
   for(const [name,yaml] of [['dupfield',real.replace('        value: F2A_PERSISTENCE','        value: F2A_PERSISTENCE'+nl+'        value: CONTRACT_ONLY')],['weird',real.replace('      - key: SUPABASE_ENABLED','      - key: SUPABASE_ENABLED'+nl+'          weird: x')]] as const){
    const file=path.join(dir,`${name}.yaml`);fs.writeFileSync(file,yaml);
    const out=spawnSync(process.execPath,['scripts/check-render-contract.mjs',file],{encoding:'utf8',env:{PATH:process.env.PATH??''}});
    expect(out.status).toBe(1);expect(out.stderr).toContain('ERROR:');expect(out.stderr).not.toMatch(/\n\s+at /);
   }
  });
 });
 it('wires the verifier into the Render build before start',()=>{
  expect(real).toMatch(/buildCommand: .*build:api && npm run check:render-contract/);
  expect(JSON.parse(fs.readFileSync('package.json','utf8')).scripts['check:render-contract']).toContain('check-render-contract');
 });
});
