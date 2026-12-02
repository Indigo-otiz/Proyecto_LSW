import { expect, it } from 'vitest';
import { ThetaArithmetic, jointTheta, THETA_PRECISIONS, MAX_THETA_PRECISION, type Binary } from '../../../projects/packages/quant-core/src/greeks/thetaArithmetic.js';
import { normalizeGreeks } from '../../../projects/packages/quant-core/src/greeks/numericPolicy.js';
import { requestFor, greekReferences } from './fixtures.js';
import { computed, metricValue } from './assertions.js';

function trace(evaluate: (a: ThetaArithmetic) => Binary) {
  const precisions: number[] = [];
  const value = jointTheta(a => { precisions.push(a.bits); return evaluate(a); });
  return { value, precisions };
}
it('V-BSG-11.2/11.4 1-1 is algebraic +0 in one evaluation', () => {
  const result = trace(a => a.sum(a.from(1), a.from(-1)));
  expect(Object.is(result.value, 0)).toBe(true);
  expect(result.precisions).toEqual([192]);
});
it('V-BSG-11.4 shared huge opposite magnitudes cancel before conversion', () => {
  const result = trace(a => { const x = a.mul(a.from(Number.MAX_VALUE), a.from(Number.MAX_VALUE)); return a.sum(x, a.neg(x)); });
  expect(Object.is(result.value, 0)).toBe(true);
  expect(result.precisions).toEqual([192]);
});
it('V-BSG-11.4 exp(1)-exp(1) retains expression identity and terminates', () => {
  const result = trace(a => a.sub(a.exp(a.from(1)), a.exp(a.from(1))));
  expect(Object.is(result.value, 0)).toBe(true);
  expect(result.precisions).toEqual([192]);
});
it('V-BSG-11.4 matching approximate endpoints alone do not establish exact zero', () => {
  const result = trace(a => {
    const x = a.exp(a.from(1)), independent = { lower: x.lower, upper: x.upper };
    return a.sub(x, independent);
  });
  expect(Object.is(result.value, 0)).toBe(true); // final enclosure proves rounding, not identity
  expect(result.precisions.length).toBeGreaterThan(1);
  expect(result.precisions.length).toBeLessThanOrEqual(THETA_PRECISIONS.length);
});
it('V-BSG-11.4 near-equal distinct expressions preserve a nonzero residual', () => {
  // Independent Decimal exp(1)-exact binary64 Math.E, rounded once.
  const result = trace(a => a.sub(a.exp(a.from(1)), a.from(Math.E)));
  expect(result.value).toBe(1.4456468917292502e-16);
  expect(result.value).toBeGreaterThan(0);
});
it('V-BSG-11.4 deep but exact finite-factor residue is never truncated', () => {
  const result = trace(a => {
    const huge = a.mul(a.from(Number.MAX_VALUE), a.from(Number.MAX_VALUE));
    return a.sub(a.add(huge, a.from(Number.MIN_VALUE)), huge);
  });
  expect(result.value).toBe(Number.MIN_VALUE);
  expect(result.precisions).toEqual([192]);
});
it('V-BSG-11.4 maximum stage resolves an independently proven final zero', () => {
  const result = trace(a => {
    // exp(1)^2=exp(2), different expressions. Scaling by two finite MAX factors
    // makes lower stages unable to prove final rounding, within the Theta bound.
    const e = a.exp(a.from(1));
    const residue = a.sub(a.mul(e, e), a.exp(a.from(2)));
    return a.mul(residue, a.mul(a.from(Number.MAX_VALUE), a.from(Number.MAX_VALUE)));
  });
  expect(Object.is(result.value, 0)).toBe(true);
  expect(result.precisions).toEqual([...THETA_PRECISIONS]);
  expect(result.precisions.at(-1)).toBe(MAX_THETA_PRECISION);
});
it('V-BSG-11.4 a nonrefinable enclosure exhausts the finite budget honestly', () => {
  const result = trace(a => ({ lower: a.from(1).lower, upper: a.from(1 + Number.EPSILON).upper }));
  expect(Number.isNaN(result.value)).toBe(true);
  expect(result.precisions).toEqual([...THETA_PRECISIONS]);
});
it('V-BSG-11.4/11.6 budget failure affects only Theta, preserving result contract', () => {
  const unresolved = jointTheta(a => ({ lower: a.from(1).lower, upper: a.from(1 + Number.EPSILON).upper }));
  const payload = computed(normalizeGreeks(requestFor(), { ...greekReferences[0].expected, thetaPerDay: unresolved }));
  expect(payload.thetaPerDay).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } });
  for (const key of ['delta', 'gamma', 'vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const)
    expect(metricValue(payload, key)).toBe(greekReferences[0].expected[key]);
});
it.each([Infinity, NaN, 0, -1, MAX_THETA_PRECISION + 1])('V-BSG-11.4 invalid precision %s terminates by rejection', bits => {
  expect(() => new ThetaArithmetic(bits)).toThrow('Invalid Theta precision');
});
it('V-BSG-11.2/11.4 exact roots and bounded endpoint rounding remain coherent', () => {
  const a = new ThetaArithmetic(192);
  expect(a.number(a.sqrt(a.from(2.25)))).toBe(1.5);
  expect(a.number(a.sqrt(a.from(.25)))).toBe(.5);
  expect(a.number(a.sqrt(a.from(Number.MIN_VALUE)))).toBe(2 ** -537);
  expect(THETA_PRECISIONS.every(Number.isFinite)).toBe(true);
  expect(THETA_PRECISIONS.at(-1)).toBe(4096);
});
