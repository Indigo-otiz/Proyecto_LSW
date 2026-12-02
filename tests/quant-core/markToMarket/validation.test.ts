import { it, expect } from 'vitest';
import { evaluateEuropeanMarkToMarketScenarios as evaluate } from '@sixseven/quant-core';
import { makeRequest, invalidCases, changed } from './fixtures.js';
import type { EuropeanMarkToMarketRequest } from '@sixseven/contracts/strategies';

it.each(invalidCases())('EMT-02-A/B/C EMT-03-B/C EMT-04-A/C EMT-06-B EMT-07-B EMT-08-B/C global validation: $name', ({input}) => {
  const result = evaluate(input as EuropeanMarkToMarketRequest);
  expect(result).toEqual({ category:'VALIDATION',reasonCode:'INVALID_INPUT' });
});
it('EMT-02-B validates version separately without fabricated result context', () => {
  expect(evaluate(changed('contractVersion','2.0.0') as EuropeanMarkToMarketRequest)).toEqual({category:'VALIDATION',reasonCode:'UNSUPPORTED_CONTRACT_VERSION'});
  expect(evaluate(changed('contractVersion','bad') as EuropeanMarkToMarketRequest)).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
});
it('EMT-12-B malicious input getter returns safe unexpected failure', () => {
  const input = makeRequest(); Object.defineProperty(input,'scenarios',{get(){throw Error('private-secret');}});
  expect(evaluate(input)).toEqual({category:'INTERNAL',reasonCode:'UNEXPECTED'});
});
