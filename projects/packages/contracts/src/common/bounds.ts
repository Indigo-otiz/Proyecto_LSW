import { z } from 'zod';
import { NonNegativeNumberSchema } from './numbers.js';
import { availabilitySchema } from './availability.js';
export const BoundSchema = z.discriminatedUnion('kind', [
z.strictObject({kind:z.literal('FINITE'),value:NonNegativeNumberSchema}),
z.strictObject({kind:z.literal('UNBOUNDED')})
]);
export const AvailableBoundSchema = availabilitySchema(BoundSchema);
export type Bound = z.infer<typeof BoundSchema>;
