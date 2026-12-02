import { it, expect } from 'vitest';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { ValuationInputSchema } from '@sixseven/contracts/quant';
import { validatePricingRequest } from '../../../projects/packages/quant-core/src/pricing/validation.js';
import { invalidRequests } from '../fixtures.js';
import { rawRequest, requestFor, base } from './fixtures.js';

it.each(invalidRequests)('V-BSG-3.1 approved invalid boundary $id', row => {
  const failure = DomainFailureSchema.parse(validatePricingRequest(row.input));
  expect(failure.category).toBe('VALIDATION');
  expect(failure.reasonCode).toBe(row.reasonCode);
  expect(failure).not.toHaveProperty('internalMessage');
  for (const detail of failure.details as { message: string }[]) expect(detail.message).toBe('Campo inválido.');
});
it('V-BSG-3.1 spot positive is model-local and the shared schema remains unchanged', () => {
  const raw = rawRequest(); raw.valuation.spot = 0;
  expect(ValuationInputSchema.safeParse(raw.valuation).success).toBe(true);
  expect(validatePricingRequest(raw)).toMatchObject({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
});
it('V-BSG-3.1 normalized offsets, omitted time and tolerated redundancy use derived ACT365F', () => {
  const raw = rawRequest();
  raw.valuation.valuationAt = '2025-12-31T18:00:00-06:00';
  raw.valuation.contract.expirationAt = '2026-12-31T18:00:00-06:00';
  const { timeToExpiryYears: _time, ...valuation } = raw.valuation;
  for (const input of [{ ...raw, valuation }, { ...raw, valuation: { ...valuation, timeToExpiryYears: 1 + .5 / 31_536_000 } }]) {
    const validated = validatePricingRequest(input);
    if ('category' in validated) throw new Error(validated.reasonCode);
    expect(validated.valuation.timeToExpiryYears).toBe(1);
    expect(validated.valuation.valuationAt).toBe('2026-01-01T00:00:00.000Z');
  }
});
it('V-BSG-3.1 negative rates and both exact boundaries stay valid', () => {
  for (const p of [{ ...base, r: -.01, q: .02 }, { ...base, T: 0 }, { ...base, sigma: 0 }])
    expect(validatePricingRequest(requestFor(p))).not.toHaveProperty('category');
});
