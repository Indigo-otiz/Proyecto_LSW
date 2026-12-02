import { DomainFailureSchema, type DomainFailure } from '@sixseven/contracts/common';
import { BinomialPricingResultSchema, type BinomialPricingRequest, type BinomialPricingResult } from '@sixseven/contracts/quant';
import { validateBinomialRequest } from './validation.js';
import { unsupportedBinomialPricing, rangeBinomialResult } from './results.js';
import { expiryBinomialPrice, zeroVolatilityBinomialPrice, discountedValuesBinomial } from './branches.js';
import { crrParams, backwardInductionEuropean, backwardInductionAmerican } from './kernel.js';
import { normalizeBinomialPrice } from './numericPolicy.js';

export function priceOptionBinomialCrr(input: unknown): BinomialPricingResult | DomainFailure {
  let request: BinomialPricingRequest | undefined;
  try {
    const validated = validateBinomialRequest(input);
    if ('category' in validated) return validated;
    request = validated;

    const unsupported = unsupportedBinomialPricing(request);
    if (unsupported) return unsupported;

    const { valuation, steps } = request;
    const { contract, timeToExpiryYears: T, volatilityAnnual: sigma } = valuation;
    const { optionType, exerciseStyle } = contract;

    // Branch 1: T=0 — exact intrinsic, no tree
    if (T === 0) {
      const price = expiryBinomialPrice(valuation);
      const { A, B } = discountedValuesBinomial(valuation);
      return normalizeBinomialPrice(request, price, A, B);
    }

    // Discounted reference values for numeric policy
    const { A, B } = discountedValuesBinomial(valuation);

    // Branch 2: sigma=0 — deterministic path
    if (sigma === 0) {
      const raw = zeroVolatilityBinomialPrice(valuation, steps, exerciseStyle);
      if (raw === 'RANGE') return rangeBinomialResult(request);
      return normalizeBinomialPrice(request, raw, A, B);
    }

    // Branch 3: general CRR tree
    const params = crrParams(valuation, steps);
    if (params === 'INVALID_P') return {
      category: 'VALIDATION', reasonCode: 'INVALID_INPUT',
      details: [{ path: [], code: 'INVALID_CRR_PROBABILITY', message: 'Campo inválido.' }],
    };

    const raw = exerciseStyle === 'EUROPEAN'
      ? backwardInductionEuropean(valuation.spot, contract.strike, optionType, params, steps)
      : backwardInductionAmerican(valuation.spot, contract.strike, optionType, params, steps);

    if (raw === 'RANGE') return rangeBinomialResult(request);
    return normalizeBinomialPrice(request, raw, A, B);
  } catch (error) {
    const unavailable = BinomialPricingResultSchema.shape.result.safeParse(error);
    if (request && unavailable.success && unavailable.data.availability === 'UNAVAILABLE' && unavailable.data.reason.code === 'INVALID_DATA')
      return rangeBinomialResult(request);
    const failure = DomainFailureSchema.safeParse(error);
    return {
      category: 'INTERNAL',
      reasonCode: failure.success && failure.data.category === 'INTERNAL' && failure.data.reasonCode === 'NUMERICAL_INVARIANT_FAILED'
        ? 'NUMERICAL_INVARIANT_FAILED' : 'UNEXPECTED',
    };
  }
}
