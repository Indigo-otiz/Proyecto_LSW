import { DomainFailureSchema, type DomainFailure } from '@sixseven/contracts/common';
import { PricingResultSchema, type PricingRequest, type PricingResult } from '@sixseven/contracts/quant';
import { validatePricingRequest } from './validation.js';
import { unsupportedPricing, rangePricingResult } from './results.js';
import { expiryPrice, zeroVolatilityPrice, generalCallPrice, generalPutPrice, discountedValues } from './blackScholes.js';
import { normalizePrice } from './numericPolicy.js';

/** Prices European Call/Put options through the public Quant Core contract. */
export function priceEuropeanOption(input: PricingRequest): PricingResult | DomainFailure {
  let request: PricingRequest | undefined;
  try {
    const validated = validatePricingRequest(input);
    if ('category' in validated) return validated;
    request = validated;
    const unsupported = unsupportedPricing(request);
    if (unsupported) return unsupported;
    const { valuation } = request;
    const price = valuation.timeToExpiryYears === 0 ? expiryPrice(valuation)
      : valuation.volatilityAnnual === 0 ? zeroVolatilityPrice(valuation)
        : valuation.contract.optionType === 'CALL' ? generalCallPrice(valuation) : generalPutPrice(valuation);
    const { A, B } = valuation.timeToExpiryYears === 0
      ? { A: valuation.spot, B: valuation.contract.strike } : discountedValues(valuation);
    return normalizePrice(request, price, A, B);
  } catch (error) {
    // Internal arithmetic guards carry the existing Availability shape.
    const unavailable = PricingResultSchema.shape.result.safeParse(error);
    if (request && unavailable.success && unavailable.data.availability === 'UNAVAILABLE' && unavailable.data.reason.code === 'INVALID_DATA')
      return rangePricingResult(request);
    const failure = DomainFailureSchema.safeParse(error);
    return {
      category: 'INTERNAL',
      reasonCode: failure.success && failure.data.category === 'INTERNAL' && failure.data.reasonCode === 'NUMERICAL_INVARIANT_FAILED'
        ? 'NUMERICAL_INVARIANT_FAILED' : 'UNEXPECTED',
    };
  }
}
