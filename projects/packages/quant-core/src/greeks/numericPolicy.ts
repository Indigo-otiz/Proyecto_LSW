import { available, type DomainFailure } from '@sixseven/contracts/common';
import { GREEK_UNITS, GreekNumberSchema, type PricingRequest, type GreeksResult } from '@sixseven/contracts/quant';
import { greeksResult, metricNames, rangeGreek, type GreekValue, type RawGreeks, type GreeksPayload } from './results.js';

export type SignedLog = { sign: -1 | 0 | 1; logMagnitude: number };

/** Pair reduction in descending magnitude, stable ties in original formula order. */
export function signedLogSum(terms: readonly SignedLog[]): number {
  if (terms.some(term => Number.isNaN(term.logMagnitude))) return NaN;
  const ordered = terms.map((term, index) => ({ ...term, index }))
    .filter(term => term.sign !== 0 && term.logMagnitude !== -Infinity)
    .sort((left, right) => right.logMagnitude - left.logMagnitude || left.index - right.index);
  let sum: SignedLog = { sign: 0, logMagnitude: -Infinity };
  for (const term of ordered) {
    if (sum.sign === 0) { sum = term; continue; }
    const high = sum.logMagnitude >= term.logMagnitude ? sum : term;
    const low = high === sum ? term : sum;
    if (high.sign !== low.sign && high.logMagnitude === low.logMagnitude) {
      sum = { sign: 0, logMagnitude: -Infinity };
    } else {
      const difference = low.logMagnitude - high.logMagnitude;
      const correction = high.sign === low.sign
        ? Math.log1p(Math.exp(difference)) : Math.log(-Math.expm1(difference));
      sum = { sign: high.sign, logMagnitude: high.logMagnitude + correction };
    }
  }
  if (sum.sign === 0) return 0;
  const value = sum.sign * Math.exp(sum.logMagnitude);
  return value === 0 ? 0 : value;
}

export function normalizeMetric(value: number | GreekValue): GreekValue {
  if (typeof value !== 'number') return GreekNumberSchema.parse(value);
  return Number.isFinite(value) ? available(value === 0 ? 0 : value) : rangeGreek();
}

/** Mathematical bounds are exact runtime checks; test tolerances never enter here. */
export function normalizeGreeks(request: PricingRequest, raw: RawGreeks): GreeksResult | DomainFailure {
  const payload = { units: GREEK_UNITS } as GreeksPayload;
  for (const key of metricNames) payload[key] = normalizeMetric(raw[key]);
  const E = request.valuation.timeToExpiryYears === 0 ? 1
    : Math.exp(-request.valuation.dividendYieldAnnual * request.valuation.timeToExpiryYears);
  const call = request.valuation.contract.optionType === 'CALL';
  const delta = payload.delta, gamma = payload.gamma, vega = payload.vegaPerPercentagePoint, rho = payload.rhoPerPercentagePoint;
  if (delta.availability === 'AVAILABLE' && (call ? delta.value < 0 || delta.value > E : delta.value < -E || delta.value > 0)
    || gamma.availability === 'AVAILABLE' && gamma.value < 0
    || vega.availability === 'AVAILABLE' && vega.value < 0
    || rho.availability === 'AVAILABLE' && (call ? rho.value < 0 : rho.value > 0))
    return { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' };
  return greeksResult(request, available(payload));
}
