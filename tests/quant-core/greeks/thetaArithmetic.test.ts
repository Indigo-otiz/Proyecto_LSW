import { expect, it } from 'vitest';
import { ThetaArithmetic, jointTheta } from '../../../projects/packages/quant-core/src/greeks/thetaArithmetic.js';

it('V-BSG-10.2 rescues products with intermediate underflow and overflow', () => {
  const a = new ThetaArithmetic(192);
  expect(a.number(a.mul(a.mul(a.from(1e-300), a.from(1e-300)), a.from(1e300)))).toBe(1e-300);
  expect(a.number(a.div(a.mul(a.from(1e300), a.from(1e300)), a.from(1e300)))).toBe(1e300);
});
it('V-BSG-10.2 keeps small terms after cancellation above the double range', () => {
  const a = new ThetaArithmetic(192);
  const huge = a.mul(a.from(1e300), a.from(1e300));
  expect(a.number(a.add(a.sub(huge, huge), a.from(1)))).toBe(1);
});
it('V-BSG-10.2 exact finite-factor cancellation preserves the residue without refinement', () => {
  const precisions: number[] = [];
  const result = jointTheta(a => {
    precisions.push(a.bits);
    return a.sum(a.add(a.from(1), a.from(2 ** -160)), a.from(-1));
  });
  expect(result).toBe(2 ** -160);
  expect(precisions).toEqual([192]);
});
it('V-BSG-10.2 rounds once at the subnormal midpoint with ties to even', () => {
  const a = new ThetaArithmetic(192), tiny = a.from(Number.MIN_VALUE), two = a.from(2);
  expect(Object.is(a.number(a.div(tiny, two)), 0)).toBe(true);
  expect(a.number(a.div(a.mul(tiny, a.from(3)), two))).toBe(2 * Number.MIN_VALUE);
  expect(a.number(a.mul(tiny, a.from(-1)))).toBe(-Number.MIN_VALUE);
  expect(Object.is(a.number(a.div(a.neg(tiny), two)), 0)).toBe(true);
});
it('V-BSG-10.2 detects final overflow after the daily scale, retaining finite rescues', () => {
  const a = new ThetaArithmetic(192);
  const large = a.mul(a.from(Number.MAX_VALUE), a.from(2));
  expect(a.number(large)).toBe(Infinity);
  expect(a.number(a.div(large, a.from(365)))).toBe(Number.MAX_VALUE * (2 / 365));
});
