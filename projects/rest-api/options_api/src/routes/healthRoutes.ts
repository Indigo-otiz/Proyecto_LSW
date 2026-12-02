import {Router} from 'express';
import type {RequestHandler} from 'express';
import {HealthQuerySchema} from '@sixseven/contracts/rest';
import {validateRequest} from '../middleware/validateRequest.js';
export function createHealthRouter(controller:RequestHandler){
 const router=Router();
 router.get('/health',validateRequest({query:HealthQuerySchema}),controller);
 return router;
}
