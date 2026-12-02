import {describe,it,expect,vi,afterEach} from 'vitest';
import {EventEmitter} from 'node:events';
import request from 'supertest';
import {bootstrap} from '../../projects/rest-api/options_api/dist/index.js';
// Driver MongoDB sintético: toda conexión y operación falla con un mensaje que contiene secretos.
vi.mock('mongodb',()=>{
 const leaky='ECONNRESET postgresql://svc-user:SYNTHETIC_PASS@db.internal/postgres Authorization: Bearer SYNTHETIC_TOKEN mongodb://u:SYNTHETIC_MONGO_PASS@h/db';
 class MongoClient{constructor(_uri:string,_o?:unknown){}async connect(){throw new Error(leaky);}db(){throw new Error(leaky);}async close(){}}
 return {MongoClient};
});
import {DualDatabaseManager} from '../../projects/rest-api/options_api/dist/persistence/dualDatabaseManager.js';

// SEC-1. Todo sintético; fetch siempre sustituido: ninguna prueba abre red real.
const REF='abcdefghij';
const SECRETS=['SYNTHETIC_PASS','SYNTHETIC_ROLE','SYNTHETIC_TOKEN','SYNTHETIC_DBPASS','SYNTHETIC_MONGO_PASS','svc-user'];
const LEAKY='ECONNRESET postgresql://svc-user:SYNTHETIC_PASS@db.internal/postgres Authorization: Bearer SYNTHETIC_TOKEN mongodb://u:SYNTHETIC_MONGO_PASS@h/db';
const URLS={
 local:'postgresql://u:SYNTHETIC_PASS@localhost:5432/postgres',
 pooler:`postgresql://postgres.${REF}:SYNTHETIC_PASS@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
 credentialDomain:'postgresql://u:x.supabase.co@localhost:5432/db',
 rawHost:'x.supabase.co',
 httpScheme:`http://${REF}.supabase.co`,
 withPath:`https://${REF}.supabase.co/rest/v1/`,
};
const LEGIT={
 canonical:`https://${REF}.supabase.co`,
 suffix:`postgresql://u:SYNTHETIC_DBPASS@aws.example:5432/postgres-https://${REF}.supabase.co`,
 directHost:`postgresql://postgres:SYNTHETIC_DBPASS@db.${REF}.supabase.co:5432/postgres`,
};
const READ_ONLY={INTEGRATION_PROFILE:'MARKET_DATA_READ_ONLY',ALPACA_ENABLED:'true',ALPACA_API_KEY_ID:'SYNTHETIC_ALPACA_ID',ALPACA_API_SECRET_KEY:'SYNTHETIC_ALPACA_SECRET',ALPACA_STOCK_FEED:'iex',ALPACA_OPTIONS_FEED:'indicative'};
const F2A={INTEGRATION_PROFILE:'F2A_PERSISTENCE',SUPABASE_ENABLED:'true',MONGODB_ENABLED:'true',MONGODB_URI:'mongodb://u:SYNTHETIC_MONGO_PASS@synthetic.invalid/x',MONGODB_DATABASE:'synthetic',SUPABASE_DB_URL:'postgresql://u:SYNTHETIC_DBPASS@db.example/postgres'};
const PROFILES:Record<string,Record<string,string>>={CONTRACT_ONLY:{},MARKET_DATA_READ_ONLY:READ_ONLY,F2A_PERSISTENCE:F2A};
const envFor=(profile:string,url:string)=>({...PROFILES[profile],SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_ROLE'});
const fakeServer=()=>{const s=Object.assign(new EventEmitter(),{close:(done:()=>void)=>done()});queueMicrotask(()=>s.emit('listening'));return s;};
// El singleton conserva el cliente Mongo tras un intento fallido: se reinicia entre casos.
function boot(env:Record<string,string>){(DualDatabaseManager as unknown as {instance?:unknown}).instance=undefined;const logs:unknown[]=[];const rt=bootstrap({environment:()=>env,listen:()=>fakeServer(),logger:{log:e=>{logs.push(e);}}});return {rt,logs};}
function capture(){return {out:vi.spyOn(console,'log').mockImplementation(()=>{}),warn:vi.spyOn(console,'warn').mockImplementation(()=>{}),err:vi.spyOn(console,'error').mockImplementation(()=>{})};}
type Spy=ReturnType<typeof vi.fn>;
// Llamadas que portan la clave de servicio de Supabase: solo pueden ir al origen derivado.
const keyed=(spy:Spy)=>spy.mock.calls.filter(([,init])=>JSON.stringify((init as {headers?:unknown}|undefined)?.headers??{}).includes('SYNTHETIC_ROLE'));
const sinks=(c:ReturnType<typeof capture>)=>[c.out.mock.calls,c.warn.mock.calls,c.err.mock.calls];
function expectClean(...parts:unknown[]){const text=JSON.stringify(parts);for(const secret of SECRETS)expect(text).not.toContain(secret);}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

// Rutas F2A que alcanzan persistencia (modo Supabase por defecto).
const ROUTES:Array<[string,string,object?]>=[
 ['post','/api/v2/auth/login',{email:'a@b.co',password:'pw'}],
 ['post','/api/v2/auth/register',{email:'a@b.co',password:'pw',displayName:'A'}],
 ['get','/api/v2/auth/accounts?email=a@b.co'],
 ['post','/api/v2/auth/accounts',{email:'a@b.co',broker:'ALPACA',accountNumber:'ACC-1',alias:'x',environment:'PAPER',totalCashUSD:1000}],
 ['delete','/api/v2/auth/accounts/ACC-1?email=a@b.co'],
 ['post','/api/v2/auth/accounts/clear-defaults',{email:'a@b.co'}],
 ['post','/api/v2/auth/seed-demo-accounts',{email:'a@b.co'}],
 ['get','/api/v2/market/providers'],
 ['get','/api/v2/market/capabilities'],
 ['post','/api/v2/market/capabilities/active',{capability:'OPTIONS_CHAIN',providerCode:'ALPACA'}],
 ['get','/api/v2/catalogs'],
 ['get','/api/v2/catalogs/x'],
 ['get','/api/v2/orders/intents'],
];
const call=(app:Parameters<typeof request>[0],[method,url,body]:[string,string,object?])=>{const r=(request(app) as any)[method](url);return body?r.send(body):r;};
// Nota: GET/DELETE sin cuerpo; superagent acepta .set() antes de enviar.

describe('SUPABASE_URL unusable → no request, no leak, in every profile (SEC-1)',()=>{
 for(const profile of Object.keys(PROFILES)){
  for(const [name,url] of Object.entries(URLS)){
   it(`${profile} + ${name}`,async()=>{
    const c=capture();const fetchSpy=vi.fn().mockRejectedValue(new Error(LEAKY));vi.stubGlobal('fetch',fetchSpy);
    let booted;try{booted=boot(envFor(profile,url));}catch(e){
     // F2A_PERSISTENCE rechaza al arrancar (CFG-12): sin solicitudes ni eco.
     expect(profile).toBe('F2A_PERSISTENCE');expectClean(String(e),sinks(c));expect(fetchSpy).not.toHaveBeenCalled();return;
    }
    await booted.rt.started;
    const res=await request(booted.rt.app).post('/api/v2/auth/login').send({email:'a@b.co',password:'pw'});
    expect(res.status).toBe(401);expect(res.body.error.message).toBe('Configuración de Supabase no disponible en el servidor.');
    expect(keyed(fetchSpy)).toHaveLength(0);
    expectClean(res.body,res.text,booted.logs,sinks(c));
   });
  }
 }
});

describe('legitimate URLs reach only the derived origin and keep working',()=>{
 for(const profile of Object.keys(PROFILES)){
  for(const [name,url] of Object.entries(LEGIT)){
   it(`${profile} + ${name}: login legítimo`,async()=>{
    const c=capture();
    const hash=DualDatabaseManager.getInstance().hashPassword('pw');
    const fetchSpy=vi.fn().mockImplementation(async()=>new Response(JSON.stringify([{id:'u1',global_user_id:'g1',email:'a@b.co',display_name:'A',role:'USER',password_hash:hash,f2a_broker_accounts:[]}]),{status:200}));
    vi.stubGlobal('fetch',fetchSpy);
    const {rt,logs}=boot(envFor(profile,url));await rt.started;
    const res=await request(rt.app).post('/api/v2/auth/login').send({email:'a@b.co',password:'pw'});
    expect(res.status).toBe(200);expect(res.body.status).toBe('success');
    expect(keyed(fetchSpy)).toHaveLength(1);
    expect(new URL(String(keyed(fetchSpy)[0]![0])).origin).toBe(`https://${REF}.supabase.co`);
    expectClean(res.body,logs,sinks(c));
   });
  }
 }
 it('el catálogo y los proveedores siguen consultando el origen derivado',async()=>{
  const fetchSpy=vi.fn().mockImplementation(async()=>new Response('[]',{status:200}));vi.stubGlobal('fetch',fetchSpy);
  const {rt}=boot(envFor('CONTRACT_ONLY',LEGIT.directHost));await rt.started;
  expect((await request(rt.app).get('/api/v2/market/providers')).status).toBeLessThan(500);
  for(const [u] of keyed(fetchSpy))expect(new URL(String(u)).origin).toBe(`https://${REF}.supabase.co`);
  expect(keyed(fetchSpy).length).toBeGreaterThan(0);
 });
});

describe('provider and network errors never reach HTTP bodies or logs (all persistence routes)',()=>{
 const failures:Record<string,()=>Promise<Response>>={
  networkError:async()=>{throw new Error(LEAKY);},
  providerBody500:async()=>new Response(LEAKY,{status:500}),
  providerJson401:async()=>new Response(JSON.stringify({message:LEAKY,hint:LEAKY}),{status:401}),
  invalidJson:async()=>new Response(LEAKY,{status:200}),
 };
 for(const profile of Object.keys(PROFILES)){
  for(const [failure,impl] of Object.entries(failures)){
   it(`${profile}: ${failure}`,async()=>{
    const c=capture();const fetchSpy=vi.fn().mockImplementation(impl);vi.stubGlobal('fetch',fetchSpy);
    const {rt,logs}=boot(envFor(profile,LEGIT.canonical));await rt.started;
    for(const mode of ['POSTGRES_SUPABASE','MONGODB'])for(const route of ROUTES){
     const res=await call(rt.app,route).set('x-datastore-mode',mode);
     expectClean(route.slice(0,2),res.status,res.body,res.text);
    }
    expect(keyed(fetchSpy).length).toBeGreaterThan(0);
    for(const [u] of keyed(fetchSpy))expect(new URL(String(u)).origin).toBe(`https://${REF}.supabase.co`);
    expectClean(logs,sinks(c));
   });
  }
 }
});

describe('safe error helpers (SEC-1)',()=>{
 it('safeDiagnostic exposes only allow-listed names and codes, never the message',async()=>{
  const {safeDiagnostic}=await import('../../projects/rest-api/options_api/dist/persistence/safeErrors.js');
  expect(safeDiagnostic(Object.assign(new TypeError(LEAKY),{code:'ECONNREFUSED'}))).toBe('TypeError:ECONNREFUSED');
  expect(safeDiagnostic(Object.assign(new Error(LEAKY),{name:'MongoServerSelectionError',code:'ETIMEDOUT'}))).toBe('MongoServerSelectionError:ETIMEDOUT');
  expect(safeDiagnostic(undefined)).toBe('Error');expect(safeDiagnostic(null)).toBe('Error');expect(safeDiagnostic(LEAKY)).toBe('Error');
 });
 it('W-1: provider-controlled identifiers that look harmless are not logged',async()=>{
  const {safeDiagnostic}=await import('../../projects/rest-api/options_api/dist/persistence/safeErrors.js');
  // Cumplen /^[A-Za-z][A-Za-z0-9_]*$/ pero no están en la lista.
  const out=[
   safeDiagnostic(Object.assign(new Error('m'),{name:'SYNTHETIC_PASS_abc123',code:'SYNTHETIC_TOKEN'})),
   safeDiagnostic({name:'svc_user_SYNTHETIC_DBPASS',code:'SYNTHETIC_MONGO_PASS'}),
   safeDiagnostic({name:'TypeError',code:'SYNTHETIC_TOKEN_9f8e'}),
   safeDiagnostic({name:'error',code:'econnrefused'}),
   safeDiagnostic({name:42,code:{toString:()=>'ECONNRESET'}}),
  ];
  expect(out).toEqual(['Error','Error','TypeError','Error','Error']);
  expectClean(out);
 });
 it('W-1: throwing getters and hostile Proxy objects cannot break or leak through the diagnostic',async()=>{
  const {safeDiagnostic}=await import('../../projects/rest-api/options_api/dist/persistence/safeErrors.js');
  const getters={get name():string{throw new Error(LEAKY);},get code():string{throw new Error(LEAKY);}};
  const proxy=new Proxy({},{get(){throw new Error(LEAKY);},has(){throw new Error(LEAKY);},getPrototypeOf(){throw new Error(LEAKY);}});
  const revoked=Proxy.revocable({},{});revoked.revoke();
  const half={name:'RangeError',get code():string{throw new Error(LEAKY);}};
  expect(safeDiagnostic(getters)).toBe('Error');expect(safeDiagnostic(proxy)).toBe('Error');
  expect(safeDiagnostic(revoked.proxy)).toBe('Error');expect(safeDiagnostic(half)).toBe('RangeError');
  expect(safeDiagnostic(Object.create(null))).toBe('Error');
 });
 it('W-1: sanitizeThrownErrors still sanitizes when the thrown value is a hostile Proxy or has throwing getters',async()=>{
  const {sanitizeThrownErrors,PUBLIC_PERSISTENCE_ERROR}=await import('../../projects/rest-api/options_api/dist/persistence/safeErrors.js');
  const c=capture();
  const hostile=new Proxy({},{get(){throw new Error(LEAKY);}});
  class Fake{sync(){throw hostile;}async asyncReject(){throw {get name():string{throw new Error(LEAKY);},message:LEAKY};}rejectSecretName(){return Promise.reject(Object.assign(new Error(LEAKY),{name:'SYNTHETIC_PASS_name',code:'SYNTHETIC_TOKEN'}));}}
  sanitizeThrownErrors(Fake.prototype,[]);
  const f=new Fake();
  expect(()=>f.sync()).toThrow(PUBLIC_PERSISTENCE_ERROR);
  await expect(f.asyncReject()).rejects.toThrow(PUBLIC_PERSISTENCE_ERROR);
  await expect(f.rejectSecretName()).rejects.toThrow(PUBLIC_PERSISTENCE_ERROR);
  expectClean(sinks(c));
  expect(c.warn.mock.calls.every(call=>call.join(' ').match(/^Persistence operation failed: \w+ Error$/))).toBe(true);
 });
 it('sanitizeThrownErrors replaces sync throws and async rejections, keeps results and excepted methods',async()=>{
  const {sanitizeThrownErrors,PUBLIC_PERSISTENCE_ERROR}=await import('../../projects/rest-api/options_api/dist/persistence/safeErrors.js');
  const c=capture();
  class Fake{ok(){return 7;}async okAsync(){return 8;}boom(){throw new Error(LEAKY);}async reject(){throw new Error(LEAKY);}plain(){throw new Error('kept');}}
  sanitizeThrownErrors(Fake.prototype,['plain']);
  const f=new Fake();
  expect(f.ok()).toBe(7);expect(await f.okAsync()).toBe(8);
  expect(()=>f.boom()).toThrow(PUBLIC_PERSISTENCE_ERROR);
  await expect(f.reject()).rejects.toThrow(PUBLIC_PERSISTENCE_ERROR);
  expect(()=>f.plain()).toThrow('kept');
  expectClean(sinks(c));expect(c.warn).toHaveBeenCalled();
 });
 it('resolveSupabaseRestUrl accepts only canonical HTTPS or the strict legacy derivation',async()=>{
  const {resolveSupabaseRestUrl:r}=await import('../../projects/rest-api/options_api/dist/config/persistenceProfile.js');
  expect(r(` https://${REF}.supabase.co/ `)).toBe(`https://${REF}.supabase.co`);
  expect(r(LEGIT.directHost)).toBe(`https://${REF}.supabase.co`);
  for(const url of [...Object.values(URLS),'',undefined])expect(r(url)).toBeUndefined();
 });
});
