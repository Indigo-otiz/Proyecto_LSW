import { unavailable, type ResultContext } from '@sixseven/contracts/common';
import { GreeksResultSchema, type GreeksResult, type PricingRequest } from '@sixseven/contracts/quant';
import { rangeMessage } from '../pricing/results.js';

export type GreeksPayload = NonNullable<GreeksResult['result']['value']>;
export type GreekMetric = Exclude<keyof GreeksPayload, 'units'>;
export type GreekValue = GreeksPayload['delta'];
export type RawGreeks = Record<GreekMetric, number | GreekValue>;
export const metricNames = ['delta', 'gamma', 'thetaPerDay', 'vegaPerPercentagePoint', 'rhoPerPercentagePoint'] as const;
export const greeksProvenance = Object.freeze({
  kind: 'ALGORITHM', algorithmId: 'BLACK_SCHOLES_MERTON_GREEKS', algorithmVersion: '1.0.0',
} as const);

export function greeksResult(request: PricingRequest, result: GreeksResult['result'],
  provenance: ResultContext['calculationProvenance'] = greeksProvenance): GreeksResult {
  const { valuation } = request;
  return GreeksResultSchema.parse({
    context: {
      inputId: valuation.inputId, inputRef: { kind: 'OPTION_CONTRACT', id: valuation.contract.contractId },
      instrument: { underlyingSymbol: valuation.contract.underlyingSymbol },
      valuationAt: valuation.valuationAt, currency: valuation.contract.currency,
      contractVersion: request.contractVersion, calculationProvenance: provenance,
    }, result,
  });
}
export function rangeGreeksResult(request: PricingRequest): GreeksResult {
  return greeksResult(request, { availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA', message: rangeMessage } });
}
export function rangeGreek(): GreekValue {
  return { availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA', message: rangeMessage } };
}
export function inapplicableGreek(temporal = false): GreekValue {
  return { availability: 'UNAVAILABLE', value: null, reason: {
    code: 'NOT_APPLICABLE', message: temporal ? 'Avance temporal fuera del dominio de valuación.' : 'Derivada clásica no definida en esta frontera.',
  } };
}
export function unsupportedGreeks(request: PricingRequest): GreeksResult | undefined {
  if (request.modelId !== 'BLACK_SCHOLES')
    return greeksResult(request, unavailable('UNSUPPORTED_MODEL'), { kind: 'NONE', reason: 'NOT_IMPLEMENTED' });
  if (request.valuation.contract.exerciseStyle !== 'EUROPEAN')
    return greeksResult(request, unavailable('NOT_APPLICABLE'), { kind: 'NONE', reason: 'NOT_APPLICABLE' });
  return undefined;
}
