import {DATABASE_DESCRIPTORS} from '@sixseven/contracts/persistence';
import type {DatabaseConnectionPort} from '@sixseven/contracts/persistence';
export const MONGODB_DESCRIPTOR=DATABASE_DESCRIPTORS.find(x=>x.store==='MONGODB')!;
export type FutureMongoConnection=DatabaseConnectionPort & {readonly store:'MONGODB'};
