import { it } from 'vitest';
import { PricingRequestSchema, type PricingRequest } from '@sixseven/contracts/quant';
import { priceEuropeanOption } from '@sixseven/quant-core';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js';
import { computed as priced } from '../assertions.js';
import { greekReferences, requestFor, finiteDifferenceSteps } from './fixtures.js';
import { computed, metricValue, expectClose, finiteDifferenceTolerance } from './assertions.js';

const cases = greekReferences.filter(x => ['G-ATM', 'G-Q', 'G-ITM', 'G-OTM', 'G-NEG-R'].includes(x.id));
it.each(cases)('V-BSG-7.2 secondary finite differences $id $type', row => {
  const request = requestFor(row, row.type), h = finiteDifferenceSteps;
  const price = (input: PricingRequest) => priced(priceEuropeanOption(input)).pricePerUnit;
  const shifted = (field: 'spot' | 'volatilityAnnual' | 'riskFreeRateAnnual', step: number) =>
    price({ ...request, valuation: { ...request.valuation, [field]: request.valuation[field] + step } });
  const future = (seconds: number) => {
    const { timeToExpiryYears: _time, ...valuation } = request.valuation;
    const valuationAt = new Date(Date.parse(valuation.valuationAt) + seconds * 1000).toISOString();
    return price(PricingRequestSchema.parse({ ...request, valuation: { ...valuation, valuationAt } }));
  };
  const actual = computed(calculateEuropeanOptionGreeks(request));
  const plusS = shifted('spot', h.spot), minusS = shifted('spot', -h.spot), center = price(request);
  const approximations = {
    delta: (plusS - minusS) / (2 * h.spot),
    gamma: (plusS - 2 * center + minusS) / (h.spot * h.spot),
    thetaPerDay: (future(h.timeSeconds) - future(-h.timeSeconds)) / (2 * h.timeYears * 365),
    vegaPerPercentagePoint: .01 * (shifted('volatilityAnnual', h.sigma) - shifted('volatilityAnnual', -h.sigma)) / (2 * h.sigma),
    rhoPerPercentagePoint: .01 * (shifted('riskFreeRateAnnual', h.rate) - shifted('riskFreeRateAnnual', -h.rate)) / (2 * h.rate),
  };
  for (const key of Object.keys(approximations) as (keyof typeof approximations)[])
    expectClose(metricValue(actual, key), approximations[key], finiteDifferenceTolerance);
});
