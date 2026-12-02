import { z } from 'zod';

export const UuidSchema = z.uuid();
export const ContractVersionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
export const UtcInstantInputSchema = z.iso.datetime({ offset: true }).refine((x) => Number.isFinite(Date.parse(x)), 'Instante inválido');
export const UtcInstantSchema = UtcInstantInputSchema.transform((x) => new Date(x).toISOString());
export const CONTRACT_VERSION = '1.0.0' as const;
export type Uuid = z.infer<typeof UuidSchema>;
export type UtcInstant = z.infer<typeof UtcInstantSchema>;
