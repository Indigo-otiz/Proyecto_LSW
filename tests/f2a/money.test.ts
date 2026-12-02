import { describe, it, expect } from 'vitest';
import {
  decimalStringToCents,
  centsToDecimalString,
  DecimalStringSchema,
  ExactMoneySchema,
} from '@sixseven/contracts';

describe('F2A Money and Decimal representation', () => {
  it('converts decimal string to exact integer cents', () => {
    expect(decimalStringToCents('150.25')).toBe(15025);
    expect(decimalStringToCents('0.01')).toBe(1);
    expect(decimalStringToCents('0.00')).toBe(0);
    expect(decimalStringToCents('100')).toBe(10000);
    expect(decimalStringToCents('95.5')).toBe(9550);
  });

  it('performs banker rounding on 3 or 4 decimal inputs', () => {
    expect(decimalStringToCents('10.005')).toBe(1001); // 10.005 -> 1001 cents
    expect(decimalStringToCents('10.004')).toBe(1000); // 10.004 -> 1000 cents
  });

  it('converts integer cents back to formatted decimal string', () => {
    expect(centsToDecimalString(15025)).toBe('150.25');
    expect(centsToDecimalString(0)).toBe('0.00');
    expect(centsToDecimalString(5)).toBe('0.05');
    expect(centsToDecimalString(10000)).toBe('100.00');
  });

  it('validates ExactMoneySchema correctly', () => {
    const valid = ExactMoneySchema.safeParse({ cents: 25000, currency: 'USD' });
    expect(valid.success).toBe(true);

    const negative = ExactMoneySchema.safeParse({ cents: -100, currency: 'USD' });
    expect(negative.success).toBe(false);

    const nonInteger = ExactMoneySchema.safeParse({ cents: 100.5, currency: 'USD' });
    expect(nonInteger.success).toBe(false);
  });

  it('rejects invalid decimal strings with Zod schema', () => {
    expect(DecimalStringSchema.safeParse('-150.25').success).toBe(false);
    expect(DecimalStringSchema.safeParse('abc').success).toBe(false);
    expect(DecimalStringSchema.safeParse('150.12345').success).toBe(false); // more than 4 decimals
  });
});
