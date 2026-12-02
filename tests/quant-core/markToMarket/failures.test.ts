import { it, expect, vi, afterEach } from 'vitest';
import { available, unavailable } from '@sixseven/contracts/common';
import { evaluateEuropeanMarkToMarketScenarios as evaluate } from '@sixseven/quant-core';
import * as pricing from '../../../projects/packages/quant-core/dist/pricing/priceEuropeanOption.js';
import { makeRequest, expiry, collar, payloadFor, resultsFor, id } from './fixtures.js';
afterEach(() => vi.restoreAllMocks());
function stubPrice(value:number, warnings:string[] = []) {
  const original=pricing.priceEuropeanOption;
  return vi.spyOn(pricing,'priceEuropeanOption').mockImplementation(request=>{
    const result=original(request);if('category' in result||result.result.availability!=='AVAILABLE')throw Error('mock fixture');
    return {...result,result:available({...result.result.value,pricePerUnit:value,warnings})};
  });
}
const dependent=unavailable('DEPENDENCY_UNAVAILABLE'), invalid=unavailable('INVALID_DATA');
function checkNumbers(value:unknown) {
  if(typeof value==='number'){expect(Number.isFinite(value)).toBe(true);expect(Object.is(value,-0)).toBe(false);}
  else if(value&&typeof value==='object')Object.values(value).forEach(checkNumbers);
}
it('EMT-05-C warning and original pricing provenance survive without additional correction',()=>{
  stubPrice(0,['ROUNDING_TO_ZERO']);const p=payloadFor();
  expect(p.optionComponents[0].pricing.result).toMatchObject({value:{pricePerUnit:0,warnings:['ROUNDING_TO_ZERO']}});
  expect(p.optionComponents[0].scenarioValue).toEqual(available(0));expect(p.optionComponents[0].grossPnl).toEqual(available(-60));
});
it('EMT-11-A AMERICAN stays NOT_APPLICABLE at expiry and mixed Collar retains independent components',()=>{
  for(const request of [makeRequest('COLLAR'),collar()]){
    request.composition.legs[0].contract.exerciseStyle='AMERICAN';const p=payloadFor(request);
    expect(p.optionComponents[0].pricing).toMatchObject({context:{calculationProvenance:{kind:'NONE',reason:'NOT_APPLICABLE'}},result:unavailable('NOT_APPLICABLE')});
    expect(p.optionComponents[0]).toMatchObject({entryCashFlow:{availability:'AVAILABLE'},scenarioValue:dependent,grossPnl:dependent});
    expect(p.optionComponents[1].grossPnl.availability).toBe('AVAILABLE');expect(p.underlyingGrossPnl.availability).toBe('AVAILABLE');
    expect(p).toMatchObject({optionGrossPnl:dependent,totalScenarioValue:dependent,grossPnl:dependent,netPnl:dependent,summary:dependent,totalEntryCashFlow:{availability:'AVAILABLE'}});
  }
});
it('EMT-11-B/C real pricing range preserves reasons and leaves a second scenario calculable',()=>{
  for(const sigma of [.2,0]){
    const r=makeRequest('COVERED_CALL');r.scenarios.push({...structuredClone(r.scenarios[0]),scenarioId:id(41)});
    r.scenarios[0].assumptions=available({volatilityAnnual:sigma,riskFreeRateAnnual:-1000,dividendYieldAnnual:0,timeToExpiryYears:1});
    const results=resultsFor(r);expect(results).toHaveLength(2);
    if(results[0].result.availability!=='AVAILABLE'||results[1].result.availability!=='AVAILABLE')throw Error('fixture');
    const p=results[0].result.value;expect(p.optionComponents[0].pricing).toMatchObject({context:{calculationProvenance:{kind:'ALGORITHM'}},result:{availability:'UNAVAILABLE',reason:{code:'INVALID_DATA'}}});
    expect(p.optionComponents[0].grossPnl).toEqual(dependent);expect(p.underlyingGrossPnl.availability).toBe('AVAILABLE');
    expect(p.optionGrossPnl).toEqual(dependent);expect(p.netPnl).toEqual(dependent);expect(results[1].result.value.netPnl.availability).toBe('AVAILABLE');
  }
});
it('EMT-14-C real w underflow is unavailable; tail and discount underflow keep available zero',()=>{
  const r=makeRequest();r.scenarios[0].expirationAt='2026-01-01T00:00:01Z';r.composition.legs[0].contract.expirationAt=r.scenarios[0].expirationAt;
  r.scenarios[0].assumptions=available({volatilityAnnual:Number.MIN_VALUE,riskFreeRateAnnual:0,dividendYieldAnnual:0,timeToExpiryYears:1/31_536_000});
  expect(payloadFor(r).optionComponents[0].pricing.result).toMatchObject({availability:'UNAVAILABLE',reason:{code:'INVALID_DATA'}});
  const tail=makeRequest();tail.scenarios[0].underlyingPrice=1e-10;tail.scenarios[0].assumptions=available({volatilityAnnual:.2,riskFreeRateAnnual:0,dividendYieldAnnual:0,timeToExpiryYears:1});
  expect(payloadFor(tail).optionComponents[0].pricing.result).toMatchObject({availability:'AVAILABLE',value:{pricePerUnit:0,warnings:[]}});
  const discount=makeRequest();discount.scenarios[0].assumptions=available({volatilityAnnual:.2,riskFreeRateAnnual:0,dividendYieldAnnual:1000,timeToExpiryYears:1});
  expect(payloadFor(discount).optionComponents[0].pricing.result).toMatchObject({availability:'AVAILABLE',value:{pricePerUnit:0,warnings:[]}});
});
it.each([{category:'INTERNAL',reasonCode:'NUMERICAL_INVARIANT_FAILED'},{category:'VALIDATION',reasonCode:'INVALID_INPUT'}] as const)('EMT-12-A global pricing failure $reasonCode strips private fields',failure=>{
  vi.spyOn(pricing,'priceEuropeanOption').mockReturnValueOnce({...failure,internalMessage:'private-secret',details:{private:'secret'}});
  expect(evaluate(makeRequest())).toEqual(failure);
});
it('EMT-12-B unexpected private exception yields safe global failure',()=>{
  vi.spyOn(pricing,'priceEuropeanOption').mockImplementationOnce(()=>{throw Error('private-secret');});
  expect(evaluate(makeRequest())).toEqual({category:'INTERNAL',reasonCode:'UNEXPECTED'});
});
it('EMT-13-A difference before scale retains gross/net when both notionals overflow',()=>{
  stubPrice(1e308);const r=makeRequest();r.composition.legs[0].entryPremiumPerUnit=available(1e308);r.composition.legs[0].contractQuantity=2;r.composition.legs[0].contract.multiplier=1;
  const p=payloadFor(r);expect(p.optionComponents[0]).toMatchObject({entryCashFlow:invalid,scenarioValue:invalid,grossPnl:available(0)});
  expect(p).toMatchObject({optionGrossPnl:available(0),grossPnl:available(0),netPnl:available(-5),totalScenarioValue:dependent,totalEntryCashFlow:dependent,summary:available({total:-5,optionPnl:0,underlyingPnl:0,fees:5,basis:'ENTRY_COST',valuationMode:'MARK_TO_MARKET',costBasis:dependent})});
  checkNumbers(p);expect(JSON.stringify(p)).not.toMatch(/Infinity|NaN/);
});
it('EMT-13-B/C intermediate option sum overflow cannot be rescued by negative underlying',()=>{
  const original=pricing.priceEuropeanOption;vi.spyOn(pricing,'priceEuropeanOption').mockImplementation(request=>{
    const p=original(request);if('category' in p||p.result.availability!=='AVAILABLE')throw Error('fixture');
    return {...p,result:available({...p.result.value,pricePerUnit:request.valuation.contract.optionType==='PUT'?1e308:0})};
  });
  const r=collar();r.composition.legs.forEach(l=>{l.contractQuantity=1;l.contract.multiplier=1;l.entryPremiumPerUnit=available(l.contract.optionType==='PUT'?0:1e308);});
  if(r.composition.underlyingPosition.availability==='AVAILABLE'){r.composition.underlyingPosition.value.quantity=1;r.composition.underlyingPosition.value.costBasisPerUnit=available(1e308);}
  const p=payloadFor(r);expect(p.optionComponents.map(l=>l.grossPnl)).toEqual([available(1e308),available(1e308)]);
  expect(p.optionGrossPnl).toEqual(invalid);expect(p.grossPnl).toEqual(dependent);expect(p.netPnl).toEqual(dependent);checkNumbers(p);
});
it('EMT-13-B net fee subtraction overflow is own INVALID_DATA',()=>{
  stubPrice(1e308);const r=makeRequest('SHORT_CALL');r.composition.legs[0].contractQuantity=1;r.composition.legs[0].contract.multiplier=1;r.composition.legs[0].entryPremiumPerUnit=available(0);r.fees.amount=1e308;
  const p=payloadFor(r);expect(p.grossPnl).toEqual(available(-1e308));expect(p.netPnl).toEqual(invalid);expect(p.summary).toEqual(dependent);checkNumbers(p);
});
it('EMT-13-C own underflow and signed zero normalize +0 without a clamp',()=>{
  const r=expiry(makeRequest('PROTECTIVE_PUT'));r.scenarios[0].underlyingPrice=Number.MIN_VALUE;r.composition.legs[0].entryPremiumPerUnit=available(0);r.composition.legs[0].contract.strike=Number.MIN_VALUE;r.fees.amount=-0;
  if(r.composition.underlyingPosition.availability==='AVAILABLE'){r.composition.underlyingPosition.value.quantity=.5;r.composition.underlyingPosition.value.costBasisPerUnit=available(0);}
  const p=payloadFor(r);expect(p.underlyingGrossPnl).toEqual(available(0));expect(p.netPnl).toEqual(available(0));checkNumbers(p);
});
it('EMT-13-C echoed zero assumptions and fees are canonical +0',()=>{
  const r=expiry();r.fees.amount=-0;r.scenarios[0].assumptions=available({volatilityAnnual:-0,riskFreeRateAnnual:-0,dividendYieldAnnual:-0,timeToExpiryYears:-0});
  checkNumbers(payloadFor(r));
});
it('EMT-13-B underlying overflow affects its own metrics and complete aggregates',()=>{
  const r=expiry(makeRequest('COVERED_CALL'),1e308);
  r.composition.legs[0].contract.strike=1e308;r.composition.legs[0].entryPremiumPerUnit=available(0);
  if(r.composition.underlyingPosition.availability==='AVAILABLE'){r.composition.underlyingPosition.value.quantity=2;r.composition.underlyingPosition.value.costBasisPerUnit=available(1e308);}
  const p=payloadFor(r);expect(p.underlyingComponent).toEqual(available({entryCashFlow:invalid,scenarioValue:invalid,grossPnl:available(0)}));
  expect(p).toMatchObject({grossPnl:available(0),netPnl:available(-5),totalScenarioValue:dependent,totalEntryCashFlow:dependent});checkNumbers(p);
});
