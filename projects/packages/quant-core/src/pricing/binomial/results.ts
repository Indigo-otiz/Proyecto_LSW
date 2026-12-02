import { unavailable, type ResultContext } from '@sixseven/contracts/common';
import { BinomialPricingResultSchema, type BinomialPricingRequest, type BinomialPricingResult } from '@sixseven/contracts/quant';

export const algorithmProvenance = Object.freeze({ kind: 'ALGORITHM', algorithmId: 'BINOMIAL_CRR', algorithmVersion: '1.0.0' } as const);

export function pricingResultBinomial(request: BinomialPricingRequest, result: BinomialPricingResult['result'], provenance: ResultContext['calculationProvenance']): BinomialPricingResult {
  const { valuation } = request;
  return BinomialPricingResultSchema.parse({
    context: {
      inputId: valuation.inputId,
      inputRef: { kind: 'OPTION_CONTRACT', id: valuation.contract.contractId },
      instrument: { underlyingSymbol: valuation.contract.underlyingSymbol },
      valuationAt: valuation.valuationAt, currency: valuation.contract.currency,
      contractVersion: request.contractVersion, calculationProvenance: provenance,
    },
    result,
  });
}

export function rangeBinomialResult(request: BinomialPricingRequest): BinomialPricingResult {
  return pricingResultBinomial(request, { availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } }, algorithmProvenance);
}

export function availableBinomialResult(request: BinomialPricingRequest, pricePerUnit: number, warnings: string[] = []): BinomialPricingResult {
  const { valuation } = request;
  return pricingResultBinomial(request, {
    availability: 'AVAILABLE', reason: null,
    value: {
      pricePerUnit,
      assumptions: {
        volatilityAnnual: valuation.volatilityAnnual, riskFreeRateAnnual: valuation.riskFreeRateAnnual,
        dividendYieldAnnual: valuation.dividendYieldAnnual, timeToExpiryYears: valuation.timeToExpiryYears,
        effectiveSteps: request.steps,
      },
      warnings,
    },
  }, algorithmProvenance);
}

export function unsupportedBinomialPricing(request: BinomialPricingRequest): BinomialPricingResult | undefined {
  if (request.modelId !== 'BINOMIAL_CRR')
    return pricingResultBinomial(request, unavailable('UNSUPPORTED_MODEL'), { kind: 'NONE', reason: 'NOT_IMPLEMENTED' });
  return undefined;
}
