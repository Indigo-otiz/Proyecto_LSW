import type { ValuationInput } from '@sixseven/contracts/quant';
import { unavailable } from '@sixseven/contracts/common';
import { normalCdf } from '../math/normalCdf.js';

function finite(...values: number[]): void {
  if (values.some(value => !Number.isFinite(value))) throw unavailable('INVALID_DATA');
}

/** Equivalent discounted terms avoid an unnecessary S/K or exp(rate*T) overflow. */
export function discountedValues(valuation: ValuationInput): { A: number; B: number } {
  const logS = Math.log(valuation.spot);
  const logK = Math.log(valuation.contract.strike);
  const rT = valuation.riskFreeRateAnnual * valuation.timeToExpiryYears;
  const qT = valuation.dividendYieldAnnual * valuation.timeToExpiryYears;
  finite(logS, logK, rT, qT);
  const logA = logS - qT;
  const logB = logK - rT;
  finite(logA, logB);
  const A = Math.exp(logA);
  const B = Math.exp(logB);
  finite(A, B); // Finite-exponent underflow to zero is permitted.
  return { A, B };
}

/** T=0 precedes every discount, logarithm, square root and volatility branch. */
export function expiryPrice(valuation: ValuationInput): number {
  const { spot, contract } = valuation;
  return contract.optionType === 'CALL' ? Math.max(spot - contract.strike, 0) : Math.max(contract.strike - spot, 0);
}

/** sigma=0,T>0: discount the deterministic terminal payoff, never compute d1/d2. */
export function zeroVolatilityPrice(valuation: ValuationInput): number {
  const { A, B } = discountedValues(valuation);
  return valuation.contract.optionType === 'CALL' ? Math.max(A - B, 0) : Math.max(B - A, 0);
}

export function standardTerms(valuation: ValuationInput) {
  const { A, B } = discountedValues(valuation);
  const sqrtT = Math.sqrt(valuation.timeToExpiryYears);
  const spread = valuation.riskFreeRateAnnual - valuation.dividendYieldAnnual;
  const drift = spread * valuation.timeToExpiryYears;
  const w = valuation.volatilityAnnual * sqrtT;
  const logMoneyness = Math.log(valuation.spot) - Math.log(valuation.contract.strike);
  finite(sqrtT, spread, drift, w, logMoneyness);
  if (w === 0) throw unavailable('INVALID_DATA'); // Positive sigma/T lost by underflow, not sigma=0.
  const numerator = logMoneyness + drift;
  finite(numerator);
  const quotient = numerator / w;
  finite(quotient);
  const d1 = quotient + w / 2;
  const d2 = d1 - w;
  finite(d1, d2);
  return { A, B, d1, d2 };
}

/** T>0,sigma>0: C=A*N(d1)-B*N(d2), continuous dividend yield explicit. */
export function generalCallPrice(valuation: ValuationInput): number {
  const { A, B, d1, d2 } = standardTerms(valuation);
  const n1 = normalCdf(d1);
  const n2 = normalCdf(d2);
  const assetTerm = A * n1;
  const strikeTerm = B * n2;
  const price = assetTerm - strikeTerm;
  finite(n1, n2, assetTerm, strikeTerm, price);
  return price;
}

/** T>0,sigma>0: P=B*N(-d2)-A*N(-d1), computed independently of Call/parity. */
export function generalPutPrice(valuation: ValuationInput): number {
  const { A, B, d1, d2 } = standardTerms(valuation);
  const n2 = normalCdf(-d2);
  const n1 = normalCdf(-d1);
  const strikeTerm = B * n2;
  const assetTerm = A * n1;
  const price = strikeTerm - assetTerm;
  finite(n2, n1, strikeTerm, assetTerm, price);
  return price;
}
