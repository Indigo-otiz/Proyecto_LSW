import {describe,it,expect,vi,afterEach} from 'vitest';
import {EventEmitter} from 'node:events';
import request from 'supertest';
import {parseConfiguration} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {deriveLegacySupabaseRestUrl,supabaseUrlKind} from '../../projects/rest-api/options_api/dist/config/persistenceProfile.js';
import {DualDatabaseManager} from '../../projects/rest-api/options_api/dist/persistence/dualDatabaseManager.js';
import {bootstrap} from '../../projects/rest-api/options_api/dist/index.js';

// Todo sintético; ninguna prueba abre red real (fetch siempre sustituido o no alcanzado).
const SECRETS=['SYNTHETIC_PASS','SYNTHETIC_ROLE','SYNTHETIC_MONGO_PASS','SYNTHETIC_DBPASS'];
const BASE={INTEGRATION_PROFILE:'F2A_PERSISTENCE',SUPABASE_ENABLED:'true',MONGODB_ENABLED:'true',SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_ROLE',MONGODB_URI:'mongodb://u:SYNTHETIC_MONGO_PASS@synthetic.invalid/x',MONGODB_DATABASE:'synthetic'};
const REF='abcdefghij';
const UNSAFE:Record<string,string>={
 local:'postgresql://u:SYNTHETIC_PASS@localhost:5432/postgres',
 pooler:`postgresql://postgres.${REF}:SYNTHETIC_PASS@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
 credentialSubstring:'postgresql://u:x.supabase.co@localhost:5432/db',
 incomplete:'postgresql://',
 lookalikeHost:`postgresql://u:SYNTHETIC_PASS@db.${REF}.supabase.co.evil.example/postgres`,
 supabaseCom:`postgresql://u:SYNTHETIC_PASS@db.${REF}.supabase.com/postgres`,
 httpInQuery:`postgresql://u:SYNTHETIC_PASS@db.${REF}.supabase.co/postgres?x=https://other.supabase.co`,
 httpInCredentials:`postgresql://u:https://evil.supabase.co@localhost/db-https://${REF}.supabase.co`,
 refMismatch:`postgresql://u:SYNTHETIC_PASS@db.other.supabase.co/db-https://${REF}.supabase.co`,
 projectHostWithoutDbPrefix:`postgresql://u:SYNTHETIC_PASS@${REF}.supabase.co/postgres`,
 wrongScheme:`postgres://u:SYNTHETIC_PASS@db.${REF}.supabase.co/postgres`,
 whitespace:`postgresql://u:SYNTHETIC_PASS@db.${REF}.supabase.co/post gres`,
};
const LEGIT:Record<string,string>={
 suffix:`postgresql://u:SYNTHETIC_DBPASS@aws.example:5432/postgres-https://${REF}.supabase.co`,
 directHost:`postgresql://postgres:SYNTHETIC_DBPASS@db.${REF}.supabase.co:5432/postgres`,
 directHostWithParams:`postgresql://postgres:p%40ss@db.${REF}.supabase.co/postgres?sslmode=require`,
};
const server=()=>{const s=Object.assign(new EventEmitter(),{close:(done:()=>void)=>done()});queueMicrotask(()=>s.emit('listening'));return s;};
const boot=(env:Record<string,string>,logs:unknown[]=[])=>bootstrap({environment:()=>env,listen:()=>server(),logger:{log:e=>{logs.push(e);}}});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('legacy SUPABASE_URL derivation (C-1)',()=>{
 it.each(Object.entries(UNSAFE))('rejects unsafe form %s without echoing it',(_name,url)=>{
  expect(supabaseUrlKind(url)).toBe('INVALID');expect(deriveLegacySupabaseRestUrl(url)).toBeUndefined();
  const fetchSpy=vi.fn();vi.stubGlobal('fetch',fetchSpy);
  let error:{variables?:string[]}|undefined;
  try{parseConfiguration({...BASE,SUPABASE_URL:url});}catch(e){error=e as {variables?:string[]};}
  expect(error?.variables).toContain('SUPABASE_URL');
  for(const text of [String(error),JSON.stringify(error)])for(const secret of [...SECRETS,url])expect(text).not.toContain(secret);
  expect(fetchSpy).not.toHaveBeenCalled();
 });
 it('rejects before building the app, listening or any network request, with no secrets in logs',()=>{
  const fetchSpy=vi.fn();vi.stubGlobal('fetch',fetchSpy);const listen=vi.fn();const logs:unknown[]=[];
  const out=vi.spyOn(console,'log').mockImplementation(()=>{});const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});const err=vi.spyOn(console,'error').mockImplementation(()=>{});
  expect(()=>bootstrap({environment:()=>({...BASE,SUPABASE_URL:UNSAFE.local!}),listen,logger:{log:e=>{logs.push(e);}}})).toThrow('SUPABASE_URL');
  expect(listen).not.toHaveBeenCalled();expect(fetchSpy).not.toHaveBeenCalled();
  expect(JSON.stringify([logs,out.mock.calls,warn.mock.calls,err.mock.calls])).not.toMatch(/SYNTHETIC_/);
 });
 it.each(Object.entries(LEGIT))('accepts legitimate legacy form %s and derives exactly the project URL',(_name,url)=>{
  expect(supabaseUrlKind(url)).toBe('LEGACY');expect(deriveLegacySupabaseRestUrl(url)).toBe(`https://${REF}.supabase.co`);
  expect(parseConfiguration({...BASE,SUPABASE_URL:url}).integrationProfile).toBe('F2A_PERSISTENCE');
 });
 it('accepts canonical HTTPS together with a valid SUPABASE_DB_URL and rejects it without one',()=>{
  const canonical={...BASE,SUPABASE_URL:`https://${REF}.supabase.co`};
  expect(()=>parseConfiguration(canonical)).toThrow('SUPABASE_DB_URL');
  expect(parseConfiguration({...canonical,SUPABASE_DB_URL:'postgresql://u:SYNTHETIC_DBPASS@db.example/postgres'}).integrationProfile).toBe('F2A_PERSISTENCE');
 });
});

