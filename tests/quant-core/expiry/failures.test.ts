import { expect, it } from 'vitest';
import { available } from '@sixseven/contracts/common';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
import type { ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import { request, collar, results, value } from './fixtures.js';

it('EPS-12/14: mixed American retains independent components but no complete total', () => {
  const x=collar([80]);x.composition.legs[0]!.contract.exerciseStyle='AMERICAN';const p=results(x)[0]!;
  const failed=p.components[0]!;
  expect(failed.grossPnl).toMatchObject({availability:'UNAVAILABLE',reason:{code:'UNSUPPORTED_MODEL'}});
  expect(value(failed.entryCashFlow)).toBe(-20);expect(value(failed.signedEntryCost)).toBe(20);
  expect(value(p.components[1]!.grossPnl)).toBe(30);expect(value(p.components[2]!.grossPnl)).toBe(-200);
  expect(value(p.underlyingGrossPnl)).toBe(-200);
  for(const field of [p.optionGrossPnl,p.grossPnl,p.netPnl,p.summary])
    expect(field).toMatchObject({availability:'UNAVAILABLE',value:null,reason:{code:'DEPENDENCY_UNAVAILABLE'}});
});
it('EPS-14: American isolated is partial, not structural failure', () => {
  const x=request();x.composition.legs[0]!.contract.exerciseStyle='AMERICAN';const p=results(x)[0]!;
  expect(p.components[0]!.grossPnl).toMatchObject({reason:{code:'UNSUPPORTED_MODEL'}});
  expect(value(p.components[0]!.entryCashFlow)).toBe(-60);
  expect(p.netPnl).toMatchObject({reason:{code:'DEPENDENCY_UNAVAILABLE'}});
});
it('EPS-12: numerical scenario failure does not damage other scenario', () => {
  const x=request('LONG_CALL',[120,1e308],2,10,3);const [normal,huge]=results(x);
  expect(value(normal!.netPnl)).toBe(340);expect(huge!.components[0]!.grossPnl).toMatchObject({reason:{code:'INVALID_DATA'}});
  expect(huge!.grossPnl).toMatchObject({reason:{code:'DEPENDENCY_UNAVAILABLE'}});
});
it('EPS-12: one overflowing component never becomes zero in the aggregate', () => {
  const x=collar([1e308]);const p=results(x)[0]!;
  expect(value(p.components[0]!.grossPnl)).toBe(-20);
  expect(p.components[1]!.grossPnl).toMatchObject({reason:{code:'INVALID_DATA'}});
  expect(p.netPnl).toMatchObject({availability:'UNAVAILABLE',reason:{code:'DEPENDENCY_UNAVAILABLE'}});
});
it('EPS-13: overflow of aggregate retains finite components', () => {
  const x=collar([0]);
  x.composition.legs[0]!.contract.strike=1e308;x.composition.legs[0]!.contract.multiplier=1;
  x.composition.legs[0]!.entryPremiumPerUnit=available(0);
  x.composition.legs[1]!.contract.strike=1.1e308;x.composition.legs[1]!.contract.multiplier=1;
  x.composition.legs[1]!.entryPremiumPerUnit=available(1e308);
  if(x.composition.underlyingPosition.availability==='AVAILABLE')x.composition.underlyingPosition.value.costBasisPerUnit=available(0);
  const p=results(x)[0]!;expect(value(p.components[0]!.grossPnl)).toBe(1e308);expect(value(p.components[1]!.grossPnl)).toBe(1e308);
  expect(p.optionGrossPnl).toMatchObject({reason:{code:'INVALID_DATA'}});expect(p.grossPnl).toMatchObject({reason:{code:'DEPENDENCY_UNAVAILABLE'}});
});
it('EPS-13: overflowing cost does not hide representable zero gross/net', () => {
  const x=request('LONG_CALL',[1e308],2,1,1e308);x.composition.legs[0]!.contract.strike=1;
  const p=results(x)[0]!;expect(value(p.grossPnl)).toBe(0);expect(value(p.netPnl)).toBe(0);
  expect(p.aggregateSignedEntryCost).toMatchObject({reason:{code:'DEPENDENCY_UNAVAILABLE'}});
  // Entry flow is independently INVALID_DATA; a complete flow aggregate cannot be accredited.
  expect(p.components[0]!.signedEntryCost).toMatchObject({reason:{code:'INVALID_DATA'}});
  expect(p.summary.availability).toBe('AVAILABLE');
});
it('EPS-13: cost sum overflow projects INVALID_DATA while all gross P&Ls remain finite', () => {
  const x=collar([1e308]);
  x.composition.legs[0]!.contract.strike=1.1e308;x.composition.legs[0]!.contract.multiplier=1;
  x.composition.legs[0]!.entryPremiumPerUnit=available(1e307);
  x.composition.legs[1]!.contract.strike=1.2e308;x.composition.legs[1]!.contract.multiplier=1;
  x.composition.legs[1]!.entryPremiumPerUnit=available(0);
  if(x.composition.underlyingPosition.availability==='AVAILABLE'){
    x.composition.underlyingPosition.value.quantity=1.7;x.composition.underlyingPosition.value.costBasisPerUnit=available(1e308);
  }
  const p=results(x)[0]!;expect(p.netPnl.availability).toBe('AVAILABLE');
  expect(p.aggregateEntryCashFlow).toMatchObject({reason:{code:'INVALID_DATA'}});
  if(p.summary.availability!=='AVAILABLE')throw Error('summary');
  expect(p.summary.value.costBasis).toMatchObject({availability:'UNAVAILABLE',reason:{code:'INVALID_DATA'}});
});
it('EPS-15: unexpected input exception is sanitized', () => {
  const hostile={get inputId(){throw new Error('private secret stack');}};
  expect(evaluateExpiryPayoffScenarios(hostile as ExpiryPayoffRequest)).toEqual({category:'INTERNAL',reasonCode:'UNEXPECTED'});
});
it('EPS-15: invalid input details disclose paths and codes, not raw values', () => {
  const x={...request(),inputId:'private-value'};const out=evaluateExpiryPayoffScenarios(x);
  expect(JSON.stringify(out)).not.toContain('private-value');expect(out).toMatchObject({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
});
