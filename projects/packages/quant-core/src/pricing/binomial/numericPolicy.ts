import type { DomainFailure } from '@sixseven/contracts/common';
import type { BinomialPricingRequest, BinomialPricingResult } from '@sixseven/contracts/quant';
import { availableBinomialResult, rangeBinomialResult } from './results.js';

/** Replicates BSM numeric policy (D10) for the Binomial result. */
export function normalizeBinomialPrice(request: BinomialPricingRequest, price: number, A: number, B: number): BinomialPricingResult | DomainFailure {
  if (![price, A, B].every(Number.isFinite)) return rangeBinomialResult(request);
  const failure: DomainFailure = { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' };
  if (A < 0 || B < 0) return failure;
  const epsilonRound = (64 * Number.EPSILON) * Math.max(A, B);
  if (price < -epsilonRound) return failure;
  if (price < 0) return availableBinomialResult(request, 0, ['ROUNDING_TO_ZERO']);
  const upper = request.valuation.contract.optionType === 'CALL' ? A : B;
  if (price - upper > epsilonRound) return failure;
  return availableBinomialResult(request, price === 0 ? 0 : price);
}