describe('F2A auth endpoint through the real consumer (HTTP, synthetic only)',()=>{
 it.each([...Object.entries(LEGIT).map(([n,u])=>[n,u,`https://${REF}.supabase.co`]),['canonical',`https://${REF}.supabase.co`,`https://${REF}.supabase.co`]])('POST /auth/login with %s sends the request only to the derived host',async(_n,url,expectedOrigin)=>{
  const fetchSpy=vi.fn().mockImplementation(async()=>new Response('[]',{status:200}));vi.stubGlobal('fetch',fetchSpy);
  const env:Record<string,string>={...BASE,SUPABASE_URL:url!,...(url!.startsWith('https')?{SUPABASE_DB_URL:'postgresql://u:SYNTHETIC_DBPASS@db.example/postgres'}:{})};
  const logs:unknown[]=[];const rt=boot(env,logs);await rt.started;
  const res=await request(rt.app).post('/api/v2/auth/login').send({email:'someone@example.com',password:'pw'});
  expect(res.status).toBe(401);expect(res.body.error.message).toContain('no registrado');
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(new URL(String(fetchSpy.mock.calls[0]![0])).origin).toBe(expectedOrigin);
  for(const secret of SECRETS)expect(JSON.stringify([res.body,logs])).not.toContain(secret);
 });
 it('preserves a legitimate login (user found, hash matches) on the derived Supabase host',async()=>{
  const hash=DualDatabaseManager.getInstance().hashPassword('pw');
  const fetchSpy=vi.fn().mockImplementation(async()=>new Response(JSON.stringify([{id:'u1',global_user_id:'g1',email:'someone@example.com',display_name:'Someone',role:'USER',password_hash:hash,f2a_broker_accounts:[]}]),{status:200}));
  vi.stubGlobal('fetch',fetchSpy);
  const rt=boot({...BASE,SUPABASE_URL:LEGIT.directHost!});await rt.started;
  const res=await request(rt.app).post('/api/v2/auth/login').send({email:'someone@example.com',password:'pw'});
  expect(res.status).toBe(200);expect(res.body.status).toBe('success');
  expect(new URL(String(fetchSpy.mock.calls[0]![0])).origin).toBe(`https://${REF}.supabase.co`);
  expect(JSON.stringify(res.body)).not.toMatch(/SYNTHETIC_/);
 });
 it('reproduces the critical scenario safely: unsafe URL never reaches the consumer in F2A_PERSISTENCE',async()=>{
  const fetchSpy=vi.fn();vi.stubGlobal('fetch',fetchSpy);
  for(const url of [UNSAFE.local!,UNSAFE.pooler!,UNSAFE.credentialSubstring!])expect(()=>boot({...BASE,SUPABASE_URL:url})).toThrow('SUPABASE_URL');
  expect(fetchSpy).not.toHaveBeenCalled();
 });
});
