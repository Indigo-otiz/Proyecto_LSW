import { unavailable } from '@sixseven/contracts/common';
import type { ValuationInput } from '@sixseven/contracts/quant';

/** Positive binary64 ratios: preserve neighboring values without forming S/K. */
export function stableLogRatio(numerator: number, denominator: number): number {
  const logNumerator = Math.log(numerator), logDenominator = Math.log(denominator);
  const ratio = numerator >= denominator / 2 && numerator / 2 <= denominator
    ? Math.log1p((numerator - denominator) / denominator) : logNumerator - logDenominator;
  if (![logNumerator, logDenominator, ratio].every(Number.isFinite)) throw unavailable('INVALID_DATA');
  return ratio;
}

/** Single ordered moneyness policy for regular and zero-volatility Greeks. */
export function forwardLogMoneyness(v: ValuationInput): number {
  const ell = stableLogRatio(v.spot, v.contract.strike);
  const spread = v.riskFreeRateAnnual - v.dividendYieldAnnual;
  const drift = spread * v.timeToExpiryYears;
  const m = ell + drift;
  if (![spread, drift, m].every(Number.isFinite)) throw unavailable('INVALID_DATA');
  return m;
}
