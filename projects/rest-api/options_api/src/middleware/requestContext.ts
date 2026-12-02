import {randomUUID} from 'node:crypto';
import type {RequestHandler} from 'express';
import {UuidSchema} from '@sixseven/contracts/common';
export function createRequestContext(idGenerator:()=>string=randomUUID):RequestHandler{return (_req,res,next)=>{
 try{const id=UuidSchema.parse(idGenerator());res.locals.requestId=id;res.setHeader('X-Request-ID',id);next();}catch(error){next(error);}
};}
