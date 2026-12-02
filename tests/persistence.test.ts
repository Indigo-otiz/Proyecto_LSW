import {it,expect} from 'vitest';
import {z} from 'zod';
import * as c from '@sixseven/contracts/common';
import * as s from '@sixseven/contracts/strategies';
import * as p from '@sixseven/contracts/persistence';
it('V-7.10 documents source ownership and contractual-only guarantees',async()=>{
 const fs=await import('node:fs');const doc=fs.readFileSync('projects/rest-api/options_api/src/models/README.md','utf8');
 for(const word of ['Supabase futuro','MongoDB futuro','TEST_DOUBLE','no existencia remota','sincronización o reconciliación'])expect(doc).toContain(word);
 expect(Object.values(p.PERSISTENCE_OWNERSHIP).filter(x=>x==='SUPABASE')).toHaveLength(3);
 expect(Object.values(p.PERSISTENCE_OWNERSHIP).filter(x=>x==='MONGODB')).toHaveLength(3);
});
it('V-7.9 represents a partial failure as a fixture without retry or reconciliation',()=>{
 const flow=p.OperationFlowSchema.parse({correlationId:id(1),primaryStore:'MONGODB',steps:[{stepId:'SAVE_RESULT',store:'MONGODB',role:'PRIMARY',operation:'SAVE_RESULT',status:'SUCCEEDED',error:null},{stepId:'REFERENCE_LOG',store:'SUPABASE',role:'SECONDARY',operation:'REFERENCE_LOG',status:'FAILED',error:{category:'PERSISTENCE',reasonCode:'PERSISTENCE_UNAVAILABLE'}}]});
 expect(flow.steps.map(x=>x.status)).toEqual(['SUCCEEDED','FAILED']);
 expect(p.OperationFlowSchema.safeParse({...flow,primaryStore:'SUPABASE'}).success).toBe(false);
});
it('V-7.8 exposes only disabled/not-configured current connection descriptors',async()=>{
 expect(p.DATABASE_DESCRIPTORS.every(x=>x.state==='DISABLED'&&!x.isOpen)).toBe(true);
 expect(p.LocalConnectionDescriptorSchema.safeParse({...p.DATABASE_DESCRIPTORS[0],state:'CONNECTED'}).success).toBe(false);
 const supabase=await import('../projects/rest-api/options_api/dist/database/supabase/port.js');
 const mongo=await import('../projects/rest-api/options_api/dist/database/mongodb/port.js');
 expect(supabase.SUPABASE_DESCRIPTOR.isOpen).toBe(false);expect(mongo.MONGODB_DESCRIPTOR.isOpen).toBe(false);
});
it('V-7.7 represents leg intentions and incomplete outcomes without persistent mutation',()=>{
 expect(s.LegIntentSchema.parse({operation:'DELETE_LEG',draftId:id(2),legId:leg().legId,expectedRevision:1}).operation).toBe('DELETE_LEG');
 const result={status:'UPDATED',data:draft({legs:[]}),error:null};
 expect(p.persistenceOutcomeSchema(p.AnalysisDraftModelSchema).parse(result).status).toBe('UPDATED');
 expect(s.LegIntentSchema.safeParse({operation:'DELETE_LEG',draftId:id(2),index:0,expectedRevision:1}).success).toBe(false);
});
it('V-7.6 uses read ports and tagged doubles without a memory persistence fallback',async()=>{
 const double={kind:'TEST_DOUBLE',findById:async()=>({status:'FAILURE',data:null,error:{category:'PERSISTENCE',reasonCode:'NOT_FOUND'}})};
 const out=await double.findById();
 expect(p.persistenceOutcomeSchema(p.AnalysisDraftModelSchema).parse(out).status).toBe('FAILURE');
 expect(p.persistenceOutcomeSchema(p.AnalysisDraftModelSchema).safeParse({...out,status:'DELETED'}).success).toBe(false);
 const fs=await import('node:fs');const source=fs.readFileSync('projects/rest-api/options_api/src/repositories/ports.ts','utf8');
 expect(source).toContain('PageRequest');expect(source).toContain('BatchRequest');expect(source).not.toMatch(/fetch\(|createClient|MongoClient|httpStatus/);
 expect(source).toContain('MarketSnapshotRepositoryPort=CreateRepositoryPort');
});
it('V-7.5 declares reference/revision preconditions without verifying database existence',()=>{
 expect(p.MutationPreconditionSchema.parse({ownerScope:{ownerRef:id(3)},expectedRevision:1,references:[{store:'SUPABASE',id:id(999),version:c.available('1.0.0')}]}).references[0]?.id).toBe(id(999));
 const double={kind:'TEST_DOUBLE',outcome:p.PersistenceFailureSchema.parse({category:'PERSISTENCE',reasonCode:'REVISION_CONFLICT'})};
 expect(double.outcome.reasonCode).toBe('REVISION_CONFLICT');
 expect(p.ReadIdentifierSchema.safeParse({id:'bad-id',ownerScope:{ownerRef:id(3)}}).success).toBe(false);
});
it('V-7.4 models historical analysis copies without producing an analysis',()=>{
const value=p.AnalysisResultModelSchema.parse({...record(),historyPolicy:'IMMUTABLE',definitionRef:c.unavailable('NOT_PROVIDED'),marketSnapshotRef:c.unavailable('NOT_PROVIDED'),inputSnapshot:draft(),result:{context:context(),result:c.unavailable('NOT_IMPLEMENTED')}});
expect(value.result.result.value).toBe(null);expect(value.historyPolicy).toBe('IMMUTABLE');
expect(p.AnalysisResultModelSchema.safeParse({...value,historyPolicy:'EDITABLE'}).success).toBe(false);
});
it('V-7.3 freezes the historical contract policy and identifies captured market provenance',()=>{
const metadata={provider:'ALPACA',profile:'PAPER',capturedAt:instant,marketTimestamp:c.unavailable('NOT_PROVIDED'),asOf:instant,maxAgeSeconds:60,freshness:'UNKNOWN',provenance:{kind:'FIXTURE',fixtureId:'historical'}};
const value=p.MarketSnapshotSchema.parse({...record(),historyPolicy:'IMMUTABLE',chain:{snapshotId:id(2),underlyingSymbol:'SPY',currency:'USD',contractVersion:'1.0.0',marketMetadata:metadata,contracts:[],filtersApplied:{expirationAt:c.unavailable('NOT_APPLICABLE')},nextCursor:c.unavailable('NOT_APPLICABLE')},marketMetadata:metadata});
expect(value.historyPolicy).toBe('IMMUTABLE');
expect(p.MarketSnapshotSchema.safeParse({...value,historyPolicy:'EDITABLE'}).success).toBe(false);
expect(p.PERSISTENCE_OWNERSHIP.MarketSnapshot).toBe('MONGODB');
});
it('V-7.2 preserves incomplete documentary drafts and identifiable legs',()=>{
expect(p.AnalysisDraftModelSchema.parse(draft()).legs).toEqual([]);
expect(p.AnalysisDraftModelSchema.parse(draft({legs:[leg('PUT')]})).state).toBe('EDITABLE');
expect(p.AnalysisDraftModelSchema.safeParse(draft({legs:[leg(),leg()]})).success).toBe(false);
});
import {id,instant,draft,leg,context} from './fixtures.js';
const record=()=>({id:id(2),ownerRef:id(3),schemaVersion:1,revision:1,createdAt:instant,updatedAt:instant});
it('V-7.1 models relational ownership and references without verifying a remote record',()=>{
const value=p.StrategyDefinitionSchema.parse({...record(),kind:'LONG_CALL',definitionVersion:'1.0.0',label:'Fixture',allowedParameters:['volatilityAnnual'],status:'ACTIVE'});
expect(value.id).toBe(id(2));expect(p.PERSISTENCE_OWNERSHIP.StrategyDefinition).toBe('SUPABASE');
expect(p.StrategyDefinitionSchema.safeParse({...value,password:'SYNTHETIC_PRIVATE'}).success).toBe(false);
expect(p.IdentityReferenceSchema.safeParse({...record(),externalIdentityRef:id(99),status:'ACTIVE'}).success).toBe(true);
});
it('V-7.6 represents simulated deletion of a missing resource as NOT_FOUND',async()=>{
 const double={kind:'TEST_DOUBLE' as const,delete:async(_intent:unknown)=>({status:'FAILURE',data:null,error:{category:'PERSISTENCE',reasonCode:'NOT_FOUND'}})};
 const intent=s.DraftIntentSchema.parse({operation:'DELETE_DRAFT',draftId:id(999),expectedRevision:1});
 const out=p.persistenceOutcomeSchema(z.strictObject({deletedId:c.UuidSchema,deleted:z.literal(true)})).parse(await double.delete(intent));
 expect(double.kind).toBe('TEST_DOUBLE');
 expect(out).toEqual({status:'FAILURE',data:null,error:{category:'PERSISTENCE',reasonCode:'NOT_FOUND'}});
});
