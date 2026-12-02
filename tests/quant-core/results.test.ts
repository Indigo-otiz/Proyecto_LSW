import { it, expect } from 'vitest';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { PricingRequestSchema, PricingResultSchema } from '@sixseven/contracts/quant';
import { unsupportedPricing } from '../../projects/packages/quant-core/src/pricing/results.js';
import { priceEuropeanOption } from '../../projects/packages/quant-core/src/pricing/priceEuropeanOption.js';
import { pricingReferences, rawRequest, requestFor, invalidRequests } from './fixtures.js';
import { computed, expectClose, regularTolerance, deepCallTolerance } from './assertions.js';

it('V-BSP-3.2 unsupported model preserves context with honest NONE provenance', () => {
  const request = { ...requestFor(), modelId: 'UNSUPPORTED_MODEL' };
  const result = PricingResultSchema.parse(unsupportedPricing(request));
  expect(result.result).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'UNSUPPORTED_MODEL' } });
  expect(result.context).toEqual({
    inputId: request.valuation.inputId,
    inputRef: { kind: 'OPTION_CONTRACT', id: request.valuation.contract.contractId },
    instrument: { underlyingSymbol: 'SPY' }, valuationAt: request.valuation.valuationAt,
    currency: 'USD', contractVersion: '1.0.0', calculationProvenance: { kind: 'NONE', reason: 'NOT_IMPLEMENTED' },
  });
});
it('V-BSP-3.2 AMERICAN remains inapplicable even at expiry', () => {
  const expired = pricingReferences.find(x => x.id === 'Expiración ATM y sigma cero')!;
  const input = rawRequest(expired); input.valuation.contract.exerciseStyle = 'AMERICAN';
  const request = PricingRequestSchema.parse(input);
  const result = PricingResultSchema.parse(unsupportedPricing(request));
  expect(result.result.reason?.code).toBe('NOT_APPLICABLE');
  expect(result.context.calculationProvenance).toEqual({ kind: 'NONE', reason: 'NOT_APPLICABLE' });
  const both = PricingResultSchema.parse(unsupportedPricing({ ...request, modelId: 'UNSUPPORTED_MODEL' }));
  expect(both.result.reason?.code).toBe('UNSUPPORTED_MODEL');
});
it('V-BSP-3.2 raw input becomes normalized PricingRequest without an extra DTO', () => {
  const raw = rawRequest();
  const { timeToExpiryYears: _time, ...valuation } = raw.valuation;
  const request = PricingRequestSchema.parse({ ...raw, valuation });
  expect(request.valuation.timeToExpiryYears).toBe(1);
  expect(request.valuation.valuationAt).toBe('2026-01-01T00:00:00.000Z');
  expect(unsupportedPricing(request)).toBeUndefined();
});
it.each(pricingReferences.flatMap(fixture => (['CALL', 'PUT'] as const).map(type => ({ fixture, type }))))
  ('V-BSP-6.2 computed contract and provenance $fixture.id $type', ({ fixture, type }) => {
    const request = requestFor(fixture, type);
    const outcome = priceEuropeanOption(request);
    const value = computed(outcome);
    expectClose(value.pricePerUnit, type === 'CALL' ? fixture.call : fixture.put,
      type === 'CALL' && fixture.id === 'Call de cola profunda' ? deepCallTolerance : regularTolerance);
    expect(value.assumptions).toEqual({ volatilityAnnual: fixture.sigma, riskFreeRateAnnual: fixture.r, dividendYieldAnnual: fixture.q, timeToExpiryYears: fixture.T });
    expect(value.warnings).toEqual([]);
    if ('category' in outcome) throw new Error(outcome.reasonCode);
    expect(outcome.context).toEqual({
      inputId: request.valuation.inputId, inputRef: { kind: 'OPTION_CONTRACT', id: request.valuation.contract.contractId },
      instrument: { underlyingSymbol: request.valuation.contract.underlyingSymbol }, valuationAt: request.valuation.valuationAt,
      currency: request.valuation.contract.currency, contractVersion: request.contractVersion,
      calculationProvenance: { kind: 'ALGORITHM', algorithmId: 'BLACK_SCHOLES_MERTON', algorithmVersion: '1.0.0' },
    });
  });
it.each(invalidRequests)('V-BSP-6.2 public contract rejects $id', ({ input, reasonCode }) => {
  const result = DomainFailureSchema.parse(priceEuropeanOption(input as Parameters<typeof priceEuropeanOption>[0]));
  expect(result.category).toBe('VALIDATION'); expect(result.reasonCode).toBe(reasonCode);
});
it('V-BSP-6.2 support precedes expiry and produces no executed algorithm', () => {
  const input = rawRequest(pricingReferences.find(x => x.T === 0)!);
  input.valuation.contract.exerciseStyle = 'AMERICAN';
  const request = PricingRequestSchema.parse(input);
  expect(priceEuropeanOption(request)).toEqual(unsupportedPricing(request));
  expect(priceEuropeanOption({ ...request, modelId: 'UNSUPPORTED_MODEL' })).toEqual(unsupportedPricing({ ...request, modelId: 'UNSUPPORTED_MODEL' }));
});
