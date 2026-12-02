import { it, expect } from 'vitest';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { PricingRequestSchema, ValuationInputSchema } from '@sixseven/contracts/quant';
import { validatePricingRequest } from '../../projects/packages/quant-core/src/pricing/validation.js';
import { invalidRequests, rawRequest, pricingReferences, requestFor } from './fixtures.js';

it.each(invalidRequests)('V-BSP-3.1 rejects fixed input $id', ({ input, reasonCode }) => {
  const failure = DomainFailureSchema.parse(validatePricingRequest(input));
  expect(failure.category).toBe('VALIDATION');
  expect(failure.reasonCode).toBe(reasonCode);
  expect('context' in failure).toBe(false);
  for (const item of failure.details as { path: unknown[]; code: string; message: string }[]) {
    expect(item.message).toBe('Campo inválido.');
    expect(['INVALID_TYPE', 'INVALID_VALUE', 'UNRECOGNIZED_FIELD', 'INVALID_STRUCTURE']).toContain(item.code);
    expect(item.path.every(x => typeof x === 'string' || typeof x === 'number')).toBe(true);
  }
  expect(JSON.stringify(failure)).not.toContain('stack');
});
it('V-BSP-3.1 zero spot restriction stays local to the model', () => {
  const input = rawRequest(); input.valuation.spot = 0;
  expect(ValuationInputSchema.safeParse(input.valuation).success).toBe(true);
  expect(DomainFailureSchema.parse(validatePricingRequest(input)).reasonCode).toBe('INVALID_INPUT');
});
it('V-BSP-3.1 zero volatility, expiry and negative risk-free rate remain valid', () => {
  for (const fixture of pricingReferences.filter(x => x.sigma === 0 || x.T === 0 || x.r < 0)) {
    const input = requestFor(fixture);
    const outcome = validatePricingRequest(input);
    expect('category' in outcome).toBe(false);
    if ('category' in outcome) throw new Error(outcome.reasonCode);
    expect(outcome).toEqual(input);
  }
});
it('V-BSP-3.1 derives time from dates and preserves the existing one-second tolerance', () => {
  const input = rawRequest();
  for (const seconds of [-1, 1]) {
    const outcome = validatePricingRequest({ ...input, valuation: { ...input.valuation, timeToExpiryYears: 1 + seconds / 31_536_000 } });
    if ('category' in outcome) throw new Error(outcome.reasonCode);
    expect(outcome.valuation.timeToExpiryYears).toBe(1);
  }
  const { timeToExpiryYears: _derived, ...valuation } = input.valuation;
  const output = PricingRequestSchema.parse({ ...input, valuation });
  expect(output.valuation.timeToExpiryYears).toBe(1);
  expect(output.valuation.valuationAt).toBe('2026-01-01T00:00:00.000Z');
});
