import type { DomainFailure } from '@sixseven/contracts/common';

const halfLogTwoPi = .5 * Math.log(2 * Math.PI);

/** Internal log-density; a zero isolated density must not erase a weighted Greek. */
export function normalLogPdf(x: number): number {
  if (Number.isNaN(x)) throw { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' } satisfies DomainFailure;
  // Divide first, avoiding a needless x*x overflow. -Infinity means a final tail limit.
  return -(x / 2) * x - halfLogTwoPi;
}

/** Isolated density only. Greeks use the log-density before applying their weights. */
export function normalPdf(x: number): number {
  const logDensity = normalLogPdf(x);
  return Math.abs(x) >= 40 ? 0 : Math.exp(logDensity);
}
