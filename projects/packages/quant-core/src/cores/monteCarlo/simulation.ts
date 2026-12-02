import { DAY_MS, MAX_HORIZON_DAYS, YEAR_MS } from './input.js';
import { finite, MonteCarloNumericError } from './numeric.js';
import { createNormalGenerator } from './random.js';

export const MONTE_CARLO_PATHS = 10_000;
export interface SimulationParameters {
  readonly spot: number;
  readonly sigma: number;
  readonly drift: number;
  readonly horizonMs: number;
  readonly seed: number;
}
export interface TerminalSimulation {
  readonly pathCount: number;
  readonly steps: number;
  readonly timeToExpiryYears: number;
  readonly terminalPrices: readonly number[];
}

/** Exact lognormal increments, in path-major order; never trims or resamples. */
export function simulateTerminalPrices(parameters: SimulationParameters): TerminalSimulation {
  const { spot, sigma, drift, horizonMs, seed } = parameters;
  for (const [name, value] of Object.entries({ spot, sigma, drift, horizonMs, seed })) finite(value, name);
  if (spot < 0 || sigma < 0 || horizonMs < 0 || horizonMs > MAX_HORIZON_DAYS * DAY_MS) {
    throw new RangeError('Invalid GBM parameters');
  }
  const normal = createNormalGenerator(seed);
  const timeToExpiryYears = horizonMs / YEAR_MS;
  const steps = Math.ceil(horizonMs / DAY_MS);
  const result = (terminalPrices: readonly number[]): TerminalSimulation =>
    ({ pathCount: MONTE_CARLO_PATHS, steps, timeToExpiryYears, terminalPrices });
  if (horizonMs === 0 || spot === 0) return result(Array<number>(MONTE_CARLO_PATHS).fill(spot));

  const initialLog = Math.log(spot);
  function price(logPrice: number): number {
    const value = finite(Math.exp(finite(logPrice, 'logPrice')), 'pathPrice');
    if (value === 0) throw new MonteCarloNumericError('pathPrice.underflow');
    return value;
  }
  if (sigma === 0) {
    // Preserve exact ties: exp(log(99)) can round below99 and falsely turn
    // a zero-drift, zero-volatility breakeven into a loss.
    if (drift === 0) return result(Array<number>(MONTE_CARLO_PATHS).fill(spot));
    const terminal = price(initialLog + finite(drift * timeToExpiryYears, 'drift*T'));
    return result(Array<number>(MONTE_CARLO_PATHS).fill(terminal));
  }
  const dt = timeToExpiryYears / steps;
  const variance = finite(sigma * sigma, 'sigmaSquared');
  const logDrift = finite((drift - variance / 2) * dt, 'logDrift');
  const diffusion = finite(sigma * Math.sqrt(dt), 'diffusion');
  const terminalPrices: number[] = [];
  for (let path = 0; path < MONTE_CARLO_PATHS; path++) {
    let logPrice = initialLog;
    let terminal = spot;
    for (let step = 0; step < steps; step++) {
      const increment = finite(logDrift + diffusion * normal(), 'increment');
      logPrice = finite(logPrice + increment, 'logPrice');
      terminal = price(logPrice); // Check every point, not just the final sample.
    }
    terminalPrices.push(terminal);
  }
  return result(terminalPrices);
}
