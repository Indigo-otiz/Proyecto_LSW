import { describe, it, expect } from 'vitest';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { normalCdf } from '../../projects/packages/quant-core/src/math/normalCdf.js';
import { cdfReferences, cdfBoundaries, cdfDelta, cdfExtremes } from './fixtures.js';
import { expectClose, cdfCentralTolerance, continuityTolerance } from './assertions.js';

describe('internal standard normal CDF', () => {
  it.each(cdfReferences.filter(x => x.abs > 0))('V-BSP-2.1 CDF reference at $x', reference => {
    expectClose(normalCdf(reference.x), reference.expected, reference);
  });
  it('V-BSP-2.1 origin, symmetry and range over fixed references', () => {
    expectClose(normalCdf(0), .5, cdfCentralTolerance);
    for (const { x } of cdfReferences) {
      const value = normalCdf(x);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      expectClose(normalCdf(-x), 1 - value, cdfCentralTolerance);
    }
  });
  it.each(cdfReferences.filter(x => x.rel > 0))('V-BSP-2.2 direct negative tail at $x', reference => {
    const value = normalCdf(reference.x);
    expectClose(value, reference.expected, reference);
    expect(value).toBeGreaterThan(0);
  });
  it.each(cdfBoundaries.flatMap(boundary => boundary.points.map((expected, index) => ({
    id: `${boundary.id}-${['M', 'C', 'P'][index]}`, x: boundary.center + (index - 1) * cdfDelta,
    expected, abs: boundary.abs, rel: boundary.rel,
  }))))('V-BSP-2.2 independent boundary reference $id', reference => {
    expectClose(normalCdf(reference.x), reference.expected, reference);
  });
  it.each(cdfBoundaries)('V-BSP-2.2 continuity against real variation at $id', boundary => {
    const observed = normalCdf(boundary.center + cdfDelta) - normalCdf(boundary.center - cdfDelta);
    expect(Math.abs(observed - boundary.deltaRef)).toBeLessThanOrEqual(continuityTolerance(boundary));
  });
  it.each(cdfExtremes)('V-BSP-2.2 extreme $x has its distribution limit', reference => {
    expectClose(normalCdf(reference.x), reference.expected, cdfCentralTolerance);
  });
  it('V-BSP-2.2 NaN is an internal precondition failure, never a numeric CDF', () => {
    let failure: unknown;
    try { normalCdf(NaN); } catch (error) { failure = error; }
    expect(DomainFailureSchema.parse(failure)).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
  });
});
