import { it, expect, vi, afterEach } from 'vitest';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js';
import { forwardClassification, classifyLogMoneyness } from '../../../projects/packages/quant-core/src/greeks/boundaries.js';
import { base, requestFor, metricNames, zeroCall, zeroPut, zeroCallExpected, zeroPutExpected, ties, classificationReferences, greekReferences } from './fixtures.js';
import { computed, metricValue, expectClose, toleranceFor } from './assertions.js';

afterEach(() => vi.restoreAllMocks());
const expiryCases = [80, 100, 120].flatMap(S => [0, .20].flatMap(sigma => (['CALL', 'PUT'] as const).map(type => ({ S, sigma, type }))));
it.each(expiryCases)('V-BSG-5.1 expiry S=$S sigma=$sigma $type', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor({ ...base, S: row.S, T: 0, sigma: row.sigma }, row.type)));
  if (row.S === 100) {
    for (const key of ['delta', 'gamma'] as const)
      expect(payload[key]).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE' } });
  } else {
    const delta = row.type === 'CALL' ? row.S > 100 ? 1 : 0 : row.S < 100 ? -1 : 0;
    expect(metricValue(payload, 'delta')).toBe(delta);
    expect(Object.is(metricValue(payload, 'gamma'), 0)).toBe(true);
  }
  expect(payload.thetaPerDay).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE', message: 'Avance temporal fuera del dominio de valuación.' } });
  for (const key of ['vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const)
    expect(Object.is(metricValue(payload, key), 0)).toBe(true);
});
it('V-BSG-5.1 expiry precedes discounts even with extreme rates and sigma zero', () => {
  const exp = vi.spyOn(Math, 'exp');
  const payload = computed(calculateEuropeanOptionGreeks(requestFor({ ...base, S: 120, T: 0, sigma: 0, r: -1000 })));
  expect(metricValue(payload, 'delta')).toBe(1);
  expect(exp).not.toHaveBeenCalled();
});
const zeroCases = [
  { ...zeroCall, id: 'Z-CALL', active: 'CALL', expected: zeroCallExpected },
  { ...zeroPut, id: 'Z-PUT', active: 'PUT', expected: zeroPutExpected },
].flatMap(row => (['CALL', 'PUT'] as const).map(type => ({ ...row, type })));
it.each(zeroCases)('V-BSG-5.2 deterministic $id $type', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  for (const key of metricNames) expectClose(metricValue(payload, key), row.type === row.active ? row.expected[key] : 0);
});
it.each(ties.flatMap(row => (['CALL', 'PUT'] as const).map(type => ({ ...row, type }))))('V-BSG-5.3 exact tie $id $type', row => {
  const request = requestFor(row, row.type);
  expect(forwardClassification(request.valuation)).toBe(0);
  const payload = computed(calculateEuropeanOptionGreeks(request));
  for (const key of ['delta', 'gamma', 'rhoPerPercentagePoint'] as const)
    expect(payload[key]).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE', message: 'Derivada clásica no definida en esta frontera.' } });
  expectClose(metricValue(payload, 'thetaPerDay'), row.type === 'CALL' ? row.callTheta : row.putTheta);
  if ('vega' in row) expectClose(metricValue(payload, 'vegaPerPercentagePoint'), row.vega);
  else expect(metricValue(payload, 'vegaPerPercentagePoint')).toBeGreaterThan(0);
});
it.each(greekReferences.filter(x => ['G-SMALL-SIGMA', 'G-SECOND'].includes(x.id)))('V-BSG-5.4 positive parameter stays regular $id $type', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  for (const key of metricNames) expectClose(metricValue(payload, key), row.expected[key], toleranceFor(row.id, row.type, key));
  expect(metricValue(payload, 'gamma')).toBeGreaterThan(0);
});
it.each(classificationReferences.flatMap(row => (['CALL', 'PUT'] as const).map(type => ({ ...row, type }))))('V-BSG-5.5 IEEE classification S=$S K=$K $type', row => {
  const request = requestFor({ ...base, ...row, T: 1, sigma: 0 }, row.type);
  expect(forwardClassification(request.valuation)).toBe(row.sign);
  const payload = computed(calculateEuropeanOptionGreeks(request));
  for (const key of ['delta', 'gamma', 'rhoPerPercentagePoint'] as const)
    expect(payload[key].availability).toBe(row.sign === 0 ? 'UNAVAILABLE' : 'AVAILABLE');
  if (row.sign !== 0 && row.r === 0) {
    const expected = row.type === 'CALL' ? row.sign > 0 ? 1 : 0 : row.sign < 0 ? -1 : 0;
    expect(metricValue(payload, 'delta')).toBe(expected);
  }
});
it('V-BSG-5.5 log collision and discounted underflow cannot manufacture a tie', () => {
  expect(Math.log(100 + 2 ** -46) - Math.log(100)).toBe(0);
  expect(forwardClassification(requestFor({ ...base, S: 100 + 2 ** -46, sigma: 0, r: 0 }).valuation)).toBe(1);
  const request = requestFor({ ...base, S: 2, K: 1, r: 1000, q: 1000, sigma: 0 });
  expect(Math.exp(Math.log(2) - 1000)).toBe(0);
  expect(Math.exp(-1000)).toBe(0);
  expect(forwardClassification(request.valuation)).toBe(1);
});
it('V-BSG-5.5 exact predicate treats +0/-0 alike and rejects nonfinite common input', () => {
  expect(classifyLogMoneyness(0)).toBe(0);
  expect(classifyLogMoneyness(-0)).toBe(0);
  for (const x of [NaN, Infinity, -Infinity]) expect(() => classifyLogMoneyness(x)).toThrow();
});
