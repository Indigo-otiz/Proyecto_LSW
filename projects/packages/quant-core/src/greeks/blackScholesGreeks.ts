import type { ValuationInput } from '@sixseven/contracts/quant';
import { unavailable } from '@sixseven/contracts/common';
import { discountedValues } from '../pricing/blackScholes.js';
import { normalCdf, normalLogCdf } from '../math/normalCdf.js';
import { normalLogPdf } from '../math/normalPdf.js';
import { regularTheta } from './theta.js';
import type { RawGreeks } from './results.js';
import { forwardLogMoneyness } from './moneyness.js';

const logPoint = Math.log(.01);

/** Internal formulas. Every density/tail weight is included before exponentiation. */
export function regularGreeks(v: ValuationInput): RawGreeks {
  discountedValues(v); // Keep the approved shared discount/range guards.
  const T = v.timeToExpiryYears, sigma = v.volatilityAnnual;
  const sqrtT = Math.sqrt(T), w = sigma * sqrtT;
  if (!Number.isFinite(sqrtT) || !Number.isFinite(w) || w === 0) throw unavailable('INVALID_DATA');
  const m = forwardLogMoneyness(v), quotient = m / w;
  const d1 = quotient + w / 2, d2 = d1 - w;
  if (![quotient, d1, d2].every(Number.isFinite)) throw unavailable('INVALID_DATA');
  const r = v.riskFreeRateAnnual, q = v.dividendYieldAnnual;
  const logS = Math.log(v.spot), logK = Math.log(v.contract.strike);
  const logA = logS - q * T, logB = logK - r * T;
  const halfLogT = .5 * Math.log(T), logSigma = Math.log(sigma);
  const logDensity = normalLogPdf(d1);
  const call = v.contract.optionType === 'CALL';
  const direction = call ? 1 : -1;
  const logN2 = normalLogCdf(direction * d2);
  return {
    delta: direction * Math.exp(-q * T) * normalCdf(direction * d1),
    gamma: Math.exp(-q * T + logDensity - logS - (logSigma + halfLogT)),
    thetaPerDay: regularTheta(v),
    vegaPerPercentagePoint: Math.exp(logPoint + logA + logDensity + halfLogT),
    rhoPerPercentagePoint: direction * Math.exp(logPoint + Math.log(T) + logB + logN2),
  };
}
