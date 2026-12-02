import { it, expect } from 'vitest';
import type { PricingRequest } from '@sixseven/contracts/quant';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js';
import { greekReferences, rawRequest, base, ties, commonRanges, individualOverflow } from './fixtures.js';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
const cases = [
  ...greekReferences.map(row => ({ id: `${row.id}-${row.type}`, input: rawRequest(row, row.type) })),
  ...ties.map(row => ({ id: row.id, input: rawRequest(row) })),
  ...commonRanges.map(row => ({ id: row.id, input: rawRequest(row) })),
  { id: 'INDIVIDUAL-OVERFLOW', input: rawRequest(individualOverflow) },
  { id: 'EXPIRY-ATM', input: rawRequest({ ...base, T: 0 }) },
  { id: 'INVALID', input: rawRequest({ ...base, S: 0 }) },
  { id: 'UNKNOWN', input: { ...rawRequest(), modelId: 'UNKNOWN' } },
  { id: 'AMERICAN', input: { ...rawRequest(), valuation: { ...rawRequest().valuation, contract: { ...rawRequest().valuation.contract, exerciseStyle: 'AMERICAN' } } } },
];
it.each(cases)('V-BSG-7.3 frozen repeated outcome $id', row => {
  const original = structuredClone(row.input), frozen = deepFreeze(row.input);
  const first = calculateEuropeanOptionGreeks(frozen as PricingRequest);
  for (let n = 0; n < 5; n++) expect(calculateEuropeanOptionGreeks(frozen as PricingRequest)).toEqual(first);
  expect(frozen).toEqual(original);
});
it('V-BSG-7.3 workspace remains independent of environment, HTTP and infrastructure', async () => {
  const { inspectWorkspace } = await import('../../../scripts/check-architecture.mjs');
  expect(inspectWorkspace()).toEqual([]);
});
