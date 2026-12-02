import { expect, it } from 'vitest';
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/index.js';
import { rawRequest } from './fixtures.js';
import { computed, metricValue, expectClose, rescuedTolerance } from './assertions.js';
import { thetaStability } from './thetaStabilityFixtures.js';

it.each(thetaStability)('V-BSG-10.1/10.3/10.4 $id $type preserves joint Theta', row => {
  const raw = rawRequest(row, row.type);
  // This family also uses the minimum date resolution (one millisecond).
  // Construct dates only; expected financial values remain static independent literals.
  raw.valuation.contract.expirationAt = new Date(Date.parse(raw.valuation.valuationAt) + row.T * 31_536_000_000).toISOString();
  const request = PricingRequestSchema.parse(raw);
  expect(request.valuation.timeToExpiryYears).toBe(row.T);
  const payload = computed(calculateEuropeanOptionGreeks(request));
  const metric = payload.thetaPerDay;
  if (!Number.isFinite(row.theta)) {
    expect(metric).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } });
    for (const key of ['delta', 'gamma', 'vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const)
      expect(payload[key].availability).toBe('AVAILABLE');
    return;
  }
  const actual = metricValue(payload, 'thetaPerDay');
  if (row.subnormal || row.theta === 0) expect(Object.is(actual, row.theta === 0 ? 0 : row.theta)).toBe(true);
  else {
    expectClose(actual, row.theta, rescuedTolerance);
    expect(Math.sign(actual)).toBe(Math.sign(row.theta));
    expect(actual).not.toBe(0);
  }
});

it('V-BSG-10.1 independent family exercises sign changes, subnormals and individual overflow', () => {
  expect(thetaStability.some(x => x.theta > 0 && Number.isFinite(x.theta))).toBe(true);
  expect(thetaStability.some(x => x.theta < 0 && Number.isFinite(x.theta))).toBe(true);
  expect(thetaStability.some(x => x.subnormal)).toBe(true);
  expect(thetaStability.filter(x => !Number.isFinite(x.theta))).toHaveLength(3);
  expect(thetaStability.some(x => x.r !== x.q && x.sigma > 0)).toBe(true);
  expect(thetaStability.some(x => x.id.includes('SECOND'))).toBe(true);
  expect(thetaStability.some(x => x.theta === 0 && x.r === 0 && x.q === 0)).toBe(true);
});
