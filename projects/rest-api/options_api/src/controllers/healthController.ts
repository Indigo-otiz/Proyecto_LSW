import type {RequestHandler} from 'express';
import {successResponse} from '@sixseven/contracts/rest';
import {CONTRACT_VERSION} from '@sixseven/contracts/common';
import type {HealthService} from '../services/healthService.js';
export function createHealthController(service:HealthService,clock:()=>string):RequestHandler{
 return async(_req,res,next)=>{try{
 const data=await service.getHealth();
 res.status(200).json(successResponse(data,{requestId:res.locals.requestId as string,timestamp:clock(),contractVersion:CONTRACT_VERSION}));
 }catch(error){next(error);}};
}
