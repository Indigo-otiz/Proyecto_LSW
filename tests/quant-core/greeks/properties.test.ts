import { it, expect } from 'vitest';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js';
import { propertyGrid, requestFor, metricNames } from './fixtures.js';
import { computed, metricValue, expectProperty } from './assertions.js';

const cases = propertyGrid.spots.flatMap(S => propertyGrid.rates.flatMap(r => propertyGrid.yields.flatMap(q =>
  propertyGrid.sigmas.flatMap(sigma => propertyGrid.times.map(T => ({ S, K: propertyGrid.strike, r, q, sigma, T }))))));

// Final BSG-14 requires strict Rho signs for nonzero values and proven final underflow for zero.
// These assertions cover the consistent bounds/parities and independently prove
// legitimate final underflow. They never fabricate a minimum positive Rho.
it.each(cases)('V-BSG-7.1 parity and direct bounds S=$S r=$r q=$q sigma=$sigma T=$T', p => {
  const call = computed(calculateEuropeanOptionGreeks(requestFor(p, 'CALL')));
  const put = computed(calculateEuropeanOptionGreeks(requestFor(p, 'PUT')));
  for (const key of metricNames) {
    expect(Number.isFinite(metricValue(call, key))).toBe(true);
    expect(Number.isFinite(metricValue(put, key))).toBe(true);
  }
  const E = Math.exp(-p.q * p.T), A = p.S * E, B = p.K * Math.exp(-p.r * p.T);
  const c = (key: typeof metricNames[number]) => metricValue(call, key);
  const u = (key: typeof metricNames[number]) => metricValue(put, key);
  expectProperty(c('delta') - u('delta'), E);
  expectProperty(c('gamma'), u('gamma'));
  expectProperty(c('vegaPerPercentagePoint'), u('vegaPerPercentagePoint'));
  expectProperty(365 * (c('thetaPerDay') - u('thetaPerDay')), p.q * A - p.r * B);
  expectProperty(c('rhoPerPercentagePoint') - u('rhoPerPercentagePoint'), .01 * p.T * B);
  // These direct bounds are stronger than the accepted property tolerance.
  expect(c('delta')).toBeGreaterThanOrEqual(0); expect(c('delta')).toBeLessThanOrEqual(E);
  expect(u('delta')).toBeGreaterThanOrEqual(-E); expect(u('delta')).toBeLessThanOrEqual(0);
  for (const payload of [call, put]) {
    expect(metricValue(payload, 'gamma')).toBeGreaterThanOrEqual(0);
    expect(metricValue(payload, 'vegaPerPercentagePoint')).toBeGreaterThanOrEqual(0);
  }
  expect(c('rhoPerPercentagePoint')).toBeGreaterThanOrEqual(0);
  expect(u('rhoPerPercentagePoint')).toBeLessThanOrEqual(0);
  // For a represented zero, prove a Gaussian Mills upper bound is already below
  // half the smallest positive double. This is not another computed-value oracle.
  const w = p.sigma * Math.sqrt(p.T);
  const d2 = (Math.log(p.S) - Math.log(p.K) + (p.r - p.q) * p.T) / w - w / 2;
  for (const [value, tailArgument, sign] of [[c('rhoPerPercentagePoint'), d2, 1], [u('rhoPerPercentagePoint'), -d2, -1]]) {
    if (value === 0) {
      expect(tailArgument!).toBeLessThan(0);
      const x = -tailArgument!;
      const logUpper = Math.log(.01 * p.T) + Math.log(p.K) - p.r * p.T
        - x * x / 2 - .5 * Math.log(2 * Math.PI) - Math.log(x);
      expect(logUpper).toBeLessThan(Math.log(Number.MIN_VALUE) - Math.LN2);
    } else expect(value! * sign!).toBeGreaterThan(0);
  }
});
