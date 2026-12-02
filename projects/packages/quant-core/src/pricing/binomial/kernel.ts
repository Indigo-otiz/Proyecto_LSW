import type { ValuationInput } from '@sixseven/contracts/quant';

type OptionType = 'CALL' | 'PUT';

export type CrrParams = { dt: number; u: number; d: number; p: number; df: number };

function payoff(spot: number, strike: number, optionType: OptionType): number {
  return optionType === 'CALL' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
}

/**
 * D1: CRR parameters. d = 1/u exactly (u*d === 1 in double).
 * Returns 'INVALID_P' when p ∉ (0,1) or p is non-finite (D7).
 */
export function crrParams(valuation: ValuationInput, steps: number): CrrParams | 'INVALID_P' {
  const { volatilityAnnual: sigma, riskFreeRateAnnual: r, dividendYieldAnnual: q, timeToExpiryYears: T } = valuation;
  const dt = T / steps;
  const u = Math.exp(sigma * Math.sqrt(dt));
  const d = 1 / u;
  const p = (Math.exp((r - q) * dt) - d) / (u - d);
  const df = Math.exp(-r * dt);
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return 'INVALID_P';
  return { dt, u, d, p, df };
}

/**
 * D4: EUROPEAN backward induction. Rolling array of N+1 values.
 * Returns 'RANGE' if any intermediate V[j] or the final price is non-finite.
 */
export function backwardInductionEuropean(
  spot: number,
  strike: number,
  optionType: OptionType,
  params: CrrParams,
  steps: number,
): number | 'RANGE' {
  const { u, p, df } = params;
  const q1 = 1 - p;

  // Initialize terminal layer k=N
  const V = new Array<number>(steps + 1);
  for (let j = 0; j <= steps; j++) {
    const nodeSpot = spot * Math.pow(u, steps - 2 * j);
    if (!Number.isFinite(nodeSpot)) return 'RANGE';
    V[j] = payoff(nodeSpot, strike, optionType);
    if (!Number.isFinite(V[j]!)) return 'RANGE';
  }

  // Backward induction
  for (let k = steps - 1; k >= 0; k--) {
    for (let j = 0; j <= k; j++) {
      V[j] = df * (p * V[j]! + q1 * V[j + 1]!);
      if (!Number.isFinite(V[j]!)) return 'RANGE';
    }
  }

  const price = V[0]!;
  if (!Number.isFinite(price)) return 'RANGE';
  return price;
}

/**
 * D5: AMERICAN backward induction. Same as European but applies early exercise at each node.
 * Returns 'RANGE' if any intermediate V[j] or the final price is non-finite.
 */
export function backwardInductionAmerican(
  spot: number,
  strike: number,
  optionType: OptionType,
  params: CrrParams,
  steps: number,
): number | 'RANGE' {
  const { u, p, df } = params;
  const q1 = 1 - p;

  // Initialize terminal layer k=N
  const V = new Array<number>(steps + 1);
  for (let j = 0; j <= steps; j++) {
    const nodeSpot = spot * Math.pow(u, steps - 2 * j);
    if (!Number.isFinite(nodeSpot)) return 'RANGE';
    V[j] = payoff(nodeSpot, strike, optionType);
    if (!Number.isFinite(V[j]!)) return 'RANGE';
  }

  // Backward induction with early exercise
  for (let k = steps - 1; k >= 0; k--) {
    for (let j = 0; j <= k; j++) {
      const nodeSpot = spot * Math.pow(u, k - 2 * j);
      if (!Number.isFinite(nodeSpot)) return 'RANGE';
      const continuation = df * (p * V[j]! + q1 * V[j + 1]!);
      if (!Number.isFinite(continuation)) return 'RANGE';
      const intrinsic = payoff(nodeSpot, strike, optionType);
      V[j] = Math.max(intrinsic, continuation);
    }
  }

  const price = V[0]!;
  if (!Number.isFinite(price)) return 'RANGE';
  return price;
}
