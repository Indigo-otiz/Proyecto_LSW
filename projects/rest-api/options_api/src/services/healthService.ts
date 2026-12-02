import {ProcessHealthSchema} from '@sixseven/contracts/rest';
import type {ProcessHealth} from '@sixseven/contracts/rest';
export interface HealthService {getHealth():ProcessHealth|Promise<ProcessHealth>;}
export function createHealthService():HealthService{return {getHealth:()=>ProcessHealthSchema.parse({status:'UP',scope:'PROCESS'})};}
