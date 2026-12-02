import { z } from 'zod';
import { FiniteNumberSchema, NonNegativeNumberSchema, PositiveNumberSchema, UtcInstantSchema } from '../common/index.js';

export const MAX_GENERATED_SCENARIOS = 2500 as const;
const zero = (value: number) => value === 0 ? 0 : value;
function values<S extends z.ZodType>(schema: S) {
  return z.array(schema).min(1).max(MAX_GENERATED_SCENARIOS).superRefine((items, ctx) => {
    const seen = new Set<unknown>();
    items.forEach((item, index) => {
      if (seen.has(item)) ctx.addIssue({ code: 'custom', path: [index], message: 'Duplicate axis value' });
      seen.add(item);
    });
  }).readonly();
}
export const TerminalSpotAxisSchema = z.strictObject({
  dimension: z.literal('TERMINAL_SPOT'), values: values(NonNegativeNumberSchema.transform(zero)),
});
export const EuropeanMtmAxisSchema = z.discriminatedUnion('dimension', [
  z.strictObject({ dimension: z.literal('SPOT'), values: values(PositiveNumberSchema.transform(zero)) }),
  z.strictObject({ dimension: z.literal('VOLATILITY'), values: values(NonNegativeNumberSchema.transform(zero)) }),
  z.strictObject({ dimension: z.literal('VALUATION_TIME'), values: values(UtcInstantSchema) }),
  z.strictObject({ dimension: z.literal('RATE'), values: values(FiniteNumberSchema.transform(zero)) }),
  z.strictObject({ dimension: z.literal('DIVIDEND_YIELD'), values: values(NonNegativeNumberSchema.transform(zero)) }),
]);
export type TerminalSpotAxis = z.infer<typeof TerminalSpotAxisSchema>;
export type EuropeanMtmAxis = z.infer<typeof EuropeanMtmAxisSchema>;

// Internal to contracts; deliberately absent from public barrels.
export function sweepCardinality(lengths: readonly number[]): number | undefined {
  if (lengths.length < 1 || lengths.length > 2) return undefined;
  let total = 1;
  for (const length of lengths) {
    if (!Number.isSafeInteger(length) || length <= 0 || total > Math.floor(MAX_GENERATED_SCENARIOS / length))
      return undefined;
    total *= length;
  }
  return Number.isSafeInteger(total) ? total : undefined;
}
export function sweepPreflight(input: unknown): boolean {
  if (!input || typeof input !== 'object' || !('axes' in input) || !Array.isArray(input.axes)) return false;
  if (input.axes.length < 1 || input.axes.length > 2) return false;
  const lengths: number[] = [];
  for (const axis of input.axes) {
    if (!axis || typeof axis !== 'object' || !Array.isArray(axis.values)) return false;
    lengths.push(axis.values.length);
  }
  return sweepCardinality(lengths) !== undefined;
}
