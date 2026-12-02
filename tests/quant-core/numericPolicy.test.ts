import { it, expect, vi, afterEach } from 'vitest';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { PricingResultSchema } from '@sixseven/contracts/quant';
import { normalizePrice } from '../../projects/packages/quant-core/src/pricing/numericPolicy.js';
import { priceEuropeanOption } from '../../projects/packages/quant-core/src/pricing/priceEuropeanOption.js';
import * as mathematics from '../../projects/packages/quant-core/src/pricing/blackScholes.js';
import * as normal from '../../projects/packages/quant-core/src/math/normalCdf.js';
import { requestFor, rangeReferences, policyReferences, unexpectedPrivateText } from './fixtures.js';
import { computed, expectClose } from './assertions.js';
afterEach(() => vi.restoreAllMocks());

it.each(policyReferences)('V-BSP-6.3 fixed synthetic policy $id', reference => {
  const outcome = normalizePrice(requestFor(), reference.p, 100, 100);
  if ('reasonCode' in reference) {
    expect(DomainFailureSchema.parse(outcome)).toEqual({ category: 'INTERNAL', reasonCode: reference.reasonCode });
  } else {
    const result = PricingResultSchema.parse(outcome);
    expect(result.result.availability).toBe(reference.availability);
    if (result.result.availability === 'AVAILABLE' && 'expected' in reference) {
      // Policy preserves the supplied bit pattern or explicitly returns +0;
      // this checks representation/retention, not equality to a math oracle.
      expect(Object.is(result.result.value.pricePerUnit, reference.expected)).toBe(true);
      expect(result.result.value.warnings).toEqual(reference.warnings);
    } else if (result.result.availability === 'UNAVAILABLE') {
      expect(result.result.value).toBeNull(); expect(result.result.reason).toEqual({ code: 'INVALID_DATA', message: 'Resultado fuera del rango numérico representable.' });
    }
  }
});

it.each(rangeReferences.flatMap(fixture => fixture.types.map(type => ({ fixture, type }))))
  ('V-BSP-6.3 integrated range or underflow $fixture.id $type', ({ fixture, type }) => {
    const outcome = priceEuropeanOption(requestFor(fixture, type));
    const result = PricingResultSchema.parse(outcome);
    expect(result.result.availability).toBe(fixture.availability);
    expect(result.context.calculationProvenance).toEqual({ kind: 'ALGORITHM', algorithmId: 'BLACK_SCHOLES_MERTON', algorithmVersion: '1.0.0' });
    if (result.result.availability === 'AVAILABLE') {
      if (!('call' in fixture)) throw new Error('Missing fixed expected price');
      const expected = type === 'CALL' ? fixture.call : 'put' in fixture ? fixture.put : 0;
      expectClose(result.result.value.pricePerUnit, expected);
      expect(result.result.value.warnings).toEqual([]);
      if (expected === 0) expect(Object.is(result.result.value.pricePerUnit, 0)).toBe(true);
    } else {
      expect(result.result.reason.code).toBe('INVALID_DATA'); expect(result.result.value).toBeNull();
    }
  });
it('V-BSP-6.3 expiry does not evaluate exponential discounts', () => {
  const fixture = rangeReferences.find(x => x.id === 'P-EXP-EXTREME')!;
  const request = requestFor(fixture);
  const exp = vi.spyOn(Math, 'exp');
  expectClose(computed(priceEuropeanOption(request)).pricePerUnit, fixture.call);
  expect(exp).not.toHaveBeenCalled();
});
it('V-BSP-6.3 unexpected exception becomes sanitized INTERNAL', () => {
  vi.spyOn(mathematics, 'generalCallPrice').mockImplementationOnce(() => { throw new Error(unexpectedPrivateText); });
  const result = priceEuropeanOption(requestFor());
  expect(DomainFailureSchema.parse(result)).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
  expect(JSON.stringify(result)).not.toContain(unexpectedPrivateText); expect(JSON.stringify(result)).not.toContain('stack');
});
it.each([NaN, Infinity, -Infinity])('V-BSP-6.3 nonfinite CDF arithmetic %s stays unavailable', value => {
  vi.spyOn(normal, 'normalCdf').mockReturnValue(value);
  const result = PricingResultSchema.parse(priceEuropeanOption(requestFor()));
  expect(result.result).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA', message: 'Resultado fuera del rango numérico representable.' } });
});
it('V-BSP-6.3 internal CDF invariant remains a classified internal failure', () => {
  vi.spyOn(normal, 'normalCdf').mockImplementationOnce(() => { throw { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED', internalMessage: unexpectedPrivateText }; });
  const outcome = priceEuropeanOption(requestFor());
  expect(DomainFailureSchema.parse(outcome)).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
});
