import { describe, it, expect } from 'vitest';
import {
  calculateCspAssignmentResult,
  calculateCoveredCallAssignmentResult,
} from '@sixseven/quant-core/f2a';

describe('F2A Option Lifecycle and Cost Basis Calculations', () => {
  describe('Cash-Secured Put Assignment', () => {
    it('amortizes received premium into effective cost basis per share', () => {
      // Strike $100.00 (10000 cents), 1 contract (100 shares). Net premium received $3.00/share = $300 (30000 cents).
      // Total cash disbursed = 10000 * 100 = $10,000 (1000000 cents).
      // Effective total cost basis = $10,000 - $300 = $9,700 (970000 cents).
      // Effective cost basis per share = $9,700 / 100 = $97.00 (9700 cents).
      const result = calculateCspAssignmentResult(10000, 1, 30000, 100);

      expect(result.sharesAcquired).toBe(100);
      expect(result.totalCashDisbursedCents).toBe(1000000);
      expect(result.netPremiumAmortizedCents).toBe(30000);
      expect(result.effectiveCostBasisTotalCents).toBe(970000);
      expect(result.effectiveCostBasisPerShareCents).toBe(9700);
    });

    it('handles rounding properly with odd premium fractions', () => {
      // Strike $50.00 (5000 cents), 1 contract (100 shares). Premium $155.55 (15555 cents).
      // Total cash disbursed = $5,000 (500000 cents).
      // Total cost basis = 500000 - 15555 = 484445 cents.
      // Per share = 484445 / 100 = 4844.45 -> rounds to 4844 cents ($48.44).
      const result = calculateCspAssignmentResult(5000, 1, 15555, 100);
      expect(result.effectiveCostBasisTotalCents).toBe(484445);
      expect(result.effectiveCostBasisPerShareCents).toBe(4844);
    });
  });

  describe('Covered Call Assignment', () => {
    it('calculates realized P&L taking stock initial cost basis and premium into account', () => {
      // Bought stock at $40.00 (4000 cents) * 100 shares = $4,000 (400000 cents).
      // Sold CALL at strike $45.00 (4500 cents), premium $2.00 (20000 cents total).
      // Upon assignment:
      // Shares sold = 100.
      // Total cash received from shares = 4500 * 100 = $4,500 (450000 cents).
      // Capital gain = $4,500 - $4,000 = $500 (50000 cents).
      // Total realized P&L = $500 capital gain + $200 premium = $700 (70000 cents).
      const result = calculateCoveredCallAssignmentResult(4500, 1, 4000, 20000, 100);

      expect(result.sharesSold).toBe(100);
      expect(result.totalCashReceivedCents).toBe(450000);
      expect(result.stockInitialCostBasisCents).toBe(4000);
      expect(result.netPremiumReceivedCents).toBe(20000);
      expect(result.realizedPnlCents).toBe(70000);
    });

    it('calculates net realized P&L when stock is assigned below initial purchase price', () => {
      // Bought stock at $50.00 (5000 cents).
      // Sold CALL at strike $48.00 (4800 cents), premium $3.00 (30000 cents).
      // Capital loss = (4800 - 5000) * 100 = -20000 cents (-$200).
      // Total realized P&L = -$200 + $300 premium = +$100 (10000 cents).
      const result = calculateCoveredCallAssignmentResult(4800, 1, 5000, 30000, 100);

      expect(result.realizedPnlCents).toBe(10000); // Net positive due to premium
    });
  });
});
