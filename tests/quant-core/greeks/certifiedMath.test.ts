import { expect, it } from 'vitest';
import { ThetaArithmetic, THETA_PRECISIONS } from '../../../projects/packages/quant-core/src/greeks/thetaArithmetic.js';
import { certifiedMathReferences } from './certifiedMathFixtures.js';
import { expectEncloses } from './enclosureAssertions.js';

const cases = THETA_PRECISIONS.flatMap(bits => certifiedMathReferences.map(reference => ({ bits, ...reference })));
it.each(cases)('V-BSG-12.2/12.3 $operation($input) at $bits bits contains independent reference', row => {
  const a = new ThetaArithmetic(row.bits), x = a.from(row.input);
  const value = row.operation === 'logRatio' ? a.logRatio(x, a.from(row.denominator))
    : row.operation === 'log' ? a.log(x) : row.operation === 'cdf' ? a.cdf(x) : row.operation === 'pdf' ? a.pdf(x) : a.exp(x);
  expectEncloses(value, row.reference, row.operation + '/' + row.input + '/' + row.bits);
});
it('V-BSG-12.3 interval argument and normal endpoint uncertainty are both retained', () => {
  const a = new ThetaArithmetic(192), lo = a.from(4), hi = a.from(4.000000000000001);
  const enclosure = a.cdf({ lower: lo.lower, upper: hi.upper });
  for (const row of certifiedMathReferences.filter(x => x.operation === 'cdf' && (x.input === 4 || x.input === 4.000000000000001)))
    expectEncloses(enclosure, row.reference, 'normal interval argument');
  expect(enclosure.lower.n).not.toBe(enclosure.upper.n);
});
