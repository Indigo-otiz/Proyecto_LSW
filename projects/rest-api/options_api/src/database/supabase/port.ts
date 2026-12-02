import {DATABASE_DESCRIPTORS} from '@sixseven/contracts/persistence';
import type {DatabaseConnectionPort} from '@sixseven/contracts/persistence';
export const SUPABASE_DESCRIPTOR=DATABASE_DESCRIPTORS.find(x=>x.store==='SUPABASE')!;
export type FutureSupabaseConnection=DatabaseConnectionPort & {readonly store:'SUPABASE'};
