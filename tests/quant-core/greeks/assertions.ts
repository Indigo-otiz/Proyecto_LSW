import { expect } from 'vitest';
import type { DomainFailure } from '@sixseven/contracts/common';
import { GreeksResultSchema, type GreeksResult } from '@sixseven/contracts/quant';
import type { Metric } from './fixtures.js';

export const regularTolerance = { abs: 1e-11, rel: 1e-11 } as const;
export const deepTolerance = { abs: 0, rel: 1e-9 } as const;
export const rescuedTolerance = { abs: 0, rel: 1e-10 } as const;
export const finiteDifferenceTolerance = { abs: 2e-6, rel: 2e-5 } as const;
export type Tolerance = { readonly abs: number; readonly rel: number };
export function isClose(actual: number, expected: number, tolerance: Tolerance): boolean {
  return Number.isFinite(actual) && Number.isFinite(expected)
    && Math.abs(actual - expected) <= tolerance.abs + tolerance.rel * Math.abs(expected);
}
export function expectClose(actual: number, expected: number, tolerance: Tolerance = regularTolerance): void {
  expect(isClose(actual, expected, tolerance), `${actual} vs ${expected}`).toBe(true);
}
export function expectProperty(left: number, right: number): void {
  expect(Number.isFinite(left) && Number.isFinite(right)).toBe(true);
  expect(Math.abs(left - right)).toBeLessThanOrEqual(1e-10 + 1e-10 * Math.max(Math.abs(left), Math.abs(right)));
}
export function computed(outcome: GreeksResult | DomainFailure) {
  if ('category' in outcome) throw new Error(`${outcome.category}/${outcome.reasonCode}`);
  GreeksResultSchema.parse(outcome);
  if (outcome.result.availability !== 'AVAILABLE') throw new Error(outcome.result.reason.code);
  return outcome.result.value;
}
export function metricValue(payload: ReturnType<typeof computed>, key: Metric): number {
  const metric = payload[key];
  if (metric.availability !== 'AVAILABLE') throw new Error(`${key}/${metric.reason.code}`);
  return metric.value;
}
export function toleranceFor(id: string, type: 'CALL' | 'PUT', key: Metric): Tolerance {
  return id === 'G-DEEP' && (type === 'CALL' || key === 'gamma' || key === 'vegaPerPercentagePoint')
    ? deepTolerance : regularTolerance;
}
