import { expect, it } from 'vitest';
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/index.js';
import { regularTheta } from '../../../projects/packages/quant-core/src/greeks/theta.js';
import { c3References } from './c3Fixtures.js';
import { rawRequest } from './fixtures.js';
import { computed, metricValue, expectClose, rescuedTolerance } from './assertions.js';

it.each(c3References)('V-BSG-11.1/11.3/11.5 $id $type coherent Theta', row => {
  const raw = rawRequest(row, row.type);
  raw.valuation.contract.expirationAt = new Date(Date.parse(raw.valuation.valuationAt) + row.T * 31_536_000_000).toISOString();
  const request = PricingRequestSchema.parse(raw);
  let actual: number;
  if (row.privateTime) {
    // Public T cannot vary by a fraction of a millisecond. Probe only the
    // private math helper; do not change the public normalization contract.
    const v = { ...request.valuation, timeToExpiryYears: row.T };
    actual = regularTheta(v);
  } else {
    expect(request.valuation.timeToExpiryYears).toBe(row.T);
    actual = metricValue(computed(calculateEuropeanOptionGreeks(request)), 'thetaPerDay');
  }
  if (row.subnormal || row.theta === 0) expect(Object.is(actual, row.theta === 0 ? 0 : row.theta)).toBe(true);
  else {
    expectClose(actual, row.theta, rescuedTolerance);
    expect(Math.sign(actual)).toBe(Math.sign(row.theta));
    expect(actual).not.toBe(0);
  }
});
