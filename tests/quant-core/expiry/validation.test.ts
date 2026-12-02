import { expect, it } from 'vitest';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
import type { ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import { request, collar, results, value, invalidCases } from './fixtures.js';

it.each(invalidCases)('EPS-02/04/05/07/08/13/15 rejects %s globally', (_name, mutate) => {
  const out=evaluateExpiryPayoffScenarios(mutate(request()) as ExpiryPayoffRequest);
  expect(out).toMatchObject({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  expect(Array.isArray(out)).toBe(false);
});
it('EPS-04: exact common UTC expiration normalizes equivalent offsets', () => {
  const x=collar([120]); x.composition.legs[0]!.contract.expirationAt='2026-12-31T18:00:00-06:00';
  x.scenarios[0]!.expirationAt='2026-12-31T19:00:00-05:00';x.scenarios[0]!.scenarioAt='2026-12-31T18:00:00-06:00';
  const p=results(x)[0]!;expect(p.scenario.expirationAt).toBe('2027-01-01T00:00:00.000Z');
  expect(value(p.netPnl)).toBe(105);
});
it('EPS-04: valuation exactly at expiration remains valid', () => {
  const x=request();x.valuationAt=x.scenarios[0]!.expirationAt;expect(value(results(x)[0]!.netPnl)).toBe(340);
});
it('EPS-15: future contract version has explicit rejection', () => {
  const x=request();x.contractVersion='2.0.0';
  expect(evaluateExpiryPayoffScenarios(x)).toEqual({category:'VALIDATION',reasonCode:'UNSUPPORTED_CONTRACT_VERSION'});
});
