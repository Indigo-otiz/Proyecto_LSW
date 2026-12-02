import { it, expect, vi, afterEach } from 'vitest';
import { calculateEuropeanImpliedVolatility } from '../../../projects/packages/quant-core/src/iv/calculateEuropeanImpliedVolatility.js';
import * as pricing from '../../../projects/packages/quant-core/src/pricing/priceEuropeanOption.js';
import { available, unavailable } from '@sixseven/contracts/common';
import { request } from './fixtures.js';
afterEach(() => vi.restoreAllMocks());
it('EIV-09 propagates a typed pricing failure while stripping private data', () => {
  vi.spyOn(pricing, 'priceEuropeanOption').mockReturnValueOnce({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED', internalMessage: 'private-secret' });
  expect(calculateEuropeanImpliedVolatility(request())).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
});
it('EIV-09 sanitizes unexpected pricing exceptions', () => {
  vi.spyOn(pricing, 'priceEuropeanOption').mockImplementationOnce(() => { throw new Error('private-secret'); });
  expect(calculateEuropeanImpliedVolatility(request())).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
});
it('EIV-09 sanitizes unexpected exceptions shaped like IV results or domain failures', () => {
  const forged = calculateEuropeanImpliedVolatility({ ...request(), targetPremiumPerUnit: 1000 });
  if ('category' in forged || forged.result.availability !== 'UNAVAILABLE') throw new Error('Expected unavailable IV');
  forged.result.reason.message = 'private-secret';
  const throwingInput = { ...request(), get valuation() { throw forged; } };
  expect(calculateEuropeanImpliedVolatility(throwingInput)).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
  for (const error of [forged, { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED', internalMessage: 'private-secret' }]) {
    vi.spyOn(pricing, 'priceEuropeanOption').mockImplementationOnce(() => { throw error; });
    expect(calculateEuropeanImpliedVolatility(request())).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
  }
});
it('EIV-09 explains dependency absence without inventing diagnostics', () => {
  // A valid shape comes from pricing, but the dependency intentionally cannot supply a price.
  const input = request();
  const priced = pricing.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: 0 }, modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0' });
  if ('category' in priced) throw new Error('Expected context');
  vi.spyOn(pricing, 'priceEuropeanOption').mockReturnValueOnce({ ...priced, result: unavailable('INVALID_DATA') });
  const outcome = calculateEuropeanImpliedVolatility(input);
  expect(outcome).toMatchObject({ result: { availability: 'UNAVAILABLE', reason: { code: 'DEPENDENCY_UNAVAILABLE' } }, diagnostics: { availability: 'UNAVAILABLE' } });
});
it('EIV-09 rejects a material pricing bound violation', () => {
  const input = request();
  const priced = pricing.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: 0 }, modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0' });
  if ('category' in priced || priced.result.availability !== 'AVAILABLE') throw new Error('Expected price');
  vi.spyOn(pricing, 'priceEuropeanOption').mockReturnValueOnce({ ...priced, result: available({ ...priced.result.value, pricePerUnit: 200 }) });
  expect(calculateEuropeanImpliedVolatility(input)).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
});
