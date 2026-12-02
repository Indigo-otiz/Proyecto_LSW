import { it, expect } from 'vitest';
import { available } from '@sixseven/contracts/common';
import { GreeksResultSchema, GREEK_UNITS, type PricingRequest } from '@sixseven/contracts/quant';
import { greeksResult, unsupportedGreeks, inapplicableGreek, rangeGreek, rangeGreeksResult, greeksProvenance } from '../../../projects/packages/quant-core/src/greeks/results.js';
import { requestFor, metricNames } from './fixtures.js';

it('V-BSG-3.2 deterministic context preserves F0.1 correlations with fixed Greek provenance', () => {
  const request = requestFor();
  const payload = { delta: available(.5), gamma: available(.02), thetaPerDay: available(-.05), vegaPerPercentagePoint: available(.3), rhoPerPercentagePoint: available(.2), units: GREEK_UNITS };
  const result = greeksResult(request, available(payload));
  expect(result.context).toEqual({
    inputId: request.valuation.inputId, inputRef: { kind: 'OPTION_CONTRACT', id: request.valuation.contract.contractId },
    instrument: { underlyingSymbol: 'SPY' }, valuationAt: request.valuation.valuationAt, currency: 'USD',
    contractVersion: '1.0.0', calculationProvenance: greeksProvenance,
  });
  expect(greeksResult(request, available(payload))).toEqual(result);
  expect(Object.isFrozen(greeksProvenance)).toBe(true);
  expect(result.context).not.toHaveProperty('modelId');
  expect(result.result.value).not.toHaveProperty('warnings');
  expect(result.result.value).not.toHaveProperty('assumptions');
});
it('V-BSG-3.2 unsupported model precedes AMERICAN and expiry without algorithm execution', () => {
  const request = requestFor({ S: 100, K: 100, T: 0, r: 0, q: 0, sigma: 0 });
  const american: PricingRequest = { ...request, valuation: { ...request.valuation, contract: { ...request.valuation.contract, exerciseStyle: 'AMERICAN' } } };
  const result = unsupportedGreeks(american)!;
  expect(result.result).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE' } });
  expect(result.context.calculationProvenance).toEqual({ kind: 'NONE', reason: 'NOT_APPLICABLE' });
  const unknown = unsupportedGreeks({ ...american, modelId: 'UNKNOWN' })!;
  expect(unknown.result.reason?.code).toBe('UNSUPPORTED_MODEL');
  expect(unknown.context.calculationProvenance).toEqual({ kind: 'NONE', reason: 'NOT_IMPLEMENTED' });
  expect(unsupportedGreeks(request)).toBeUndefined();
});
it('V-BSG-3.3/3.4 one or all absent metrics preserve a valid AVAILABLE payload', () => {
  for (const count of [1, 3, 5]) {
    const payload = { delta: available(.5), gamma: available(.02), thetaPerDay: available(-.05), vegaPerPercentagePoint: available(.3), rhoPerPercentagePoint: available(.2), units: GREEK_UNITS };
    for (const key of metricNames.slice(0, count)) payload[key] = inapplicableGreek();
    const result = greeksResult(requestFor(), available(payload));
    expect(GreeksResultSchema.safeParse(result).success).toBe(true);
    expect(result.result.availability).toBe('AVAILABLE');
    for (const key of metricNames.slice(0, count)) expect(result.result.value![key]).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_APPLICABLE' } });
  }
});
it('V-BSG-3.4 typed mathematical absence and range retain distinct fixed messages', () => {
  expect(inapplicableGreek().reason?.message).toBe('Derivada clásica no definida en esta frontera.');
  expect(inapplicableGreek(true).reason?.message).toBe('Avance temporal fuera del dominio de valuación.');
  expect(rangeGreek().reason?.code).toBe('INVALID_DATA');
  expect(rangeGreeksResult(requestFor()).result).toEqual(rangeGreek());
  expect(rangeGreeksResult(requestFor()).context.calculationProvenance).toEqual(greeksProvenance);
});
it('V-BSG-3.3 strict result shape rejects extra metadata and inconsistent availability', () => {
  const result = rangeGreeksResult(requestFor());
  expect(GreeksResultSchema.safeParse({ ...result, context: { ...result.context, modelId: 'BLACK_SCHOLES' } }).success).toBe(false);
  expect(GreeksResultSchema.safeParse({ ...result, result: { availability: 'AVAILABLE', value: null, reason: null } }).success).toBe(false);
});
