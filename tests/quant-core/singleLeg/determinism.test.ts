import { it, expect } from 'vitest';
import { evaluateSingleLegStrategy } from '../../../projects/packages/quant-core/src/strategies/singleLeg/evaluateSingleLegStrategy.js';
import { makeSingleLegRequest, makeMixedScenariosRequest, makeFundingContextRequest, makeAmericanOptionRequest } from './fixtures.js';

function deepFreeze(value: unknown): void {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
}

it.each([makeMixedScenariosRequest(), makeFundingContextRequest(), makeAmericanOptionRequest()])(
  'SLS-12: deeply frozen scenarios and funding stay unchanged with a successful result', req => {
    const before = structuredClone(req);
    deepFreeze(req);
    const first = evaluateSingleLegStrategy(req);
    const second = evaluateSingleLegStrategy(req);
    expect('category' in first).toBe(false);
    expect(first).toEqual(second);
    expect(req).toEqual(before);
  });

it('SLS-12: evaluates deterministically with frozen input and produces identical results', () => {
  const req = makeSingleLegRequest('LONG_CALL');
  Object.freeze(req);
  Object.freeze(req.fees);
  Object.freeze(req.composition);
  Object.freeze(req.composition.legs);
  Object.freeze(req.composition.legs[0]);
  Object.freeze(req.composition.legs[0].contract);
  Object.freeze(req.scenarios);
  req.scenarios.forEach(s => Object.freeze(s));

  const run1 = evaluateSingleLegStrategy(req);
  const run2 = evaluateSingleLegStrategy(req);

  expect('category' in run1).toBe(false);
  expect(run1).toEqual(run2);
  expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));
});
