import { describe, it, expect } from 'vitest';
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { pricingReferences, rangeReferences, requestFor, rawRequest, cdfBoundaries, cdfReferences, invalidRequests, roundingEpsilon } from './fixtures.js';
import { regularTolerance, deepCallTolerance, isClose, toleranceFor, propertyTolerance, monotonicTolerance, continuityTolerance } from './assertions.js';

describe('approved fixtures before the algorithm', () => {
  it('V-BSP-1.1 normalizes every fixed request using the existing schema', () => {
    for (const fixture of [...pricingReferences, ...rangeReferences]) {
      for (const type of 'types' in fixture ? fixture.types : ['CALL', 'PUT'] as const) {
        const request = requestFor(fixture, type);
        expect(request.valuation.timeToExpiryYears).toBe(fixture.T);
        expect(request.valuation.contract.currency).toBe('USD');
        expect(request.valuation.contract.multiplier).toBe(10);
      }
    }
    const { timeToExpiryYears: _derived, ...valuation } = rawRequest().valuation;
    expect(PricingRequestSchema.parse({ ...rawRequest(), valuation }).valuation.timeToExpiryYears).toBe(1);
    expect(invalidRequests.filter(x => x.id.startsWith('I-NONFINITE'))).toHaveLength(21);
  });
  it('V-BSP-1.2 separates absolute and relative budgets without widening them', () => {
    const expected = pricingReferences[0].call;
    const budget = toleranceFor(expected, regularTolerance.abs, regularTolerance.rel);
    expect(isClose(expected + budget / 2, expected, regularTolerance.abs, regularTolerance.rel)).toBe(true);
    expect(isClose(expected + 2 * budget, expected, regularTolerance.abs, regularTolerance.rel)).toBe(false);
    const deep = pricingReferences.find(x => x.id === 'Call de cola profunda')!;
    expect(isClose(0, deep.call, deepCallTolerance.abs, deepCallTolerance.rel)).toBe(false);
    for (const reference of cdfReferences.filter(x => x.rel > 0))
      expect(isClose(0, reference.expected, reference.abs, reference.rel)).toBe(false);
    expect(isClose(NaN, expected, regularTolerance.abs, regularTolerance.rel)).toBe(false);
    expect(roundingEpsilon).toBeLessThan(propertyTolerance(100, 100));
    expect(monotonicTolerance(0, 0, 100, 120, 100)).toBe(propertyTolerance(120, 100));
  });
  it('V-BSP-1.2 compares CDF variation with Delta_ref, not zero', () => {
    for (const boundary of cdfBoundaries) {
      const budget = continuityTolerance(boundary);
      expect(Math.abs((boundary.points[2] - boundary.points[0]) - boundary.deltaRef)).toBeLessThanOrEqual(budget);
      if (boundary.id !== 'N-B2') expect(Math.abs(0 - boundary.deltaRef)).toBeGreaterThan(budget);
      if (boundary.rel > 0) for (const expected of boundary.points)
        expect(isClose(0, expected, boundary.abs, boundary.rel)).toBe(false);
    }
  });
});
