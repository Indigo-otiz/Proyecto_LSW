import { describe, expect, it } from 'vitest';
import { evaluate, references, bound, type Spec } from './fixtures.js';

const metricValue = (m: { availability: string; value: unknown; reason: { code: string } | null }) =>
  m.availability === 'AVAILABLE' ? m.value : m.reason?.code;

describe('UCS-09–13: terminal metrics against hand-computed references', () => {
  it.each(references)('UCS-10/11/12/13: $name', ({ spec, expected, warnings }) => {
    const { metrics, warnings: actual } = evaluate(spec);
    expect(metricValue(metrics.maxProfit)).toEqual(expected.maxProfit);
    expect(metricValue(metrics.maxLoss)).toEqual(expected.maxLoss);
    expect(metricValue(metrics.breakevens)).toEqual(expected.breakevens);
    expect(metricValue(metrics.netEntryPremiumCashFlow)).toBe(expected.net);
    expect(actual).toEqual(warnings);
  });

  it('UCS-10: unavailable best case and no-loss cases never become finite numbers or null', () => {
    const { metrics } = evaluate(references[5]!.spec);
    expect(metrics.maxProfit).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE' } });
    const gain: Spec = { kind: 'PROTECTIVE_PUT', underlying: { quantity: 100, cost: 10 }, legs: [{ type: 'PUT', side: 'LONG', strike: 48, premium: 2 }] };
    expect(evaluate(gain).metrics.maxLoss).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE' } });
  });

  it('UCS-09-B: fees are subtracted exactly once', () => {
    const { metrics } = evaluate({ ...references[0]!.spec, fees: 5 });
    expect(bound(metrics.maxProfit)).toEqual({ kind: 'FINITE', value: 695 });
    expect(bound(metrics.maxLoss)).toEqual({ kind: 'FINITE', value: 4805 });
    expect((bound(metrics.breakevens) as number[])[0]).toBeCloseTo(48.05, 10);
    expect(bound(metrics.netEntryPremiumCashFlow)).toBe(200);
  });

  it('UCS-09-A: metrics do not depend on the scenarios supplied', () => {
    const base = references[3]!.spec;
    const onlyMtm = evaluate({ ...base, prices: [], mtm: [{ price: 52 }] } as Spec);
    expect(onlyMtm.metrics).toEqual(evaluate({ ...base, prices: [10, 200] }).metrics);
  });

  it('UCS-07-B: multiplier 1 scales by 1, never by 100', () => {
    const { metrics } = evaluate({ kind: 'COVERED_CALL', underlying: { quantity: 1, cost: 50 }, legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2, multiplier: 1 }] });
    expect(bound(metrics.maxProfit)).toEqual({ kind: 'FINITE', value: 7 });
    expect(bound(metrics.netEntryPremiumCashFlow)).toBe(2);
  });

  it('UCS-12: debit and credit are signed and exclude cost basis, fees and reservedCash', () => {
    const cc = evaluate({ ...references[0]!.spec, fees: 9, reservedCash: 1234 });
    expect(bound(cc.metrics.netEntryPremiumCashFlow)).toBe(200);
    expect(bound(evaluate(references[2]!.spec).metrics.netEntryPremiumCashFlow)).toBe(-200);
  });

  it('UCS-10: slope sign matrix (positive, zero, negative) of signed quantities', () => {
    const metrics = (units: number, calls: number) => evaluate({ kind: 'COVERED_CALL', underlying: { quantity: units, cost: 50 },
      legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2, n: calls }] }).metrics;
    expect(metrics(200, 1).maxProfit).toMatchObject({ value: { kind: 'UNBOUNDED' } });
    expect(metrics(200, 1).maxLoss).toMatchObject({ value: { kind: 'FINITE' } });
    expect(metrics(100, 1).maxProfit).toMatchObject({ value: { kind: 'FINITE' } });
    expect(metrics(100, 1).maxLoss).toMatchObject({ value: { kind: 'FINITE' } });
    expect(metrics(100, 2).maxProfit).toMatchObject({ value: { kind: 'FINITE' } });
    expect(metrics(100, 2).maxLoss).toMatchObject({ value: { kind: 'UNBOUNDED' } });
  });

  it('UCS-11-B: breakevens is an available empty list when P&L is negative everywhere', () => {
    const { metrics } = evaluate({ kind: 'CASH_SECURED_PUT', legs: [{ type: 'PUT', side: 'SHORT', strike: 50, premium: 3 }], fees: 400 });
    expect(metrics.breakevens).toEqual({ availability: 'AVAILABLE', value: [], reason: null });
  });

  it('UCS-11: a zero exactly at a breakpoint is counted once', () => {
    const { metrics } = evaluate({ kind: 'COVERED_CALL', underlying: { quantity: 100, cost: 59 }, legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2, n: 2 }] });
    expect(bound(metrics.breakevens)).toEqual([55]);
  });

  it('UCS-15: exposures and top-level pnl are not applicable', () => {
    const result = evaluate(references[0]!.spec);
    expect(result.metrics.exposures).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_APPLICABLE' } });
    expect(result.pnl).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_APPLICABLE' } });
  });
});
