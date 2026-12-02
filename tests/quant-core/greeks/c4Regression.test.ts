import { expect, it } from 'vitest';
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/index.js';
import { c4References } from './c4Fixtures.js';
import { rawRequest } from './fixtures.js';
import { computed, metricValue, expectClose, rescuedTolerance } from './assertions.js';

function theta(row: typeof c4References[number]): number {
  const raw = rawRequest(row, row.type);
  raw.valuation.contract.expirationAt = new Date(Date.parse(raw.valuation.valuationAt) + row.T * 31_536_000_000).toISOString();
  return metricValue(computed(calculateEuropeanOptionGreeks(PricingRequestSchema.parse(raw))), 'thetaPerDay');
}
it.each(c4References)('V-BSG-12.1/12.4 $id $type real-input Theta', row => {
  const actual = theta(row);
  expectClose(actual, row.theta, rescuedTolerance);
  expect(Math.sign(actual)).toBe(Math.sign(row.theta));
});
it.each(c4References.filter(row => row.historicalWrongSign))('V-BSG-12.1 seven wrong-sign regression $id $type', row => {
  const actual = theta(row);
  expect(actual).not.toBe(0);
  expect(Math.sign(actual)).toBe(Math.sign(row.theta));
  expectClose(actual, row.theta, rescuedTolerance);
});
