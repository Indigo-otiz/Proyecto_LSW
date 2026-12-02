import { expect } from 'vitest';
import type { Binary } from '../../../projects/packages/quant-core/src/greeks/thetaArithmetic.js';

type Reference = { readonly decimal: string } | { readonly numerator: string; readonly denominator: string };
function rational(reference: Reference) {
  if ('numerator' in reference) return { n: BigInt(reference.numerator), d: BigInt(reference.denominator) };
  const [coefficient, exponent = '0'] = reference.decimal.toLowerCase().split('e');
  const [whole, fraction = ''] = coefficient!.split('.');
  const n = BigInt(whole! + fraction), shift = Number(exponent) - fraction.length;
  return shift >= 0 ? { n: n * 10n ** BigInt(shift), d: 1n } : { n, d: 10n ** BigInt(-shift) };
}
/** Independent exact cross-products; no production comparisons or normal math. */
export function expectEncloses(value: Binary, reference: Reference, label: string): void {
  const r = rational(reference);
  const compare = (x: Binary['lower']) => {
    let left = x.n * r.d, right = r.n;
    if (x.e >= 0) left <<= BigInt(x.e); else right <<= BigInt(-x.e);
    return left > right ? 1 : left < right ? -1 : 0;
  };
  expect(compare(value.lower), label + ' lower <= independent real reference').toBeLessThanOrEqual(0);
  expect(compare(value.upper), label + ' upper >= independent real reference').toBeGreaterThanOrEqual(0);
}
