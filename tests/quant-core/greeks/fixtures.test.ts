import { it, expect } from 'vitest';
import { greekReferences, metricNames, requestFor, rescued, units, propertyGrid } from './fixtures.js';
import { isClose, toleranceFor, rescuedTolerance } from './assertions.js';
import { GREEK_UNITS } from '@sixseven/contracts/quant';

it('V-BSG-1.1 transfers nine independent Call/Put pairs and exact public units', () => {
  expect(greekReferences).toHaveLength(18);
  expect(new Set(greekReferences.map(x => x.id)).size).toBe(9);
  expect(units).toEqual(GREEK_UNITS);
  for (const row of greekReferences) {
    expect(greekReferences.filter(x => x.id === row.id).map(x => x.type).sort()).toEqual(['CALL', 'PUT']);
    expect(Object.keys(row.expected)).toEqual([...metricNames]);
    expect(requestFor(row, row.type).valuation.timeToExpiryYears).toBe(row.T);
    for (const key of metricNames) expect(Number.isFinite(row.expected[key])).toBe(true);
  }
});
it('V-BSG-1.1 approved relative budgets reject artificial zeros in preserved tails', () => {
  for (const row of greekReferences.filter(x => x.id === 'G-DEEP')) for (const key of metricNames)
    expect(isClose(0, row.expected[key], toleranceFor(row.id, row.type, key))).toBe(false);
  expect(isClose(0, rescued[0].gamma, rescuedTolerance)).toBe(false);
  for (const value of [rescued[1].theta, rescued[1].vega, rescued[1].rhoCall])
    expect(isClose(0, value, rescuedTolerance)).toBe(false);
});
it('V-BSG-1.1 grid horizons derive from explicit dates and contain 120 pairs', () => {
  expect(propertyGrid.spots.length * propertyGrid.rates.length * propertyGrid.yields.length
    * propertyGrid.sigmas.length * propertyGrid.times.length).toBe(120);
  expect(requestFor({ ...greekReferences[0], T: 1 / 365 }).valuation.timeToExpiryYears).toBe(1 / 365);
  expect(requestFor({ ...greekReferences[0], T: 0 }).valuation.timeToExpiryYears).toBe(0);
});
