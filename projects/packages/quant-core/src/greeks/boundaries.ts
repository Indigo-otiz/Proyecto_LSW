import { unavailable } from '@sixseven/contracts/common';
import type { ValuationInput } from '@sixseven/contracts/quant';
import { discountedValues } from '../pricing/blackScholes.js';
import { normalLogPdf } from '../math/normalPdf.js';
import { inapplicableGreek, type RawGreeks } from './results.js';
import { forwardLogMoneyness } from './moneyness.js';
import { deterministicTheta, forwardTieTheta } from './theta.js';

/** Exact predicate: no epsilon and no discounted-value subtraction. */
export function classifyLogMoneyness(m: number): -1 | 0 | 1 {
  if (!Number.isFinite(m)) throw unavailable('INVALID_DATA');
  return m > 0 ? 1 : m < 0 ? -1 : 0;
}
export function forwardClassification(v: ValuationInput): -1 | 0 | 1 {
  return classifyLogMoneyness(forwardLogMoneyness(v));
}

export function expiryGreeks(v: ValuationInput): RawGreeks {
  const call = v.contract.optionType === 'CALL';
  const atStrike = v.spot === v.contract.strike;
  return {
    delta: atStrike ? inapplicableGreek() : call ? v.spot > v.contract.strike ? 1 : 0 : v.spot < v.contract.strike ? -1 : 0,
    gamma: atStrike ? inapplicableGreek() : 0,
    thetaPerDay: inapplicableGreek(true), vegaPerPercentagePoint: 0, rhoPerPercentagePoint: 0,
  };
}
export function zeroVolatilityGreeks(v: ValuationInput): RawGreeks {
  discountedValues(v); // Preserve the approved common discount/range guards.
  const m = forwardLogMoneyness(v);
  const branch = classifyLogMoneyness(m);
  const T = v.timeToExpiryYears, r = v.riskFreeRateAnnual, q = v.dividendYieldAnnual;
  const logA = Math.log(v.spot) - q * T, logB = Math.log(v.contract.strike) - r * T;
  const call = v.contract.optionType === 'CALL';
  if (branch === 0) {
    const activeAdvance = call ? q - r : r - q;
    return {
      delta: inapplicableGreek(), gamma: inapplicableGreek(), rhoPerPercentagePoint: inapplicableGreek(),
      vegaPerPercentagePoint: Math.exp(Math.log(.01) + logA + .5 * Math.log(T) + normalLogPdf(0)),
      thetaPerDay: activeAdvance > 0 ? forwardTieTheta(v) : 0,
    };
  }
  const active = call ? branch > 0 : branch < 0;
  return {
    delta: active ? (call ? 1 : -1) * Math.exp(-q * T) : 0,
    gamma: 0, vegaPerPercentagePoint: 0,
    thetaPerDay: active ? deterministicTheta(v) : 0,
    rhoPerPercentagePoint: active ? (call ? 1 : -1) * Math.exp(Math.log(.01) + Math.log(T) + logB) : 0,
  };
}
