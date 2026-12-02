import { describe, it, expect } from 'vitest';
import { CspSimulationResultSchema } from '@sixseven/contracts';
import {
  calculateCspSimulationMetrics,
  calculateCoveredCallSimulationMetrics,
} from '@sixseven/quant-core/f2a';

describe('F2A Simulation Calculators', () => {
  it('calculates CSP simulation metrics accurately without side effects', () => {
    // Underlyling AAPL @ $230.00 (23000 cents)
    // Sell Put Strike $220.00 (22000 cents), 30 DTE, Premium $4.40 (440 cents), 1 contract
    const result = calculateCspSimulationMetrics({
      symbol: 'AAPL',
      underlyingPriceCents: 23000,
      strikeCents: 22000,
      premiumPerShareCents: 440,
      contractsCount: 1,
      daysToExpiration: 30,
    });

    expect(result.strategyType).toBe('CASH_SECURED_PUT');
    expect(result.requiredCollateralCents).toBe(2200000); // $22,000
    expect(result.grossPremiumCents).toBe(44000); // $440.00
    expect(result.breakEvenPriceCents).toBe(21560); // $215.60
    // ROC = $440 / $22,000 = 2.00% = 200 bps
    expect(result.returnOnCollateralBasisPoints).toBe(200);
    // Annualized = 200 * (365 / 30) = 2433 bps (24.33% APR)
    expect(result.annualizedReturnBasisPoints).toBe(2433);
    // Buffer = (23000 - 22000) / 23000 = 4.3478% = 435 bps
    expect(result.bufferPercentageBasisPoints).toBe(435);
    expect(result.estimatedProbabilityOfProfitPct).toBeNull();
    expect(result.probabilityOfProfit).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_PROVIDED' } });
    expect(result.probabilityOfProfitSource).toBe('F2A_PAYOFF_CALCULATOR_NO_PROBABILITY_MODEL');
    expect(CspSimulationResultSchema.safeParse(result).success).toBe(true);
  });

  it('calculates Covered Call simulation metrics accurately', () => {
    // Underlying MSFT @ $400.00, Cost basis $390.00, Strike $410.00, Premium $6.00, 45 DTE
    const result = calculateCoveredCallSimulationMetrics({
      symbol: 'MSFT',
      underlyingPriceCents: 40000,
      strikeCents: 41000,
      premiumPerShareCents: 600,
      contractsCount: 1,
      daysToExpiration: 45,
      sharesCostBasisCents: 39000,
    });

    expect(result.strategyType).toBe('COVERED_CALL');
    expect(result.requiredShares).toBe(100);
    expect(result.grossPremiumCents).toBe(60000); // $600.00
    expect(result.breakEvenPriceCents).toBe(38400); // $390 - $6 = $384.00
    // Flat return = $600 / $39,000 = 1.538% = 154 bps
    expect(result.flatReturnBasisPoints).toBe(154);
    // Max return if assigned = ($410 - $390 + $6) / $390 = $26 / $390 = 6.666% = 667 bps
    expect(result.maxReturnIfAssignedBasisPoints).toBe(667);
  });

  it('rejects invalid simulation inputs with RangeError', () => {
    expect(() =>
      calculateCspSimulationMetrics({
        symbol: 'AAPL',
        underlyingPriceCents: 0,
        strikeCents: 20000,
        premiumPerShareCents: 500,
        contractsCount: 1,
        daysToExpiration: 30,
      })
    ).toThrow(RangeError);

    expect(() =>
      calculateCspSimulationMetrics({
        symbol: 'AAPL',
        underlyingPriceCents: 22000,
        strikeCents: 20000,
        premiumPerShareCents: 500,
        contractsCount: 1,
        daysToExpiration: 0,
      })
    ).toThrow(RangeError);
  });
});
