import { expect, it } from 'vitest';
import { available, unavailable } from '@sixseven/contracts/common';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
import { validateStructuralReadiness } from '@sixseven/contracts/strategies';
import { request, collar } from './fixtures.js';
import { readyDraft, leg } from '../../fixtures.js';

function freeze<T>(input:T):T {
  if(input&&typeof input==='object'){Object.values(input).forEach(freeze);Object.freeze(input);}return input;
}
it.each(['valid','partial','invalid','overflow'] as const)('EPS-01: frozen %s repeatability and immutability', kind => {
  const input=collar();
  if(kind==='partial')input.composition.legs[0]!.contract.exerciseStyle='AMERICAN';
  if(kind==='invalid')input.composition.legs[0]!.entryPremiumPerUnit=unavailable('NOT_PROVIDED');
  if(kind==='overflow')input.scenarios[0]!.underlyingPrice=1e308;
  const before=structuredClone(input);freeze(input);
  expect(evaluateExpiryPayoffScenarios(input)).toEqual(evaluateExpiryPayoffScenarios(input));expect(input).toEqual(before);
});
it('EPS-10/14: external funding is irrelevant and readiness remains STRUCTURAL_ONLY', () => {
  const draft=readyDraft('SHORT_PUT',[leg('PUT','SHORT',2,10)]);
  const alternate={...draft,fundingContext:{reservedCash:available({amount:999999,currency:'USD'}),eligibility:'NOT_ASSESSED'}};
  const first=validateStructuralReadiness(draft),second=validateStructuralReadiness(alternate);
  if(first.status!=='STRUCTURALLY_READY'||second.status!=='STRUCTURALLY_READY')throw Error('fixture');
  const input=request('SHORT_PUT');input.composition=first.composition;
  const rhs={...input,composition:second.composition};
  expect(evaluateExpiryPayoffScenarios(input)).toEqual(evaluateExpiryPayoffScenarios(rhs));
  expect(first).toMatchObject({scope:'STRUCTURAL_ONLY',eligibility:'NOT_ASSESSED',financialEvaluation:'NOT_IMPLEMENTED'});
  expect(first.composition).not.toHaveProperty('reservedCash');
});
