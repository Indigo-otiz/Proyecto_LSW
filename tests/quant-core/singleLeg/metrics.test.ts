import { expect, it } from 'vitest';
import { BoundSchema } from '@sixseven/contracts/common';
import { StrategyResultSchema } from '@sixseven/contracts/strategies';
import { evaluateSingleLegStrategy } from '@sixseven/quant-core';
import { makeSingleLegRequest, type SingleLegKind } from './fixtures.js';

const kinds: SingleLegKind[] = ['LONG_CALL', 'SHORT_CALL', 'LONG_PUT', 'SHORT_PUT'];
function payload(kind: SingleLegKind, options: Parameters<typeof makeSingleLegRequest>[1]) {
  const result = evaluateSingleLegStrategy(makeSingleLegRequest(kind, options));
  if ('category' in result) throw new Error(result.reasonCode);
  expect(StrategyResultSchema.safeParse(result).success).toBe(true);
  if (result.result.availability !== 'AVAILABLE') throw new Error('Missing payload');
  return result.result.value;
}

it('SLS-04-A/B: exact normative terminal examples give +500 and -600', () => {
  const call = payload('LONG_CALL', { strike: 100, premium: 5, fees: 0 });
  const put = payload('SHORT_PUT', { strike: 100, premium: 4, fees: 0 });
  for (const [scenario, expected] of [[call.scenarios[2], 500], [put.scenarios[0], -600]] as const) {
    if (scenario.result.availability !== 'AVAILABLE' || scenario.result.value.pnl.availability !== 'AVAILABLE' ||
      scenario.result.value.pnl.value.result.availability !== 'AVAILABLE') throw new Error('Missing P&L');
    expect(scenario.result.value.pnl.value.result.value.total).toBe(expected);
  }
});

it.each(['LONG_PUT', 'SHORT_PUT'] as const)('SLS-07-C/08-C: %s normative spot-zero bound is 4700', kind => {
  const { metrics } = payload(kind, { strike: 50, premium: 3, fees: 0 });
  expect(kind === 'LONG_PUT' ? metrics.maxProfit : metrics.maxLoss).toMatchObject({ value: { kind: 'FINITE', value: 4700 } });
});

it.each(['SHORT_CALL', 'SHORT_PUT'] as const)('SLS-07-B: %s normative premium-minus-fees bound is 390', kind => {
  expect(payload(kind, { premium: 4, fees: 10 }).metrics.maxProfit).toMatchObject({ value: { kind: 'FINITE', value: 390 } });
});

it.each(['LONG_CALL', 'LONG_PUT'] as const)('SLS-08-A: %s normative premium-plus-fees bound is 505', kind => {
  expect(payload(kind, { premium: 5, fees: 5 }).metrics.maxLoss).toMatchObject({ value: { kind: 'FINITE', value: 505 } });
});

// Independent literal references: K=50, p=3, n=2, m=10, f=0/5.
it.each([
  ['LONG_CALL', 0, null, 60, -60, 53], ['SHORT_CALL', 0, 60, null, 60, 53],
  ['LONG_PUT', 0, 940, 60, -60, 47], ['SHORT_PUT', 0, 60, 940, 60, 47],
  ['LONG_CALL', 5, null, 65, -65, 53.25], ['SHORT_CALL', 5, 55, null, 55, 52.75],
  ['LONG_PUT', 5, 935, 65, -65, 46.75], ['SHORT_PUT', 5, 55, 945, 55, 47.25],
] as const)('SLS-07/08/09/10: %s fees=%s, explicit scale 2*10', (kind, fees, profit, loss, cash, root) => {
  const { metrics } = payload(kind, { strike: 50, premium: 3, quantity: 2, multiplier: 10, fees });
  expect(metrics.maxProfit).toMatchObject({ availability: 'AVAILABLE', value: profit === null
    ? { kind: 'UNBOUNDED' } : { kind: 'FINITE', value: profit } });
  expect(metrics.maxLoss).toMatchObject({ availability: 'AVAILABLE', value: loss === null
    ? { kind: 'UNBOUNDED' } : { kind: 'FINITE', value: loss } });
  expect(metrics.netEntryPremiumCashFlow).toMatchObject({ value: cash });
  expect(metrics.breakevens).toMatchObject({ value: [root] });
});

it.each([
  ['LONG_PUT', 10, 2, 1200, 'maxProfit'],
  ['SHORT_CALL', 10, 2, 201, 'maxProfit'],
  ['SHORT_PUT', 10, 2, 201, 'maxProfit'],
  ['SHORT_PUT', 10, 20, 0, 'maxLoss'],
] as const)('SLS-07-D/08-D: %s negative %s is unavailable, never zero', (kind, strike, premium, fees, metric) => {
  const result = payload(kind, { strike, premium, fees });
  expect(result.metrics[metric]).toMatchObject({ availability: 'UNAVAILABLE', value: null,
    reason: { code: 'INVALID_DATA', message: expect.any(String) } });
  expect(result.metrics.breakevens).toMatchObject({ availability: 'UNAVAILABLE', value: null,
    reason: { code: 'NO_SOLUTION', message: expect.any(String) } });
  expect(result.scenarios).toHaveLength(3);
  expect(BoundSchema.safeParse({ kind: 'FINITE', value: -1 }).success).toBe(false);
});

it.each(kinds)('SLS-09-C/10: %s zero premium/fees keeps strike root and positive zero', kind => {
  const { metrics } = payload(kind, { premium: 0, fees: 0 });
  expect(metrics.breakevens).toMatchObject({ value: [100] });
  expect(metrics.netEntryPremiumCashFlow).toMatchObject({ value: 0 });
  if (metrics.netEntryPremiumCashFlow.availability === 'AVAILABLE')
    expect(Object.is(metrics.netEntryPremiumCashFlow.value, -0)).toBe(false);
});

it('SLS-08/09: zero put loss and spot-zero equilibrium remain representable', () => {
  const { metrics } = payload('SHORT_PUT', { strike: 10, premium: 10, fees: 0 });
  expect(metrics.maxLoss).toMatchObject({ value: { kind: 'FINITE', value: 0 } });
  expect(metrics.breakevens).toMatchObject({ value: [0] });
});

it.each(kinds)('SLS-03-B: %s AMERICAN metrics remain unsupported', kind => {
  const { metrics } = payload(kind, { exerciseStyle: 'AMERICAN' });
  for (const name of ['maxProfit', 'maxLoss', 'breakevens', 'netEntryPremiumCashFlow'] as const)
    expect(metrics[name]).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'UNSUPPORTED_MODEL' } });
});

it('SLS-13: numeric overflow returns a global typed failure without partial results', () => {
  const result = evaluateSingleLegStrategy(makeSingleLegRequest('LONG_PUT', {
    strike: 1e308, premium: 1, quantity: 2, multiplier: 1, fees: 0,
  }));
  expect(result).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERIC_RANGE' });
});
