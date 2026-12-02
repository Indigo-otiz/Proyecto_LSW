import type { ValuationInput } from '@sixseven/contracts/quant';

type OptionType = 'CALL' | 'PUT';
type ExerciseStyle = 'EUROPEAN' | 'AMERICAN';

function payoff(spot: number, strike: number, optionType: OptionType): number {
  return optionType === 'CALL' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
}

/** T=0 branch: exact intrinsic, no tree, no discounting. */
export function expiryBinomialPrice(valuation: ValuationInput): number {
  return payoff(valuation.spot, valuation.contract.strike, valuation.contract.optionType);
}

/** A = spot*exp(-q*T), B = strike*exp(-r*T). For T=0: A=spot, B=strike. */
export function discountedValuesBinomial(valuation: ValuationInput): { A: number; B: number } {
  const { spot, contract: { strike }, riskFreeRateAnnual: r, dividendYieldAnnual: q, timeToExpiryYears: T } = valuation;
  if (T === 0) return { A: spot, B: strike };
  return { A: spot * Math.exp(-q * T), B: strike * Math.exp(-r * T) };
}

/**
 * sigma=0, T>0 branch: deterministic risk-neutral path S(t_k) = spot * exp((r-q)*k*dt).
 * EUROPEAN: terminal payoff discounted. AMERICAN: backward induction O(N) time, O(1) space.
 * Returns 'RANGE' if any intermediate value is non-finite.
 */
export function zeroVolatilityBinomialPrice(
  valuation: ValuationInput,
  steps: number,
  exerciseStyle: ExerciseStyle,
): number | 'RANGE' {
  const { spot, contract, riskFreeRateAnnual: r, dividendYieldAnnual: q, timeToExpiryYears: T } = valuation;
  const { strike, optionType } = contract;
  const dt = T / steps;
  const dfStep = Math.exp(-r * dt);

  if (!Number.isFinite(dfStep)) return 'RANGE';

  if (exerciseStyle === 'EUROPEAN') {
    const ST = spot * Math.exp((r - q) * T);
    if (!Number.isFinite(ST)) return 'RANGE';
    const p = payoff(ST, strike, optionType);
    const price = Math.exp(-r * T) * p;
    if (!Number.isFinite(price)) return 'RANGE';
    return price;
  }

  // AMERICAN: backward induction over N+1 deterministic nodes
  const rqDt = (r - q) * dt;
  if (!Number.isFinite(rqDt)) return 'RANGE';

  // Terminal node: k = steps
  const ST = spot * Math.exp(rqDt * steps);
  if (!Number.isFinite(ST)) return 'RANGE';
  let V = payoff(ST, strike, optionType);

  for (let k = steps - 1; k >= 0; k--) {
    const Sk = spot * Math.exp(rqDt * k);
    if (!Number.isFinite(Sk)) return 'RANGE';
    const continuation = dfStep * V;
    if (!Number.isFinite(continuation)) return 'RANGE';
    const intrinsic = payoff(Sk, strike, optionType);
    V = Math.max(intrinsic, continuation);
  }

  if (!Number.isFinite(V)) return 'RANGE';
  return V;
}
