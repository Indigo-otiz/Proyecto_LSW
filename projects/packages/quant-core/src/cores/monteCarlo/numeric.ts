/** A local diagnostic; public Availability still uses the existing INVALID_DATA code. */
export class MonteCarloNumericError extends Error {
  readonly code = 'NUMERIC_ERROR';

  constructor(readonly path: string) {
    super(`Cálculo Monte Carlo no representable: ${path}`);
    this.name = 'MonteCarloNumericError';
  }
}

export function finite(value: number, path: string): number {
  if (!Number.isFinite(value)) throw new MonteCarloNumericError(path);
  return value;
}
