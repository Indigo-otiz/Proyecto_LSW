import { it, expect, vi, afterEach } from 'vitest';
import { available, DomainFailureSchema } from '@sixseven/contracts/common';
import { GreeksResultSchema } from '@sixseven/contracts/quant';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js';
import { normalizeGreeks, signedLogSum } from '../../../projects/packages/quant-core/src/greeks/numericPolicy.js';
import * as analytic from '../../../projects/packages/quant-core/src/greeks/blackScholesGreeks.js';
import * as normal from '../../../projects/packages/quant-core/src/math/normalCdf.js';
import { metricNames, requestFor, greekReferences, commonRanges, tailUnderflow, rescued, individualOverflow, overflowExpected, privateExceptionText } from './fixtures.js';
import { computed, metricValue, expectClose, rescuedTolerance, toleranceFor } from './assertions.js';

afterEach(() => vi.restoreAllMocks());
const partialCases = metricNames.flatMap(key => [NaN, Infinity, -Infinity].map(value => ({ key, value })));
it.each(partialCases)('V-BSG-6.1 individual $key $value preserves four metrics', ({ key, value }) => {
  vi.spyOn(analytic, 'regularGreeks').mockReturnValueOnce({ ...greekReferences[0].expected, [key]: value });
  const result = calculateEuropeanOptionGreeks(requestFor());
  const payload = computed(result);
  expect(payload[key]).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } });
  for (const other of metricNames.filter(x => x !== key)) expect(metricValue(payload, other)).toBe(greekReferences[0].expected[other]);
});
it.each(commonRanges.flatMap(row => (['CALL', 'PUT'] as const).map(type => ({ ...row, type }))))('V-BSG-6.1 common $id $type invalidates only the envelope', row => {
  const result = GreeksResultSchema.parse(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  expect(result.result).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA', message: 'Resultado fuera del rango numérico representable.' } });
  expect(result.context.calculationProvenance).toEqual({ kind: 'ALGORITHM', algorithmId: 'BLACK_SCHOLES_MERTON_GREEKS', algorithmVersion: '1.0.0' });
});
it('V-BSG-6.1 all individual failures keep an evaluated AVAILABLE payload', () => {
  const raw = { delta: NaN, gamma: Infinity, thetaPerDay: -Infinity, vegaPerPercentagePoint: NaN, rhoPerPercentagePoint: Infinity };
  const payload = computed(normalizeGreeks(requestFor(), raw));
  for (const key of metricNames) expect(payload[key].reason?.code).toBe('INVALID_DATA');
});
const invariantCases = [
  { key: 'gamma', value: -1, type: 'CALL' }, { key: 'vegaPerPercentagePoint', value: -1, type: 'CALL' },
  { key: 'rhoPerPercentagePoint', value: -1, type: 'CALL' }, { key: 'rhoPerPercentagePoint', value: 1, type: 'PUT' },
  { key: 'delta', value: 2, type: 'CALL' }, { key: 'delta', value: -2, type: 'PUT' },
] as const;
it.each(invariantCases)('V-BSG-6.2 invariant $key $value $type is global', row => {
  const reference = greekReferences.find(x => x.id === 'G-ATM' && x.type === row.type)!;
  vi.spyOn(analytic, 'regularGreeks').mockReturnValueOnce({ ...reference.expected, [row.key]: row.value });
  expect(DomainFailureSchema.parse(calculateEuropeanOptionGreeks(requestFor(reference, row.type))))
    .toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
});
it('V-BSG-6.2 unexpected native exception cannot leak private text or stack', () => {
  vi.spyOn(analytic, 'regularGreeks').mockImplementationOnce(() => { throw new Error(privateExceptionText); });
  const result = calculateEuropeanOptionGreeks(requestFor());
  expect(DomainFailureSchema.parse(result)).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
  expect(JSON.stringify(result)).not.toContain(privateExceptionText);
  expect(JSON.stringify(result)).not.toContain('stack');
});
it('V-BSG-6.2 internal CDF invariant retains its safe classification', () => {
  vi.spyOn(normal, 'normalLogCdf').mockImplementationOnce(() => { throw { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED', internalMessage: privateExceptionText }; });
  expect(calculateEuropeanOptionGreeks(requestFor())).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
});
it('V-BSG-6.2 malformed internal payload is an unexpected global failure', () => {
  vi.spyOn(analytic, 'regularGreeks').mockReturnValueOnce({} as ReturnType<typeof analytic.regularGreeks>);
  expect(calculateEuropeanOptionGreeks(requestFor())).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
});
it.each(['CALL', 'PUT'] as const)('V-BSG-6.3 final tail underflow %s is represented honestly', type => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(tailUnderflow, type)));
  for (const key of metricNames) expect(Number.isFinite(metricValue(payload, key))).toBe(true);
  if (type === 'CALL') for (const key of metricNames) expect(Object.is(metricValue(payload, key), 0)).toBe(true);
});
it.each(greekReferences.filter(x => x.id === 'G-DEEP'))('V-BSG-6.3 preserved deep references $type', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  for (const key of metricNames) expectClose(metricValue(payload, key), row.expected[key], toleranceFor(row.id, row.type, key));
});
it('V-BSG-6.3 signed negatives, tiny positives and +0/-0 never use price clipping', () => {
  const raw = { delta: -0, gamma: 1e-300, thetaPerDay: -1e-300, vegaPerPercentagePoint: 0, rhoPerPercentagePoint: -0 };
  const payload = computed(normalizeGreeks(requestFor(), raw));
  expect(metricValue(payload, 'gamma')).toBe(1e-300);
  expect(metricValue(payload, 'thetaPerDay')).toBe(-1e-300);
  for (const key of ['delta', 'vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const) expect(Object.is(metricValue(payload, key), 0)).toBe(true);
  expect(normalizeGreeks(requestFor(), { ...raw, gamma: available(0) })).not.toHaveProperty('category');
});
it.each(rescued.flatMap(row => (['CALL', 'PUT'] as const).map(type => ({ ...row, type }))))('V-BSG-6.5 rescued products $id $type', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  const expected = { gamma: row.gamma, thetaPerDay: row.theta, vegaPerPercentagePoint: row.vega, rhoPerPercentagePoint: row.type === 'CALL' ? row.rhoCall : row.rhoPut };
  for (const key of ['gamma', 'thetaPerDay', 'vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const) {
    const value = metricValue(payload, key);
    if (expected[key] === 0) expect(Object.is(value, 0)).toBe(true);
    else expectClose(value, expected[key], rescuedTolerance);
  }
});
it.each(['CALL', 'PUT'] as const)('V-BSG-6.5 final Gamma overflow %s preserves four valid metrics', type => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(individualOverflow, type)));
  expect(payload.gamma.reason?.code).toBe('INVALID_DATA');
  const sign = type === 'CALL' ? 1 : -1;
  expectClose(metricValue(payload, 'delta'), sign * overflowExpected.delta, rescuedTolerance);
  expectClose(metricValue(payload, 'vegaPerPercentagePoint'), overflowExpected.vega, rescuedTolerance);
  expectClose(metricValue(payload, 'rhoPerPercentagePoint'), sign * overflowExpected.rho, rescuedTolerance);
  expect(Object.is(metricValue(payload, 'thetaPerDay'), 0)).toBe(true);
});
it('V-BSG-6.5 cancellation precedes exponentiation of individually overflowing terms', () => {
  const logHuge = 309 * Math.LN10;
  expect(signedLogSum([{ sign: -1, logMagnitude: logHuge }, { sign: 1, logMagnitude: logHuge }, { sign: 1, logMagnitude: 0 }])).toBe(1);
  expect(signedLogSum([{ sign: 1, logMagnitude: 0 }, { sign: -1, logMagnitude: logHuge }, { sign: 1, logMagnitude: logHuge }])).toBe(1);
  expect(signedLogSum([{ sign: 1, logMagnitude: logHuge }])).toBe(Infinity);
  expect(signedLogSum([{ sign: -1, logMagnitude: -Infinity }])).toBe(0);
});
