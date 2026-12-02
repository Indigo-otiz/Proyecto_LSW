import { unavailable, type ResultContext } from '@sixseven/contracts/common';
import { PricingResultSchema, type PricingRequest, type PricingResult } from '@sixseven/contracts/quant';

export const algorithmProvenance = Object.freeze({ kind: 'ALGORITHM', algorithmId: 'BLACK_SCHOLES_MERTON', algorithmVersion: '1.0.0' } as const);
export const rangeMessage = 'Resultado fuera del rango numérico representable.';

export function rangePricingResult(request: PricingRequest): PricingResult {
  return pricingResult(request, { availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA', message: rangeMessage } }, algorithmProvenance);
}

export function availablePricingResult(request: PricingRequest, pricePerUnit: number, warnings: string[] = []): PricingResult {
  const { valuation } = request;
  return pricingResult(request, {
    availability: 'AVAILABLE', reason: null,
    value: {
      pricePerUnit,
      assumptions: {
        volatilityAnnual: valuation.volatilityAnnual, riskFreeRateAnnual: valuation.riskFreeRateAnnual,
        dividendYieldAnnual: valuation.dividendYieldAnnual, timeToExpiryYears: valuation.timeToExpiryYears,
      }, warnings,
    },
  }, algorithmProvenance);
}

export function pricingResult(request: PricingRequest, result: PricingResult['result'], provenance: ResultContext['calculationProvenance']): PricingResult {
  const { valuation } = request;
  return PricingResultSchema.parse({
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

/** Support checks follow validation and precede every mathematical branch. */
export function unsupportedPricing(request: PricingRequest): PricingResult | undefined {
  if (request.modelId !== 'BLACK_SCHOLES') return pricingResult(request, unavailable('UNSUPPORTED_MODEL'), { kind: 'NONE', reason: 'NOT_IMPLEMENTED' });
  if (request.valuation.contract.exerciseStyle !== 'EUROPEAN') return pricingResult(request, unavailable('NOT_APPLICABLE'), { kind: 'NONE', reason: 'NOT_APPLICABLE' });
  return undefined;
}
