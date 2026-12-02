import { expect } from 'vitest';
import type { DomainFailure } from '@sixseven/contracts/common';
import { PricingResultSchema, type PricingResult } from '@sixseven/contracts/quant';
import type { cdfBoundaries } from './fixtures.js';

// Approved D6 budgets. These are test acceptance criteria, never runtime policy.
export const regularTolerance = Object.freeze({ abs: 1e-10, rel: 1e-12 });
export const deepCallTolerance = Object.freeze({ abs: 1e-26, rel: 1e-10 });
export const cdfCentralTolerance = Object.freeze({ abs: 2e-15, rel: 0 });
export const cdfTailTolerance = Object.freeze({ abs: 0, rel: 1e-12 });
export function toleranceFor(expected: number, abs: number, rel: number): number {
  return abs + rel * Math.abs(expected);
}
export function isClose(actual: number, expected: number, abs: number, rel: number): boolean {
  return Number.isFinite(actual) && Number.isFinite(expected)
    && Math.abs(actual - expected) <= toleranceFor(expected, abs, rel);
}
export function expectClose(actual: number, expected: number, tolerance: { readonly abs: number; readonly rel: number } = regularTolerance): void {
  expect(Number.isFinite(actual)).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(toleranceFor(expected, tolerance.abs, tolerance.rel));
}
export function propertyTolerance(A: number, B: number): number {
  return 1e-10 + 1e-12 * Math.max(A, B);
}
export function monotonicTolerance(previous: number, next: number, previousA: number, nextA: number, B: number): number {
  const base = Math.max(previousA, nextA, B);
  return 1e-10 + 1e-12 * Math.max(Math.abs(previous), Math.abs(next), base);
}
export function continuityTolerance(boundary: (typeof cdfBoundaries)[number]): number {
  return toleranceFor(boundary.points[0], boundary.abs, boundary.rel)
    + toleranceFor(boundary.points[2], boundary.abs, boundary.rel);
}
export function computed(outcome: PricingResult | DomainFailure) {
  if ('category' in outcome) throw new Error(`Unexpected domain failure: ${outcome.category}/${outcome.reasonCode}`);
  PricingResultSchema.parse(outcome);
  if (outcome.result.availability !== 'AVAILABLE') throw new Error(`Expected AVAILABLE: ${outcome.result.reason.code}`);
  return outcome.result.value;
}
