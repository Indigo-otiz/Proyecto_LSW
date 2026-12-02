import type { CoreStrategy } from '@sixseven/contracts';
import { finite } from './numeric.js';

export interface PayoffParameters {
  readonly strategy: CoreStrategy;
  readonly spot: number;
  readonly strike: number;
  readonly premiumPerUnit: number;
  readonly totalFees: number;
  readonly contractQuantity: number;
  readonly contractMultiplier: number;
}

export function createPayoff(parameters: PayoffParameters) {
  const { strategy, spot, strike, premiumPerUnit, totalFees, contractQuantity, contractMultiplier } = parameters;
  const units = finite(contractQuantity * contractMultiplier, 'units');
  if (!Number.isSafeInteger(units) || units <= 0) throw new RangeError('Invalid units');
  const feesPerUnit = finite(totalFees / units, 'feesPerUnit');
  const netPremiumPerUnit = finite(premiumPerUnit - feesPerUnit, 'netPremiumPerUnit');
  const isCc = strategy === 'COVERED_CALL';
  const breakeven = finite((isCc ? spot : strike) - netPremiumPerUnit, 'breakeven');
  const maximumPnlPerUnit = finite(isCc ? strike - spot + netPremiumPerUnit : netPremiumPerUnit, 'maximumPnlPerUnit');
  return {
    units, feesPerUnit, netPremiumPerUnit, breakeven, maximumPnlPerUnit,
    at(terminalSpot: number): { perUnit: number; total: number } {
      finite(terminalSpot, 'terminalSpot');
      if (terminalSpot < 0) throw new RangeError('Invalid terminalSpot');
      const perUnit = finite(isCc ? Math.min(terminalSpot, strike) - spot + netPremiumPerUnit
        : netPremiumPerUnit - Math.max(strike - terminalSpot, 0), 'pnlPerUnit');
      return { perUnit, total: finite(units * perUnit, 'pnlTotal') };
    },
  };
}
