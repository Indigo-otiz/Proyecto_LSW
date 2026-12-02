import type { ValuationInput } from '@sixseven/contracts/quant';
import { jointTheta, ThetaArithmetic, type Binary } from './thetaArithmetic.js';

function weights(a: ThetaArithmetic, v: ValuationInput) {
  const S = a.from(v.spot), K = a.from(v.contract.strike);
  const q = a.from(v.dividendYieldAnnual), r = a.from(v.riskFreeRateAnnual), T = a.from(v.timeToExpiryYears);
  const discountA = a.exp(a.neg(a.mul(q, T)));
  const A = a.mul(S, discountA);
  const B = v.spot === v.contract.strike && v.dividendYieldAnnual === v.riskFreeRateAnnual
    ? A : a.mul(K, a.exp(a.neg(a.mul(r, T))));
  const qA = a.mul(q, A), rB = a.mul(r, B);
  const difference = v.dividendYieldAnnual === v.riskFreeRateAnnual
    ? a.mul(a.mul(q, a.sub(S, K)), discountA)
    : a.sub(qA, rB);
  return { S, K, A, B, q, r, qA, rB, difference, T };
}

export function deterministicTheta(v: ValuationInput): number {
  return jointTheta(a => {
    const { difference } = weights(a, v);
    return a.div(v.contract.optionType === 'CALL' ? difference : a.neg(difference), a.from(365));
  });
}
/** D5's operational tie selects a directional formula; certify its value
 * from original inputs while leaving classification and exact zeros intact. */
export function forwardTieThetaEnclosure(a: ThetaArithmetic, v: ValuationInput): Binary {
  const call = v.contract.optionType === 'CALL';
  if (!(call ? v.dividendYieldAnnual > v.riskFreeRateAnnual : v.riskFreeRateAnnual > v.dividendYieldAnnual)) return a.from(0);
  const q = a.from(v.dividendYieldAnnual), r = a.from(v.riskFreeRateAnnual), T = a.from(v.timeToExpiryYears);
  const A = a.mul(a.from(v.spot), a.exp(a.neg(a.mul(q, T))));
  return a.div(a.mul(call ? a.sub(q, r) : a.sub(r, q), A), a.from(365));
}
export function forwardTieTheta(v: ValuationInput): number {
  return jointTheta(a => forwardTieThetaEnclosure(a, v));
}
/** Private, auditable enclosure of the real BSM expression over exact original
 * binary64 inputs. No rounded m, argument or normal approximation is promoted.
 */
export function regularThetaEnclosure(a: ThetaArithmetic, v: ValuationInput) {
  const call = v.contract.optionType === 'CALL';
  const terms = weights(a, v);
  const { S, K, A, B, q, r, qA, rB, difference, T } = terms;
  const M = a.add(a.logRatio(S, K), a.mul(a.sub(r, q), T)), sigma = a.from(v.volatilityAnnual);
  const squaredWidth = a.mul(a.square(sigma), T);
  const W = a.mul(sigma, a.sqrt(T)), c = a.div(M, W), halfSquaredWidth = a.div(squaredWidth, a.from(2));
  // Equivalent exact-input numerators retain an exactly zero d1/d2 instead of
  // subtracting two correlated root enclosures around that zero.
  const d1 = a.div(a.add(M, halfSquaredWidth), W), d2 = a.div(a.sub(M, halfSquaredWidth), W);
  const anchor = a.cdf(call ? d2 : a.neg(d1));
  const anchorCarry = a.mul(call ? difference : a.neg(difference), anchor);
  const variation = a.add(a.div(a.absolute(M), a.from(2)), a.div(squaredWidth, a.from(8)));
  let annual: Binary;
  if (a.atMost(variation, a.from(.5))) {
    const F = a.localNormalFactor(M, squaredWidth);
    const shift = a.exp(a.neg(a.add(a.div(M, a.from(2)), a.div(squaredWidth, a.from(8)))));
    const diffusionCoefficient = a.div(shift, a.mul(a.from(2), T));
    const common = a.mul(W, a.pdf(c));
    // Factor common monetary/width/PDF terms before subtracting near-equal
    // coefficients. I=W*phi(c)*F, phi(d1)=phi(c)*shift, diffusion=W/(2T).
    const local = call
      ? a.mul(A, a.sub(a.mul(q, F), diffusionCoefficient))
      : A === B
        ? a.mul(A, a.sub(a.mul(r, F), diffusionCoefficient))
        : a.sub(a.mul(rB, F), a.mul(A, diffusionCoefficient));
    annual = a.add(anchorCarry, a.mul(common, local));
  } else {
    const interval = a.atMost(a.from(0), M) ? a.sub(a.cdf(a.neg(d2)), a.cdf(a.neg(d1))) : a.sub(a.cdf(d1), a.cdf(d2));
    const carry = a.add(anchorCarry, a.mul(call ? qA : rB, interval));
    const diffusion = a.div(a.mul(a.mul(A, a.pdf(d1)), W), a.mul(a.from(2), T));
    annual = a.sub(carry, diffusion);
  }
  return { ...terms, M, W, squaredWidth, c, d1, d2, annual, daily: a.div(annual, a.from(365)) };
}
export function regularTheta(v: ValuationInput): number {
  return jointTheta(a => regularThetaEnclosure(a, v).daily);
}
