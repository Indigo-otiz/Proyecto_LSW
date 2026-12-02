import {z} from 'zod';
export const ProcessHealthSchema=z.strictObject({status:z.literal('UP'),scope:z.literal('PROCESS')});
export type ProcessHealth=z.infer<typeof ProcessHealthSchema>;
export const HealthQuerySchema=z.strictObject({});
