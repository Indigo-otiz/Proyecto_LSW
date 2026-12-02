import { it, expect } from 'vitest';
import { PricingRequestSchema, type PricingRequest } from '@sixseven/contracts/quant';
import { priceEuropeanOption } from '../../projects/packages/quant-core/src/pricing/priceEuropeanOption.js';
import { normalizePrice } from '../../projects/packages/quant-core/src/pricing/numericPolicy.js';
import { pricingReferences, rangeReferences, invalidRequests, policyReferences, requestFor, rawRequest } from './fixtures.js';
import { computed } from './assertions.js';

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}
const fixedCases: { id: string; input: unknown }[] = [
  ...pricingReferences.flatMap(fixture => (['CALL', 'PUT'] as const).map(type => ({ id: `${fixture.id}-${type}`, input: requestFor(fixture, type) }))),
  ...rangeReferences.flatMap(fixture => fixture.types.map(type => ({ id: `${fixture.id}-${type}`, input: requestFor(fixture, type) }))),
  ...invalidRequests.map(x => ({ id: x.id, input: x.input })),
];
it.each(fixedCases)('V-BSP-7.3 frozen input determinism $id', ({ input }) => {
  const before = structuredClone(input);
  const frozen = deepFreeze(input) as PricingRequest;
  const first = priceEuropeanOption(frozen);
  expect(priceEuropeanOption(frozen)).toStrictEqual(first);
  expect(frozen).toStrictEqual(before);
});
it('V-BSP-7.3 unavailable support is deterministic and does not mutate input', () => {
  const inputs = [
    { ...requestFor(), modelId: 'UNSUPPORTED_MODEL' },
    PricingRequestSchema.parse({ ...rawRequest(), valuation: { ...rawRequest().valuation, contract: { ...rawRequest().valuation.contract, exerciseStyle: 'AMERICAN' } } }),
  ];
  for (const input of inputs) {
    const before = structuredClone(input); deepFreeze(input);
    expect(priceEuropeanOption(input)).toStrictEqual(priceEuropeanOption(input));
    expect(input).toStrictEqual(before);
  }
});
it.each(['CALL', 'PUT'] as const)('V-BSP-7.3 multiplier and references do not scale %s unit pricing', type => {
  const base = requestFor(pricingReferences[0], type);
  const changed = PricingRequestSchema.parse({ ...base, valuation: {
    ...base.valuation, inputId: '10000000-0000-4000-8000-000000000002',
    contract: { ...base.valuation.contract, multiplier: 100, contractId: '10000000-0000-4000-8000-000000000003' },
  } });
  const original = computed(priceEuropeanOption(base)); const outcome = priceEuropeanOption(changed);
  expect(computed(outcome)).toStrictEqual(original);
  if ('category' in outcome) throw new Error(outcome.reasonCode);
  expect(outcome.context.inputId).toBe(changed.valuation.inputId);
  expect(outcome.context.inputRef.id).toBe(changed.valuation.contract.contractId);
});
it('V-BSP-7.3 equivalent offsets and redundant time keep normalized assumptions/results', () => {
  const base = requestFor();
  const raw = rawRequest();
  for (const seconds of [-1, 1]) {
    const equivalent = PricingRequestSchema.parse({ ...raw, valuation: { ...raw.valuation,
      valuationAt: '2025-12-31T18:00:00-06:00', timeToExpiryYears: 1 + seconds / 31_536_000,
    } });
    expect(priceEuropeanOption(equivalent)).toStrictEqual(priceEuropeanOption(base));
  }
});
it.each(policyReferences)('V-BSP-7.3 deterministic numeric warning/failure $id', reference => {
  const request = deepFreeze(requestFor());
  expect(normalizePrice(request, reference.p, 100, 100)).toStrictEqual(normalizePrice(request, reference.p, 100, 100));
});
