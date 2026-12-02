import { it, expect } from 'vitest';
import { priceEuropeanOption } from '../../projects/packages/quant-core/src/pricing/priceEuropeanOption.js';
import { propertyGrid, requestFor, pricingReferences } from './fixtures.js';
import { computed, propertyTolerance, monotonicTolerance, expectClose } from './assertions.js';

// Exactly the approved 180 pairs; all RHS bounds use independent discount identities.
const cases = propertyGrid.spots.flatMap(S => propertyGrid.rates.flatMap(r => propertyGrid.yields.flatMap(q =>
  propertyGrid.sigmas.flatMap(sigma => propertyGrid.times.map(T => ({ S, K: propertyGrid.strike, T, r, q, sigma }))))));

it.each(cases)('V-BSP-7.1 parity and direct bounds S=$S r=$r q=$q sigma=$sigma T=$T', fixture => {
  const call = computed(priceEuropeanOption(requestFor(fixture, 'CALL'))).pricePerUnit;
  const put = computed(priceEuropeanOption(requestFor(fixture, 'PUT'))).pricePerUnit;
  const A = fixture.S * Math.exp(-fixture.q * fixture.T);
  const B = fixture.K * Math.exp(-fixture.r * fixture.T);
  const tolerance = propertyTolerance(A, B);
  expect(Math.abs((call - put) - (A - B))).toBeLessThanOrEqual(tolerance);
  expect(Number.isFinite(call) && Number.isFinite(put)).toBe(true);
  expect(call).toBeGreaterThanOrEqual(0); expect(put).toBeGreaterThanOrEqual(0);
  expect(call).toBeLessThanOrEqual(A + tolerance); expect(put).toBeLessThanOrEqual(B + tolerance);
  // Explicit lower bounds, not conclusions inferred from the parity assertion.
  expect(call).toBeGreaterThanOrEqual(Math.max(A - B, 0) - tolerance);
  expect(put).toBeGreaterThanOrEqual(Math.max(B - A, 0) - tolerance);
});

// The approved spot sequence is reused for each of the 36 remaining combinations.
// A non-strict inequality with the exact pair scale permits insignificant noise.
const monotonicCases = propertyGrid.rates.flatMap(r => propertyGrid.yields.flatMap(q =>
  propertyGrid.sigmas.flatMap(sigma => propertyGrid.times.map(T => ({ r, q, sigma, T })))));
it.each(monotonicCases)('V-BSP-7.2 monotonic spot r=$r q=$q sigma=$sigma T=$T', parameters => {
  let previous: { call: number; put: number; A: number } | undefined;
  const B = propertyGrid.strike * Math.exp(-parameters.r * parameters.T);
  for (const S of propertyGrid.spots) {
    const fixture = { ...parameters, S, K: propertyGrid.strike };
    const call = computed(priceEuropeanOption(requestFor(fixture, 'CALL'))).pricePerUnit;
    const put = computed(priceEuropeanOption(requestFor(fixture, 'PUT'))).pricePerUnit;
    const A = S * Math.exp(-parameters.q * parameters.T);
    if (previous) {
      expect(call).toBeGreaterThanOrEqual(previous.call - monotonicTolerance(previous.call, call, previous.A, A, B));
      expect(put).toBeLessThanOrEqual(previous.put + monotonicTolerance(previous.put, put, previous.A, A, B));
    }
    previous = { call, put, A };
  }
});
it.each(pricingReferences.filter(x => x.id === 'P-SMALL-SIGMA' || x.id === 'P-ONE-SECOND'))
  ('V-BSP-7.2 positive boundary parameter retains general pricing $id', fixture => {
    for (const type of ['CALL', 'PUT'] as const) {
      const price = computed(priceEuropeanOption(requestFor(fixture, type))).pricePerUnit;
      expectClose(price, type === 'CALL' ? fixture.call : fixture.put);
      expect(price).toBeGreaterThan(0);
    }
  });
