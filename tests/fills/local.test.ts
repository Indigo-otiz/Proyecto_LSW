import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { MongoClient, type Db } from 'mongodb';
import { PostgresOrderJournal, MongoOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { PostgresFills, MongoFills, createFillIntentLookup } from '../../projects/rest-api/options_api/src/fills/index.js';
import { PostgresLedger, MongoLedger, createLedgerFillLookup, createJournalIntentLookup } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { assertJournalSandbox, connectAdmin, localEnabled, MONGO_URI, REST_URL, resetSchema, newPgAccount, manifestMongo } from '../journal/localStores.js';
import { LEDGER_MONGO_INDEXES } from '../ledger/fixtures/ledgerSchema.js';
import { FILL_TABLE, fillStatements, FILL_MONGO_INDEXES } from './fixtures/fillSchema.js';
import { codeOf, makeIntent, scopeFor } from '../journal/helpers.js';
import { runFillContract, observation } from './contractBattery.js';
import { runFillLedgerContract } from './ledgerContract.js';
import { assertDisposableName } from '../persistence-real/safeTarget.js';
vi.setConfig({testTimeout:60000,hookTimeout:60000});

describe.skipIf(!localEnabled)('M2b-1 L1 PostgreSQL/PostgREST y MongoDB locales desechables',()=>{
  let admin:pg.Client;let mongo:MongoClient;let db:Db;
  const dbName=assertDisposableName(`api_journal_fill_${randomUUID().replaceAll('-','').slice(0,8)}`);
  const pgJournal=()=>new PostgresOrderJournal({restBaseUrl:REST_URL,timeoutMs:8000});
  const mgJournal=()=>new MongoOrderJournal({db,timeoutMs:8000});
  const pgFills=(over:Partial<ConstructorParameters<typeof PostgresFills>[0]>={})=>new PostgresFills({restBaseUrl:REST_URL,timeoutMs:8000,intentLookup:createFillIntentLookup(pgJournal()),...over});
  const mgFills=(over:Partial<ConstructorParameters<typeof MongoFills>[0]>={})=>new MongoFills({db,timeoutMs:8000,intentLookup:createFillIntentLookup(mgJournal()),...over});
  const installMongo=async()=>{
    await db.dropDatabase();const m=manifestMongo();await db.createCollection(m.name);
    for(const i of m.indexes)await db.collection(m.name).createIndex(i.key,{name:i.name,unique:i.unique===true});
    await db.createCollection('cashLedger');for(const i of LEDGER_MONGO_INDEXES)await db.collection('cashLedger').createIndex(i.key,{name:i.name,unique:true});
    await db.collection('cashLedger').createIndex({accountId:1,ownerRef:1,relatedReference:1,seq:1});
    await db.createCollection('brokerFills');for(const i of FILL_MONGO_INDEXES){const {key,...options}=i;await db.collection('brokerFills').createIndex(key,options);}
  };
  beforeAll(async()=>{assertJournalSandbox();admin=await connectAdmin();await resetSchema(admin,fillStatements(),FILL_TABLE);mongo=new MongoClient(MONGO_URI,{serverSelectionTimeoutMS:5000});await mongo.connect();db=mongo.db(dbName);await installMongo();});
  afterAll(async()=>{if(db)await db.dropDatabase();await mongo?.close();await admin?.end();});
  const setupPg=async()=>{
    const j=pgJournal();const port=pgFills();return {port,reopen:()=>pgFills(),account:()=>newPgAccount(admin),
      ledger:new PostgresLedger({restBaseUrl:REST_URL,timeoutMs:8000,fillLookup:createLedgerFillLookup(port),intentLookup:createJournalIntentLookup(j)}),
      intent:async(accountId:string,owner?:string)=>{const id=randomUUID();const s=scopeFor(j,owner);await j.append(s,makeIntent(accountId,{id,ownerRef:s.ownerRef,brokerOrderId:`ord-${id}`}));return id;}};
  };
  const setupMg=async()=>{
    const j=mgJournal();const port=mgFills();return {port,reopen:()=>mgFills(),account:async()=>randomUUID(),
      ledger:new MongoLedger({db,timeoutMs:8000,fillLookup:createLedgerFillLookup(port),intentLookup:createJournalIntentLookup(j)}),
      intent:async(accountId:string,owner?:string)=>{const id=randomUUID();const s=scopeFor(j,owner);await j.append(s,makeIntent(accountId,{id,ownerRef:s.ownerRef,brokerOrderId:`ord-${id}`}));return id;}};
  };
  runFillContract('PostgreSQL',setupPg);runFillContract('MongoDB',setupMg);
  runFillLedgerContract('PostgreSQL',setupPg);runFillLedgerContract('MongoDB',setupMg);

  it('AC-K5 mismo identificador en ambos almacenes, sin espejo; caida de uno no afecta al otro',async()=>{
    const h=await setupPg();const a=await h.account();const id=await h.intent(a);const o=observation(a,id);
    await mgJournal().append(scopeFor({datastore:'MONGODB'}),makeIntent(a,{id,brokerOrderId:o.brokerOrderId}));
    const p=pgFills();const m=mgFills();const first=await p.recordFill(scopeFor(p),o,null);expect(first.outcome).toBe('NEW');
    expect(await m.readLastFill(scopeFor(m),a,o.broker,o.brokerOrderId)).toBeNull();
    const ml=new MongoLedger({db,timeoutMs:8000,fillLookup:createLedgerFillLookup(m)});
    expect(await codeOf(ml.appendLedger(scopeFor(m),{accountId:a,seq:1,movementType:'CREDIT_PREMIUM',amountCents:45000,balanceAfterCents:45000,reservedAfterCents:0,referenceType:'BROKER_FILL',referenceId:first.outcome==='NEW'?first.fill.fillId:randomUUID(),description:'fixture'}))).toBe('JOURNAL_CONTRACT');
    const second=await m.recordFill(scopeFor(m),o,null);expect(second.outcome).toBe('NEW');
    if(first.outcome!=='NEW'||second.outcome!=='NEW')throw Error('NEW');expect(first.fill.fillId).toBe(second.fill.fillId);
    await p.markApplied(scopeFor(p),first.fill.fillId,1);expect((await m.listUnapplied(scopeFor(m),a)).items).toHaveLength(1);
    const dead=pgFills({http:(async()=>{throw Error('SECRET')}) as typeof fetch});
    expect(await codeOf(dead.listUnapplied(scopeFor(dead),a))).toBe('JOURNAL_UNAVAILABLE');
    expect((await m.listUnapplied(scopeFor(m),a)).items).toHaveLength(1);
  });
  it('fallo de lectura y escritura PG: errores saneados; timeout tras commit se verifica sin segunda escritura',async()=>{
    const h=await setupPg();const a=await h.account();const id=await h.intent(a);const o=observation(a,id);let posts=0;
    const writeThenTimeout=(async(u:Parameters<typeof fetch>[0],init?:RequestInit)=>{const r=await fetch(u,init);if(init?.method==='POST'){posts++;throw Error('https://usuario:SECRET@externo');}return r;}) as typeof fetch;
    const p=pgFills({http:writeThenTimeout});
    expect((await p.recordFill(scopeFor(p),o,null)).outcome).toBe('DUPLICATE');expect(posts).toBe(1);
    expect((await h.port.listUnapplied(scopeFor(h.port),a)).items).toHaveLength(1);
    const down=pgFills({http:(async()=>{throw Error('SECRET')}) as typeof fetch});
    const e=await down.listUnapplied(scopeFor(down),a).catch(e=>e);expect(e.code).toBe('JOURNAL_UNAVAILABLE');expect(`${e.message}${e.stack}`).not.toContain('SECRET');
    const failWrite=pgFills({http:(async(u,init)=>{if(init?.method==='POST')throw Error('SECRET');return fetch(u,init);}) as typeof fetch});
    const j=await h.intent(a);expect(await codeOf(failWrite.recordFill(scopeFor(failWrite),observation(a,j),null))).toBe('JOURNAL_UNAVAILABLE');
    expect(await h.port.readLastFill(scopeFor(h.port),a,'ALPACA',`ord-${j}`)).toBeNull();
  });
  it('Mongo: fallo de escritura tras commit verificable y de lectura, sin repeticion ciega',async()=>{
    const h=await setupMg();const a=await h.account();const id=await h.intent(a);let calls=0;
    const wrapped=new Proxy(db,{get(t,p){if(p!=='collection')return Reflect.get(t,p);return(name:string)=>new Proxy(t.collection(name),{get(c,k){if(k==='insertOne')return async(...args:unknown[])=>{calls++;await(c.insertOne as (...a:unknown[])=>Promise<unknown>)(...args);throw Error('SECRET');};return Reflect.get(c,k);}});}});
    const p=mgFills({db:wrapped});expect((await p.recordFill(scopeFor(p),observation(a,id),null)).outcome).toBe('DUPLICATE');expect(calls).toBe(1);
    const spy=vi.spyOn(db,'listCollections').mockImplementationOnce(()=>{throw Error('SECRET');});
    expect(await codeOf(h.port.listUnapplied(scopeFor(h.port),a))).toBe('JOURNAL_UNAVAILABLE');spy.mockRestore();
  });
  it('escritura PG ambigua no verificable deja fill durable pendiente; marca fallida no se confirma',async()=>{
    const h=await setupPg();const a=await h.account();const id=await h.intent(a);const o=observation(a,id);let written=false;let writes=0;
    const transport=(async(u,init)=>{
      if(written&&String(u).includes(FILL_TABLE))throw Error('SECRET');
      const r=await fetch(u,init);if(init?.method==='POST'){written=true;writes++;throw Error('SECRET');}return r;
    }) as typeof fetch;
    const p=pgFills({http:transport});expect(await codeOf(p.recordFill(scopeFor(p),o,null))).toBe('JOURNAL_UNAVAILABLE');expect(writes).toBe(1);
    const pending=(await h.port.listUnapplied(scopeFor(h.port),a)).items;expect(pending).toHaveLength(1);
    const markFails=pgFills({http:(async(u,init)=>{if(init?.method==='PATCH')throw Error('SECRET');return fetch(u,init);}) as typeof fetch});
    expect(await codeOf(markFails.markApplied(scopeFor(markFails),pending[0]!.fillId,1))).toBe('JOURNAL_UNAVAILABLE');
    expect((await h.port.listUnapplied(scopeFor(h.port),a)).items).toHaveLength(1);
    expect((await h.port.markApplied(scopeFor(h.port),pending[0]!.fillId,1)).outcome).toBe('APPLIED');
  });
  it('ready y operacion sin esquema/indice: fail closed y ninguna creacion de infraestructura',async()=>{
    await admin.query(`ALTER TABLE ${FILL_TABLE} RENAME TO fill_temporal`);
    expect(await pgFills().ready()).toMatchObject({ok:false,reason:'SCHEMA'});
    expect(await codeOf(pgFills().listUnapplied(scopeFor({datastore:'POSTGRES_SUPABASE'}),randomUUID()))).toBe('JOURNAL_NOT_READY');
    await admin.query('ALTER TABLE fill_temporal RENAME TO f2a_broker_fills');
    await db.collection('brokerFills').dropIndex('ux_fill_exec');
    expect(await mgFills().ready()).toMatchObject({ok:false,reason:'SCHEMA'});
    expect(await codeOf(mgFills().listUnapplied(scopeFor({datastore:'MONGODB'}),randomUUID()))).toBe('JOURNAL_NOT_READY');
    const exec=FILL_MONGO_INDEXES[2];await db.collection('brokerFills').createIndex(exec.key,{name:exec.name,unique:true,partialFilterExpression:exec.partialFilterExpression});
  });
});
