import {z} from 'zod';
import {NonNegativeSafeIntegerSchema} from './numbers.js';
export const FailureCategorySchema=z.enum(['VALIDATION','NOT_FOUND','CONFLICT','UNAUTHORIZED','FORBIDDEN','RATE_LIMIT','EXTERNAL_PROVIDER','PERSISTENCE','INTERNAL']);
export const DomainFailureSchema=z.strictObject({category:FailureCategorySchema,reasonCode:z.string().min(1),internalMessage:z.string().optional(),details:z.unknown().optional(),retryAfterSeconds:NonNegativeSafeIntegerSchema.optional()});
export type DomainFailure=z.infer<typeof DomainFailureSchema>;
