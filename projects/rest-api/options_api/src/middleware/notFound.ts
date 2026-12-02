import type {RequestHandler,Response} from 'express';
import {randomUUID} from 'node:crypto';
import {CONTRACT_VERSION,UuidSchema,UtcInstantSchema} from '@sixseven/contracts/common';
import {failureResponse,translateFailure} from '@sixseven/contracts/rest';
export function responseMetadata(res:Response,clock:()=>string){
const id=UuidSchema.safeParse(res.locals.requestId);const requestId=id.success?id.data:randomUUID();
res.locals.requestId=requestId;res.setHeader('X-Request-ID',requestId);
let time:unknown;try{time=clock();}catch{time=undefined;}
const parsed=UtcInstantSchema.safeParse(time);
return {requestId,timestamp:parsed.success?parsed.data:new Date().toISOString(),contractVersion:CONTRACT_VERSION};
}
export function createNotFound(clock:()=>string):RequestHandler{return (_req,res)=>{const mapped=translateFailure({category:'NOT_FOUND',reasonCode:'RESOURCE_MISSING'});res.status(mapped.httpStatus).json(failureResponse(mapped.error,responseMetadata(res,clock)));};}
