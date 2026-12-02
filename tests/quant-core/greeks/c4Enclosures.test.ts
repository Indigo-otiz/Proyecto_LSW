import { expect, it, vi } from 'vitest';
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/index.js';
import { regularThetaEnclosure, forwardTieThetaEnclosure } from '../../../projects/packages/quant-core/src/greeks/theta.js';
import { ThetaArithmetic, THETA_PRECISIONS, jointTheta } from '../../../projects/packages/quant-core/src/greeks/thetaArithmetic.js';
import { c4EnclosureReferences, c4TieEnclosureReferences } from './c4EnclosureFixtures.js';
import { expectEncloses } from './enclosureAssertions.js';
import { rawRequest, requestFor } from './fixtures.js';
import { computed } from './assertions.js';

it.each(c4TieEnclosureReferences)('V-BSG-12.4 $id $type certifies the operational tie formula', row => {
  const raw = rawRequest(row, row.type), request = PricingRequestSchema.parse(raw);
  const a = new ThetaArithmetic(192), enclosed = forwardTieThetaEnclosure(a, request.valuation);
  expectEncloses(enclosed, row.reference, row.id + '/tie');
  const payload = computed(calculateEuropeanOptionGreeks(request));
  expect(payload.thetaPerDay).toEqual({ availability: 'AVAILABLE', value: row.theta, reason: null });
  for (const key of ['delta', 'gamma', 'rhoPerPercentagePoint'] as const)
    expect(payload[key]).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_APPLICABLE' } });
});

it.each(c4EnclosureReferences)('V-BSG-12.2/12.3/12.6 $id $type encloses independent components', row => {
  const raw = rawRequest(row, row.type);
  raw.valuation.contract.expirationAt = new Date(Date.parse(raw.valuation.valuationAt) + row.T * 31_536_000_000).toISOString();
  const v = PricingRequestSchema.parse(raw).valuation, a = new ThetaArithmetic(192);
  const model = regularThetaEnclosure(a, v), N1 = a.cdf(model.d1), N2 = a.cdf(model.d2), phi = a.pdf(model.d1);
  const carry = row.type === 'CALL'
    ? a.sub(a.mul(model.qA, N1), a.mul(model.rB, N2))
    : a.sub(a.mul(model.rB, a.cdf(a.neg(model.d2))), a.mul(model.qA, a.cdf(a.neg(model.d1))));
  const diffusion = a.div(a.mul(a.mul(model.A, phi), model.W), a.mul(a.from(2), model.T));
  const values = { M: model.M, W: model.W, squaredWidth: model.squaredWidth, d1: model.d1, d2: model.d2,
    N1, N2, phi, carry, diffusion, annual: model.annual, daily: model.daily };
  for (const key of Object.keys(values) as (keyof typeof values)[])
    expectEncloses(values[key], row.references[key], row.id + '/' + row.type + '/' + key);
});

it('V-BSG-12.5 retains a real upper bound for extreme exp instead of an exact zero', () => {
  const a = new ThetaArithmetic(192), result = a.exp(a.from(-20000));
  expect(result.lower.n).toBe(0n);
  expect(result.upper.n).toBeGreaterThan(0n);
  expect(a.number(result)).toBe(0); // final underflow is proven, not an exact exp value
});
it('V-BSG-12.5 a positive microscopic contribution can resolve a half-MIN tie', () => {
  const result = jointTheta(a => a.add(a.div(a.from(Number.MIN_VALUE), a.from(2)), a.exp(a.from(-800))));
  expect(result).toBe(Number.MIN_VALUE);
});
it('V-BSG-12.6 public certification exhaustion affects only Theta in six stages', () => {
  const request = requestFor({ S: 100, K: 100, T: 1, sigma: .2, r: .02, q: .02 });
  const beforeOutcome = calculateEuropeanOptionGreeks(request);
  const before = computed(beforeOutcome), stages: number[] = [];
  const spy = vi.spyOn(ThetaArithmetic.prototype, 'localNormalFactor').mockImplementation(function (this: ThetaArithmetic) {
    stages.push(this.bits);
    // F's real value is in [0,2]; retain that deliberately nonrefinable bound.
    return { lower: this.from(0).lower, upper: this.from(2).upper };
  });
  try {
    const afterOutcome = calculateEuropeanOptionGreeks(request);
    const after = computed(afterOutcome);
    if ('category' in beforeOutcome || 'category' in afterOutcome) throw new Error('Unexpected global failure');
    expect(afterOutcome.context).toEqual(beforeOutcome.context);
    expect(after.thetaPerDay).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } });
    for (const key of ['delta', 'gamma', 'vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const)
      expect(after[key]).toEqual(before[key]);
    expect(after.units).toEqual(before.units);
    expect(stages).toEqual([...THETA_PRECISIONS]);
  } finally { spy.mockRestore(); }
});
