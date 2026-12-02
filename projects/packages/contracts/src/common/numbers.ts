import { z } from 'zod';
export const FiniteNumberSchema = z.number().finite();
export const SafeIntegerSchema = FiniteNumberSchema.refine(Number.isSafeInteger, 'Debe ser entero seguro');
export const PositiveSafeIntegerSchema = SafeIntegerSchema.positive();
export const NonNegativeSafeIntegerSchema = SafeIntegerSchema.nonnegative();
export const NonNegativeNumberSchema = FiniteNumberSchema.nonnegative();
export const PositiveNumberSchema = FiniteNumberSchema.positive();
export const RevisionSchema = PositiveSafeIntegerSchema;
