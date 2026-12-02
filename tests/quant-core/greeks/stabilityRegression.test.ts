import { expect, it } from 'vitest';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/index.js';
import { metricNames, requestFor } from './fixtures.js';
import { computed, metricValue, expectClose, rescuedTolerance, isClose } from './assertions.js';
import { regularStability, deterministicStability, neighbor } from './stabilityFixtures.js';

const regularCases = regularStability.flatMap(row => metricNames.map(key => ({ ...row, key })));
it.each(regularCases)('V-BSG-9.1/9.2 $id $type $key preserves regular moneyness', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  const actual = metricValue(payload, row.key);
  expectClose(actual, row.expected[row.key], rescuedTolerance);
  expect(actual).not.toBe(0);
});

const deterministicCases = deterministicStability.flatMap(row => (['CALL', 'PUT'] as const).map(type => ({ ...row, activeType: row.type, type })));
it.each(deterministicCases)('V-BSG-9.1/9.3 $id $type preserves deterministic carry difference', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  const theta = metricValue(payload, 'thetaPerDay');
  if (row.type !== row.activeType) {
    expect(Object.is(theta, 0)).toBe(true);
  } else if (row.id === 'W1-TINY-RESULT') {
    // Decimal result rounded once to its binary64 literal, no absolute band hiding zero.
    expect(theta).toBe(row.theta);
    expect(theta).not.toBe(0);
  } else {
    expectClose(theta, row.theta, rescuedTolerance);
    expect(theta).not.toBe(0);
  }
  for (const key of metricNames) expect(payload[key].availability).toBe('AVAILABLE');
});

it.each(['CALL', 'PUT'] as const)('V-BSG-9.3 exact large tie retains directional table %s', type => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor({ S: 1e300, K: 1e300, T: 1, r: .02, q: .02, sigma: 0 }, type)));
  expect(Object.is(metricValue(payload, 'thetaPerDay'), 0)).toBe(true);
  for (const key of ['delta', 'gamma', 'rhoPerPercentagePoint'] as const)
    expect(payload[key]).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_APPLICABLE' } });
});

it('V-BSG-9.1 fixed neighbors are immediate binary64 values, including colliding logs', () => {
  expect(neighbor(100, 1)).toBe(100 + 2 ** -46);
  expect(neighbor(100, -1)).toBe(100 - 2 ** -46);
  expect(Math.log(neighbor(100, 1))).toBe(Math.log(100));
  expect(Math.log(neighbor(1e300, 1))).toBe(Math.log(1e300));
});

it('V-BSG-9.1 independent oracle rejects ATM substitution and false zero', () => {
  expect(isClose(.5, regularStability[0].expected.delta, rescuedTolerance)).toBe(false);
  for (const row of regularStability)
    for (const key of metricNames) expect(isClose(0, row.expected[key], rescuedTolerance)).toBe(false);
  for (const row of deterministicStability) expect(isClose(0, row.theta, rescuedTolerance)).toBe(false);
});
