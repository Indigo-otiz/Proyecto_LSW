import { describe, it, expect } from 'vitest';
import {
  calculateCoveredCallRequiredShares,
  validateCoveredCallCoverage,
} from '@sixseven/quant-core/f2a';

describe('F2A Covered Call (CC) Coverage Rules', () => {
  it('calculates required shares based on contract count and multiplier', () => {
    expect(calculateCoveredCallRequiredShares(1, 100)).toBe(100);
    expect(calculateCoveredCallRequiredShares(3, 100)).toBe(300);
    expect(calculateCoveredCallRequiredShares(5, 100)).toBe(500);
  });

  it('validates coverage when held shares are uncommitted and sufficient', () => {
    // 200 shares held, 0 committed, selling 2 contracts (needs 200)
    const check = validateCoveredCallCoverage(200, 0, 2, 100);
    expect(check.isAdequate).toBe(true);
    expect(check.availableShares).toBe(200);
    expect(check.deficitShares).toBe(0);
  });

  it('detects deficit when shares are already committed to other calls', () => {
    // 200 shares held, 100 committed to another active call -> 100 available. Selling 2 contracts (needs 200) -> Deficit 100
    const check = validateCoveredCallCoverage(200, 100, 2, 100);
    expect(check.isAdequate).toBe(false);
    expect(check.availableShares).toBe(100);
    expect(check.deficitShares).toBe(100);
  });

  it('detects deficit when total shares are simply insufficient', () => {
    // 80 shares held, 0 committed. Selling 1 contract (needs 100) -> Deficit 20
    const check = validateCoveredCallCoverage(80, 0, 1, 100);
    expect(check.isAdequate).toBe(false);
    expect(check.availableShares).toBe(80);
    expect(check.deficitShares).toBe(20);
  });

  it('throws RangeError for invalid inputs', () => {
    expect(() => calculateCoveredCallRequiredShares(0)).toThrow(RangeError);
    expect(() => calculateCoveredCallRequiredShares(-1)).toThrow(RangeError);
    expect(() => validateCoveredCallCoverage(-10, 0, 1)).toThrow(RangeError);
    expect(() => validateCoveredCallCoverage(100, -5, 1)).toThrow(RangeError);
  });
});
