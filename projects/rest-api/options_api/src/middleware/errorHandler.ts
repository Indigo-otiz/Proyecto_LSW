import type {ErrorRequestHandler} from 'express';
import {failureResponse,translateFailure} from '@sixseven/contracts/rest';
import {responseMetadata} from './notFound.js';
import type {SafeLogger} from '../config/logger.js';
export function createErrorHandler(clock:()=>string,logger:SafeLogger):ErrorRequestHandler{return (error:unknown,_req,res,next)=>{
if(res.headersSent){next(error);return;}
const mapped=translateFailure(error);const metadata=responseMetadata(res,clock);
logger.log({level:'error',action:'REQUEST_ERROR',requestId:metadata.requestId,code:mapped.error.code});
if(mapped.retryAfterSeconds!==undefined)res.setHeader('Retry-After',String(mapped.retryAfterSeconds));
res.status(mapped.httpStatus).json(failureResponse(mapped.error,metadata));
};}
