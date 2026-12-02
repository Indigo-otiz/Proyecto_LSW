import { describe, it, expect } from 'vitest';
import {
  calculateCspCollateral,
  validateCspCashAdequacy,
  calculateOptionPremiumGrossCents,
} from '@sixseven/quant-core/f2a';

describe('F2A Cash-Secured Put (CSP) Collateral Rules', () => {
  it('calculates exact collateral in cents for 1 contract', () => {
    // Strike $95.00 (9500 cents) * 100 multiplier * 1 contract = $9,500.00 (950000 cents)
    const collateral = calculateCspCollateral(9500, 1, 100);
    expect(collateral).toBe(950000);
  });

  it('calculates exact collateral in cents for multiple contracts', () => {
    // Strike $150.50 (15050 cents) * 100 * 5 contracts = $75,250.00 (7525000 cents)
    const collateral = calculateCspCollateral(15050, 5, 100);
    expect(collateral).toBe(7525000);
  });

  it('calculates exact gross premium in cents for single and multiple contracts', () => {
    // 1 contract @ $2.50 per share (250 cents) * 100 shares = $250.00 (25000 cents)
    expect(calculateOptionPremiumGrossCents(250, 1)).toBe(25000);
    // 3 contracts @ $1.75 per share (175 cents) * 100 shares * 3 = $525.00 (52500 cents)
    expect(calculateOptionPremiumGrossCents(175, 3)).toBe(52500);
    // 0 premium is valid (worthless expiry / zero bid)
    expect(calculateOptionPremiumGrossCents(0, 1)).toBe(0);
  });

  it('validates cash adequacy when balance is sufficient', () => {
    // Total cash $10,000 (1000000 cents), reserved $0, required $9,500 (950000 cents)
    const check = validateCspCashAdequacy(1000000, 0, 950000);
    expect(check.isAdequate).toBe(true);
    expect(check.availableFreeCashCents).toBe(1000000);
    expect(check.deficitCents).toBe(0);
  });

  it('validates cash adequacy taking existing reservations into account', () => {
    // Total cash $10,000, reserved $1,000 -> Free cash $9,000. Required $9,500 -> Deficit $500
    const check = validateCspCashAdequacy(1000000, 100000, 950000);
    expect(check.isAdequate).toBe(false);
    expect(check.availableFreeCashCents).toBe(900000);
    expect(check.deficitCents).toBe(50000); // 500 dollars deficit
  });

  it('rejects invalid inputs with RangeError', () => {
    expect(() => calculateCspCollateral(0, 1)).toThrow(RangeError);
    expect(() => calculateCspCollateral(-500, 1)).toThrow(RangeError);
    expect(() => calculateCspCollateral(1000, 0)).toThrow(RangeError);
    expect(() => calculateCspCollateral(1000, -1)).toThrow(RangeError);
    expect(() => validateCspCashAdequacy(-100, 0, 500)).toThrow(RangeError);
    expect(() => calculateOptionPremiumGrossCents(-10, 1)).toThrow(RangeError);
    expect(() => calculateOptionPremiumGrossCents(100, 0)).toThrow(RangeError);
  });
});

