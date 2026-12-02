import { DomainFailureSchema, type DomainFailure } from '@sixseven/contracts/common';
import { GreeksResultSchema, type GreeksResult, type PricingRequest } from '@sixseven/contracts/quant';
import { validatePricingRequest } from '../pricing/validation.js';
import { unsupportedGreeks, rangeGreeksResult } from './results.js';
import { expiryGreeks, zeroVolatilityGreeks } from './boundaries.js';
import { regularGreeks } from './blackScholesGreeks.js';
import { normalizeGreeks } from './numericPolicy.js';

/** European BSM Call/Put sensitivities in the approved public units. */
export function calculateEuropeanOptionGreeks(input: PricingRequest): GreeksResult | DomainFailure {
  let request: PricingRequest | undefined;
  try {
    const validated = validatePricingRequest(input);
    if ('category' in validated) return validated;
    request = validated;
    const unsupported = unsupportedGreeks(request);
    if (unsupported) return unsupported;
    const { valuation } = request;
    const raw = valuation.timeToExpiryYears === 0 ? expiryGreeks(valuation)
      : valuation.volatilityAnnual === 0 ? zeroVolatilityGreeks(valuation) : regularGreeks(valuation);
    return normalizeGreeks(request, raw);
  } catch (error) {
    const absence = GreeksResultSchema.shape.result.safeParse(error);
    if (request && absence.success && absence.data.availability === 'UNAVAILABLE' && absence.data.reason.code === 'INVALID_DATA')
      return rangeGreeksResult(request);
    const failure = DomainFailureSchema.safeParse(error);
    return { category: 'INTERNAL', reasonCode: failure.success && failure.data.category === 'INTERNAL'
      && failure.data.reasonCode === 'NUMERICAL_INVARIANT_FAILED' ? 'NUMERICAL_INVARIANT_FAILED' : 'UNEXPECTED' };
  }
}
