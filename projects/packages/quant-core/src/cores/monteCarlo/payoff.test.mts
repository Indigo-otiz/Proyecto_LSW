import { describe, expect, it } from 'vitest';
import { createPayoff } from './payoff.js';

const base = { strategy: 'CASH_SECURED_PUT' as const, spot: 100, strike: 100, premiumPerUnit: 3,
  totalFees: 10, contractQuantity: 2, contractMultiplier: 10 };

describe('MC-07/08 pagos terminales', () => {
  it('MC-07-A CSP: comisiones una sola vez y multiplicador explícito', () => {
    const payoff = createPayoff(base);
    expect(payoff.units).toBe(20);
    expect(payoff.netPremiumPerUnit).toBe(2.5);
    expect(payoff.breakeven).toBe(97.5);
    expect(payoff.at(95)).toEqual({ perUnit: -2.5, total: -50 });
    expect(payoff.at(105)).toEqual({ perUnit: 2.5, total: 50 });
    expect(payoff.at(97.5).perUnit).toBe(0);
  });
  it.each([[90, -800], [98, 0], [105, 700], [120, 700]])('MC-07-B CC ST%s paga%s', (st, pnl) => {
    const payoff = createPayoff({ ...base, strategy: 'COVERED_CALL', strike: 105,
      premiumPerUnit: 2, totalFees: 0, contractQuantity: 1, contractMultiplier: 100 });
    expect(payoff.at(st).total).toBe(pnl);
    expect(payoff.maximumPnlPerUnit).toBe(7);
    expect(payoff.breakeven).toBe(98);
  });
  it('MC-08-B strike bajo breakeven CC nunca da beneficio', () => {
    const payoff = createPayoff({ ...base, strategy: 'COVERED_CALL', strike: 90,
      premiumPerUnit: 2, totalFees: 0 });
    expect(payoff.maximumPnlPerUnit).toBe(-8);
    expect(payoff.at(120).perUnit).toBe(-8);
    expect(payoff.at(10000).perUnit).toBe(-8);
  });
  it('MC-08-C prima neta negativa CSP nunca da beneficio', () => {
    const payoff = createPayoff({ ...base, premiumPerUnit: 1, totalFees: 40 });
    expect(payoff.netPremiumPerUnit).toBe(-1);
    expect(payoff.at(10000).perUnit).toBe(-1);
    expect(payoff.at(0).perUnit).toBe(-101);
  });
  it('escala el total pero no el breakeven al mantener costos por unidad', () => {
    const a = createPayoff(base);
    const b = createPayoff({ ...base, contractQuantity: 4, totalFees: 20 });
    expect(b.breakeven).toBe(a.breakeven);
    expect(b.at(95).total).toBe(2 * a.at(95).total);
  });
});
