export interface StrikeOi {
  strike: number;
  callOi: number;
  putOi: number;
}

export interface MaxPainResult {
  maxPainStrike: number;
  cashLoss: number;
  /** Strikes tied at the minimum loss before tie-breaking, ascending. */
  tiedStrikes: number[];
  losses: { strike: number; cashLoss: number }[];
}

/** Relative tolerance so decimal strikes do not break exact ties through float rounding. */
const TOLERANCE = 1e-9;
const close = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));

/** Intrinsic value paid out at expiry if the underlying settles at `settlement`, weighted by Open Interest. */
export function cashLossAt(strikes: readonly StrikeOi[], settlement: number): number {
  let total = 0;
  for (const { strike, callOi, putOi } of strikes) {
    total += callOi * Math.max(0, settlement - strike) + putOi * Math.max(0, strike - settlement);
  }
  return total;
}

/**
 * Max Pain = candidate strike minimizing cash loss. Ties: closest to spot,
 * then the lower strike. Deterministic and independent of input order.
 */
export function computeMaxPain(strikes: readonly StrikeOi[], spot: number): MaxPainResult {
  if (strikes.length === 0) throw new RangeError('computeMaxPain requires at least one strike');
  const losses = [...strikes]
    .sort((a, b) => a.strike - b.strike)
    .map(({ strike }) => ({ strike, cashLoss: cashLossAt(strikes, strike) }));
  const minimum = Math.min(...losses.map(item => item.cashLoss));
  const tied = losses.filter(item => close(item.cashLoss, minimum));
  const nearest = Math.min(...tied.map(item => Math.abs(item.strike - spot)));
  const closest = tied.filter(item => close(Math.abs(item.strike - spot), nearest));
  const winner = closest[0] as { strike: number; cashLoss: number }; // ascending order => lowest strike
  return {
    maxPainStrike: winner.strike,
    cashLoss: winner.cashLoss,
    tiedStrikes: tied.map(item => item.strike),
    losses,
  };
}
