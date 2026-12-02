import type { DomainFailure } from '@sixseven/contracts/common';
import type { PricingRequest, PricingResult } from '@sixseven/contracts/quant';
import { availablePricingResult, rangePricingResult } from './results.js';

/** Internal post-calculation policy; no test tolerances or financial caps. */
export function normalizePrice(request: PricingRequest, price: number, A: number, B: number): PricingResult | DomainFailure {
  if (![price, A, B].every(Number.isFinite)) return rangePricingResult(request);
  const failure: DomainFailure = { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' };
  if (A < 0 || B < 0) return failure;
  const epsilonRound = (64 * Number.EPSILON) * Math.max(A, B);
  if (price < -epsilonRound) return failure;
  if (price < 0) return availablePricingResult(request, 0, ['ROUNDING_TO_ZERO']);
  const upper = request.valuation.contract.optionType === 'CALL' ? A : B;
  // Subtraction avoids overflowing upper+epsilonRound near Number.MAX_VALUE.
  if (price - upper > epsilonRound) return failure;
  return availablePricingResult(request, price === 0 ? 0 : price);
}
