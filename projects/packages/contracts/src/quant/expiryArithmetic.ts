import { available, unavailable, type Availability, type availabilitySchema, type FiniteNumberSchema } from '../common/index.js';
import type { z } from 'zod';

type NumberSource = z.infer<ReturnType<typeof availabilitySchema<typeof FiniteNumberSchema>>>;

/** Shared computational contract: no instrument pricing or external state. */
export const normalizeExpiryZero = (value: number): number => value === 0 ? 0 : value;
export const finiteExpiryAmount = (value: number): Availability<number> =>
  Number.isFinite(value) ? available(normalizeExpiryZero(value)) : unavailable('INVALID_DATA');

export function mapExpiryAmount<S extends NumberSource>(source: S, operation: (value: number) => number):
  Availability<number> | Extract<S, { availability: 'UNAVAILABLE' }> {
  return source.availability === 'AVAILABLE' ? finiteExpiryAmount(operation(source.value))
    : source as Extract<S, { availability: 'UNAVAILABLE' }>;
}

/** The quantity product is checked before the multiplier product (D3). */
export function scaleExpiryAmount(unit: number, quantity: number, multiplier = 1): Availability<number> {
  return mapExpiryAmount(finiteExpiryAmount(unit * quantity), value => value * multiplier);
}

/** Missing dependency wins; otherwise check every ordered addition, with no rescue. */
export function sumExpiryAmounts(sources: readonly NumberSource[]): Availability<number> {
  if (sources.some(source => source.availability === 'UNAVAILABLE')) return unavailable('DEPENDENCY_UNAVAILABLE');
  let sum = 0;
  for (const source of sources) {
    if (source.availability !== 'AVAILABLE') return unavailable('DEPENDENCY_UNAVAILABLE');
    sum += source.value;
    if (!Number.isFinite(sum)) return unavailable('INVALID_DATA');
  }
  return finiteExpiryAmount(sum);
}
