import {z} from 'zod';
export const DataStoreSchema=z.enum(['SUPABASE','MONGODB']);
export const DatabaseConnectionStateSchema=z.enum(['DISABLED','NOT_CONFIGURED','CONNECTED']);
export const LocalConnectionDescriptorSchema=z.strictObject({store:DataStoreSchema,state:z.enum(['DISABLED','NOT_CONFIGURED']),profile:z.literal('CONTRACT_ONLY'),isOpen:z.literal(false)});
export const DATABASE_DESCRIPTORS=Object.freeze(DataStoreSchema.options.map(store=>Object.freeze(LocalConnectionDescriptorSchema.parse({store,state:'DISABLED',profile:'CONTRACT_ONLY',isOpen:false}))));
export interface DatabaseConnectionPort {
 readonly store:z.infer<typeof DataStoreSchema>;
 readonly state:z.infer<typeof DatabaseConnectionStateSchema>;
 readonly isOpen:boolean;
 open():Promise<void>;
 close():Promise<void>;
}
