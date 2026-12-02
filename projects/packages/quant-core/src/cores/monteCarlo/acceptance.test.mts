import { describe, expect, it } from 'vitest';
import { simulateTerminalPrices } from './simulation.js';
import { evaluateMonteCarloDetailed } from './evaluator.js';
import { fixture, setHorizon } from './fixtures.mjs';

// D6: references fixed BEFORE implementation. Independent Simpson integration of
// exp(-x*x/2) from0 to z with10000 subintervals, divided by sqrt(2*pi).
// No production RNG, payoff, CDF or statistics helper generated these constants.
export const acceptanceCases = [
  { name: 'CSP30', strategy: 'CASH_SECURED_PUT' as const, spot: 100, strike: 95, premium: 2,
    sigma: 0.25, drift: 0.03, days: 30, breakeven: 93, referencePoP: 0.8440144226111786 },
  { name: 'CC45', strategy: 'COVERED_CALL' as const, spot: 100, strike: 105, premium: 2,
    sigma: 0.30, drift: 0.01, days: 45, breakeven: 98, referencePoP: 0.5599437950221929 },
  { name: 'CSP365', strategy: 'CASH_SECURED_PUT' as const, spot: 100, strike: 100, premium: 0,
    sigma: 0.20, drift: 0.02, days: 365, breakeven: 100, referencePoP: 0.5 },
];

describe('MC-13 oráculo lognormal independiente', () => {
  for (const sample of acceptanceCases) {
    it.each([1, 42, 20261108])(`${sample.name}, seed%s: PoP y momentos con límites D6`, seed => {
      const { terminalPrices } = simulateTerminalPrices({ ...sample, horizonMs: sample.days * 86400000, seed });
      const pop = terminalPrices.filter(price => price >= sample.breakeven).length / 10000;
      expect(Math.abs(pop - sample.referencePoP)).toBeLessThanOrEqual(0.02);
      const logReturns = terminalPrices.map(price => Math.log(price / sample.spot));
      const mean = logReturns.reduce((a, b) => a + b, 0) / 10000;
      const variance = logReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / 10000;
      const t = sample.days / 365;
      expect(Math.abs(mean - (sample.drift - sample.sigma ** 2 / 2) * t))
        .toBeLessThanOrEqual(6 * sample.sigma * Math.sqrt(t / 10000) + 1e-10);
      expect(Math.abs(variance - sample.sigma ** 2 * t))
        .toBeLessThanOrEqual(0.08 * sample.sigma ** 2 * t + 1e-10);

      const input = fixture(sample.strategy);
      setHorizon(input, sample.days);
      input.monteCarloInput.seed = seed;
      input.monteCarloInput.market.value.strike = sample.strike;
      input.monteCarloInput.market.value.premiumPerUnit = sample.premium;
      input.monteCarloInput.volatility.value.annualIV = sample.sigma;
      input.monteCarloInput.drift.value.annualRate = sample.drift;
      const evaluation = evaluateMonteCarloDetailed(input);
      if (evaluation.simulation.availability !== 'AVAILABLE') throw new Error('Debe calcular snapshot válido');
      expect(evaluation.simulation.value.probabilityOfProfit).toBe(pop);
      expect(Math.abs(evaluation.coreResult.score - sample.referencePoP)).toBeLessThanOrEqual(0.02);
      expect(evaluation.simulation.value.pricePercentiles.p5).toBeLessThanOrEqual(evaluation.simulation.value.pricePercentiles.p50);
      expect(evaluation.simulation.value.pricePercentiles.p50).toBeLessThanOrEqual(evaluation.simulation.value.pricePercentiles.p95);
    });
  }
});
