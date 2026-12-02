import { it, expect } from 'vitest';
import { validateSingleLegRequest } from '../../../projects/packages/quant-core/src/strategies/singleLeg/validation.js';
import { makeSingleLegRequest } from './fixtures.js';
import { evaluateSingleLegStrategy } from '@sixseven/quant-core';
import { DomainFailureSchema, unavailable } from '@sixseven/contracts/common';
import type { SingleLegRequest } from '@sixseven/contracts/strategies';

const invalidInputs: [string, (input: SingleLegRequest) => void][] = [
  ['pending premium', x => { x.composition.legs[0].entryPremiumPerUnit = unavailable('NOT_PROVIDED'); }],
  ['negative premium', x => { x.composition.legs[0].entryPremiumPerUnit = { availability: 'AVAILABLE', value: -1, reason: null }; }],
  ['negative fees', x => { x.fees.amount = -1; }],
  ['nonfinite fees', x => { x.fees.amount = Infinity; }],
  ['zero quantity', x => { x.composition.legs[0].contractQuantity = 0; }],
  ['fractional quantity', x => { x.composition.legs[0].contractQuantity = 1.5; }],
  ['unsafe multiplier', x => { x.composition.legs[0].contract.multiplier = Number.MAX_SAFE_INTEGER + 1; }],
  ['zero strike', x => { x.composition.legs[0].contract.strike = 0; }],
  ['NaN strike', x => { x.composition.legs[0].contract.strike = NaN; }],
  ['empty scenarios', x => { x.scenarios = []; }],
  ['duplicate scenarioId', x => { x.scenarios.push(structuredClone(x.scenarios[0])); }],
  ['negative spot', x => { x.scenarios[0].underlyingPrice = -1; }],
  ['valuation after expiry', x => { x.valuationAt = '2028-01-01T00:00:00Z'; }],
  ['terminal before expiry', x => { x.scenarios[0].scenarioAt = '2026-06-01T00:00:00Z'; }],
  ['wrong expiration', x => { x.scenarios[0].expirationAt = '2026-12-01T00:00:00Z'; }],
  ['terminal assumptions reason', x => { x.scenarios[0].assumptions = unavailable('NOT_PROVIDED'); }],
  ['wrong side', x => { x.composition.legs[0].side = 'SHORT'; }],
  ['wrong type', x => { x.composition.legs[0].contract.optionType = 'PUT'; }],
];
it.each(invalidInputs)('SLS-02/03/13: rejects %s globally at public boundary', (_name, change) => {
  const request = makeSingleLegRequest(); change(request);
  const result = evaluateSingleLegStrategy(request);
  expect(result).toMatchObject({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
  expect(DomainFailureSchema.safeParse(result).success).toBe(true);
  expect(result).not.toHaveProperty('result');
});

it.each([null, undefined, {}, { unexpected: true }])('SLS-13: revalidates untrusted boundary input', raw => {
  expect(evaluateSingleLegStrategy(raw as SingleLegRequest)).toMatchObject({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
});

it('SLS-13: catches input getters without leaking exception text', () => {
  const request = { get inputId() { throw new Error('private'); } };
  expect(evaluateSingleLegStrategy(request as SingleLegRequest)).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
});

it('SLS-01/02: validates a well-formed SingleLegRequest', () => {
  const req = makeSingleLegRequest('LONG_CALL');
  const result = validateSingleLegRequest(req);
  expect('category' in result).toBe(false);
});

it('SLS-02: returns INVALID_INPUT when kind is not a Single Leg', () => {
  const req = makeSingleLegRequest('LONG_CALL');
  (req.composition as any).kind = 'COLLAR';
  const result = validateSingleLegRequest(req);
  expect(result).toMatchObject({
    category: 'VALIDATION',
    reasonCode: 'INVALID_INPUT',
  });
});

it('SLS-03: returns UNSUPPORTED_CONTRACT_VERSION for unknown contract version', () => {
  const req = makeSingleLegRequest('LONG_CALL');
  (req as any).contractVersion = '99.9.9';
  const result = validateSingleLegRequest(req);
  expect(result).toMatchObject({
    category: 'VALIDATION',
    reasonCode: 'UNSUPPORTED_CONTRACT_VERSION',
  });
});

it('SLS-02/13: returns INVALID_INPUT when legs array is empty or has multiple legs', () => {
  const reqEmpty = makeSingleLegRequest('LONG_CALL');
  reqEmpty.composition.legs = [];
  const resEmpty = validateSingleLegRequest(reqEmpty);
  expect(resEmpty).toMatchObject({
    category: 'VALIDATION',
    reasonCode: 'INVALID_INPUT',
  });

  const reqMultiple = makeSingleLegRequest('LONG_CALL');
  reqMultiple.composition.legs = [reqMultiple.composition.legs[0], reqMultiple.composition.legs[0]];
  const resMultiple = validateSingleLegRequest(reqMultiple);
  expect(resMultiple).toMatchObject({
    category: 'VALIDATION',
    reasonCode: 'INVALID_INPUT',
  });
});
