import {it,expect} from 'vitest';
import {z} from 'zod';
import * as c from '@sixseven/contracts/common';
import * as r from '@sixseven/contracts/rest';
it('V-6.7 documents and validates examples without claiming CRUD/batch execution',async()=>{
 const fs=await import('node:fs');const text=fs.readFileSync('projects/packages/contracts/README.md','utf8');
 for(const key of ['BatchRequest','fallo global','fallo individual','sin ejecutor CRUD','expectedRevision'])expect(text).toContain(key);
 const input={resource:'ANALYSIS_DRAFT',action:'DELETE',items:[{correlationKey:'example',payload:{draftId:id(2),expectedRevision:1}}]};
 expect(c.BatchEnvelopeSchema.safeParse(input).success).toBe(true);
 expect(r.translateFailure({category:'CONFLICT',reasonCode:'REVISION_CONFLICT'})).toMatchObject({httpStatus:409,error:{code:'REVISION_CONFLICT'}});
});
it('V-6.6 models document/leg edit intentions without readiness, writable owner/id or persistence',()=>{
 const {id:_,ownerRef,schemaVersion,revision,createdAt,updatedAt,state,...data}=draft();
 expect(s.DraftIntentSchema.safeParse({operation:'REPLACE_DRAFT',draftId:id(2),expectedRevision:1,data}).success).toBe(true);
 expect(s.DraftIntentSchema.safeParse({operation:'PATCH_DRAFT',draftId:id(2),expectedRevision:1,patch:{legs:[leg('PUT')]}}).success).toBe(true);
 expect(s.LegIntentSchema.safeParse({operation:'DELETE_LEG',draftId:id(2),legId:leg().legId,expectedRevision:1}).success).toBe(true);
 expect(s.DraftIntentSchema.safeParse({operation:'PATCH_DRAFT',draftId:id(2),expectedRevision:1,patch:{ownerRef:id(3)}}).success).toBe(false);
 expect(s.LegIntentSchema.safeParse({operation:'DELETE_LEG',draftId:id(2),legId:leg().legId}).success).toBe(false);
 expect(s.LegIntentSchema.safeParse({operation:'PATCH_LEG',draftId:id(2),legId:leg().legId,expectedRevision:1,patch:{legId:id(9)}}).success).toBe(false);
});
it('V-6.5 validates partial outcomes, counters and deterministic input correlation without execution',()=>{
 const input={resource:'ANALYSIS_DRAFT',action:'UPDATE',items:[{correlationKey:'A',payload:{}},{correlationKey:'B',payload:{}}]};
 const output={outcomes:[{correlationKey:'A',index:0,status:'SUCCESS',data:{id:id(2)},error:null},{correlationKey:'B',index:1,status:'FAILURE',data:null,error:{category:'CONFLICT',reasonCode:'REVISION_CONFLICT'}}],total:2,succeeded:1,failed:1};
 expect(c.validateBatchCorrespondence(input,output)).toBe(true);
 expect(c.validateBatchCorrespondence(input,{...output,outcomes:[output.outcomes[1],output.outcomes[0]]})).toBe(false);
 expect(c.batchResultSchema(z.unknown()).safeParse({...output,succeeded:2}).success).toBe(false);
 expect(c.batchResultSchema(z.unknown()).safeParse({...output,outcomes:[{...output.outcomes[0],error:{category:'INTERNAL',reasonCode:'x'}},output.outcomes[1]]}).success).toBe(false);
 expect(c.validateBatchCorrespondence({...input,items:[...input.items,{correlationKey:'C',payload:{}}]},output)).toBe(false);
});
it('V-6.4 rejects global batch errors but preserves present payloads for individual validation',()=>{
 const batch={resource:'ANALYSIS_DRAFT',action:'CREATE',items:[{correlationKey:'a',payload:null}]};
 expect(c.BatchEnvelopeSchema.safeParse(batch).success).toBe(true);
 expect(s.AnalysisDraftSchema.safeParse(null).success).toBe(false);
 for(const items of [[],[{correlationKey:'a'}],[{correlationKey:'a',payload:{}},{correlationKey:'a',payload:{}}],Array.from({length:101},(_,i)=>({correlationKey:'k'+i,payload:{}}))])expect(c.BatchEnvelopeSchema.safeParse({...batch,items}).success).toBe(false);
 expect(c.BatchEnvelopeSchema.safeParse({...batch,action:'EXECUTE'}).success).toBe(false);
});
it('V-6.3 validates bounded pagination, explicit ending cursor and empty collections',()=>{
 expect(c.PageRequestSchema.parse({}).pageSize).toBe(20);
 for(const pageSize of [0,101,Number.MAX_SAFE_INTEGER+1])expect(c.PageRequestSchema.safeParse({pageSize}).success).toBe(false);
 const page={items:[],pageSize:20,nextCursor:c.unavailable('NOT_APPLICABLE'),hasMore:false};
 expect(c.pageResultSchema(c.MoneySchema).parse(page).items).toEqual([]);
 expect(c.PaginationMetadataSchema.safeParse({...page,nextCursor:c.available('opaque'),hasMore:false}).success).toBe(false);
 const response=r.successResponse({items:page.items},{...metadata(),pagination:{pageSize:20,nextCursor:page.nextCursor,hasMore:false}});
 expect(r.apiResponseSchema(z.strictObject({items:z.array(c.MoneySchema)})).safeParse(response).success).toBe(true);
 expect(response.metadata.pagination?.pageSize).toBe(20);
});
const metadata=()=>({requestId:id(1),timestamp:instant,contractVersion:'1.0.0'});
it('V-6.2 uses a single envelope with exclusive data/error and metadata',()=>{
 const schema=r.apiResponseSchema(c.MoneySchema);
 expect(schema.parse(r.successResponse({amount:2,currency:'USD'},metadata())).error).toBe(null);
 expect(schema.parse(r.failureResponse(r.translateFailure(null).error,metadata())).data).toBe(null);
 expect(schema.safeParse({data:null,error:null,metadata:metadata()}).success).toBe(false);
 expect(schema.safeParse({...r.successResponse({amount:2,currency:'USD'},metadata()),error_code:'ALT',status:200}).success).toBe(false);
});
import * as s from '@sixseven/contracts/strategies';
import {id,instant,draft,leg} from './fixtures.js';
it('V-6.1 maps every error category and suppresses internal messages/details',()=>{
 const cases=[['VALIDATION','INVALID_SCHEMA','VALIDATION_FAILED',422],['NOT_FOUND','RESOURCE_MISSING','NOT_FOUND',404],['CONFLICT','REVISION_CONFLICT','REVISION_CONFLICT',409],['UNAUTHORIZED','MISSING','AUTH_REQUIRED',401],['FORBIDDEN','NOT_ALLOWED','FORBIDDEN',403],['RATE_LIMIT','LIMIT','RATE_LIMITED',429],['EXTERNAL_PROVIDER','TIMEOUT','PROVIDER_TIMEOUT',504],['PERSISTENCE','PERSISTENCE_UNAVAILABLE','DEPENDENCY_UNAVAILABLE',503],['INTERNAL','UNEXPECTED','INTERNAL_ERROR',500]] as const;
 for(const [category,reasonCode,code,status]of cases){const out=r.translateFailure({category,reasonCode,internalMessage:'SYNTHETIC_PRIVATE_VALUE',details:{token:'SYNTHETIC_PRIVATE_VALUE'}});expect(out).toMatchObject({httpStatus:status,error:{code}});expect(JSON.stringify(out)).not.toContain('SYNTHETIC_PRIVATE_VALUE');}
 expect(r.translateFailure({category:'PERSISTENCE',reasonCode:'REFERENCE_NOT_FOUND'}).httpStatus).toBe(404);
expect(r.translateFailure({category:'VALIDATION',reasonCode:'INVALID_SCHEMA',details:[{path:['quantity'],code:'INVALID_VALUE',message:'SYNTHETIC_PRIVATE_VALUE'}]}).error.details?.[0]?.message).toBe('Campo inválido.');
});
it('V-6.2 aligns successful helpers and schemas around non-null data and valid metadata',()=>{
 const schema=r.apiResponseSchema(c.MoneySchema);
 const response=r.successResponse({amount:2,currency:'USD'},metadata());
 expect(schema.parse(response)).toEqual(response);
 expect(response.metadata).toEqual(metadata());
 for(const data of [null,undefined]){
  expect(()=>r.successResponse(data as never,metadata())).toThrow('Payload exitoso requerido.');
  expect(schema.safeParse({data,error:null,metadata:metadata()}).success).toBe(false);
 }
 expect(()=>r.successResponse({amount:2,currency:'USD'},{...metadata(),requestId:'invalid'})).toThrow();
});
