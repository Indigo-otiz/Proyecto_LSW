import { expect, it } from 'vitest';
import { unavailable } from '@sixseven/contracts/common';
import { evaluateEuropeanMarkToMarketScenarios } from '@sixseven/quant-core';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { mtm, fields, manualMtm, success, oneDimensional, grids, kinds } from './fixtures.js';

it.each(oneDimensional)('ESS-16-A %s 1D financial results equal manual explicit F0 scenarios',fixture=>{
  const request=mtm('LONG_CALL',[fixture.axis]);
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,fixture.changes)}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  expect(out.points.map(p=>p.scenario)).toEqual(expected.map(r=>r.result.value?.scenario));
});
it.each(grids.flatMap(grid=>['LONG_CALL','COLLAR'].map(kind=>({grid,kind}))))('ESS-16-B $kind $grid.name equals full manual financial results',({grid,kind})=>{
  const request=mtm(kind as 'LONG_CALL'|'COLLAR',grid.axes);
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,grid.changes)}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  expect(out.shape).toEqual(grid.shape);expect(out.points.map(p=>p.coordinates)).toEqual(grid.coordinates);
});
it.each(kinds)('ESS-19-A %s ReadyComposition works without F1/F2 evaluators',kind=>{
  const request=mtm(kind), changes=[{spot:120},{spot:80},{spot:100}];
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,changes)}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  expect(out.points.map(p=>p.financialResult)).toEqual(expected);
});
it('ESS-07-B ESS-16-C sigma zero/r negative/q zero and T=0/one-second follow F0 boundaries',()=>{
  const cases=[
    {request:mtm('LONG_CALL',[{dimension:'VOLATILITY',values:[0,.2]}]),changes:[{sigma:0},{sigma:.2}]},
    {request:mtm('COLLAR',[{dimension:'RATE',values:[-.01,.05]}]),changes:[{r:-.01},{r:.05}]},
    {request:mtm('LONG_CALL',[{dimension:'VALUATION_TIME',values:['2026-12-31T23:59:59Z','2027-01-01T00:00:00Z']}]),
      changes:[{at:'2026-12-31T23:59:59.000Z',years:1/31536000},{at:'2027-01-01T00:00:00.000Z',years:0}]},
  ];
  for(const {request,changes} of cases){
    const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,changes)}));
    expect(success(evaluateEuropeanMarkToMarketScenarioSweep(request)).points.map(p=>p.financialResult)).toEqual(expected);
  }
});
it('ESS-08-E equality with anchor preserves baseValuationAt while scenario/pricing contexts vary',()=>{
  const request=mtm('LONG_CALL',[{dimension:'VALUATION_TIME',values:['2025-12-31T00:00:00Z','2026-01-01T00:00:00Z','2027-01-01T00:00:00Z']}]);
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,[
    {at:'2025-12-31T00:00:00.000Z',years:366/365},{at:'2026-01-01T00:00:00.000Z',years:1},{at:'2027-01-01T00:00:00.000Z',years:0}])}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  for(const p of out.points)if(p.financialResult.result.availability==='AVAILABLE'){
    expect(p.financialResult.result.value.baseValuationAt).toBe(request.valuationAt);
    expect(p.financialResult.context.valuationAt).toBe(p.scenario.scenarioAt);
    for(const component of p.financialResult.result.value.optionComponents)expect(component.pricing.context.valuationAt).toBe(p.scenario.scenarioAt);
  }
});
it('ESS-18-B AMERICAN single/mixed including T=0 retains NOT_APPLICABLE/NONE exactly',()=>{
  for(const kind of ['LONG_CALL','COLLAR'] as const){
    const request=mtm(kind,[{dimension:'VALUATION_TIME',values:['2026-01-01T00:00:00Z','2027-01-01T00:00:00Z']}]);
    request.composition.legs[0].contract.exerciseStyle='AMERICAN';
    const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,[{at:'2026-01-01T00:00:00.000Z',years:1},{at:'2027-01-01T00:00:00.000Z',years:0}])}));
    const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));expect(out.points.map(p=>p.financialResult)).toEqual(expected);
    for(const p of out.points)if(p.financialResult.result.availability==='AVAILABLE'){
      const component=p.financialResult.result.value.optionComponents[0];
      expect(component.pricing.result).toEqual(unavailable('NOT_APPLICABLE'));
      expect(component.pricing.context.calculationProvenance).toEqual({kind:'NONE',reason:'NOT_APPLICABLE'});
      expect(component.grossPnl).toEqual(unavailable('DEPENDENCY_UNAVAILABLE'));
    }
  }
});
it('ESS-18-C range unavailable point keeps full result and later calculable point',()=>{
  const request=mtm('LONG_CALL',[{dimension:'RATE',values:[-1000,.05]}]);
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,[{r:-1000},{r:.05}])}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  expect(out.points).toHaveLength(2);
  expect(out.points[0].financialResult.result.value?.optionComponents[0].pricing.result.reason?.code).toBe('INVALID_DATA');
  expect(out.points[1].financialResult.result.value?.optionComponents[0].pricing.result.availability).toBe('AVAILABLE');
});
it('ESS-16-C positive sigma underflow and discount zero preserve existing availability policies',()=>{
  const tiny=mtm('LONG_CALL',[{dimension:'VOLATILITY',values:[Number.MIN_VALUE,.2]}]);
  tiny.baseScenario.scenarioAt='2026-12-31T23:59:59.000Z';tiny.baseScenario.assumptions.value.timeToExpiryYears=1/31536000;
  tiny.baseScenario.assumptions.value.riskFreeRateAnnual=0;
  const tinyManual=success(evaluateEuropeanMarkToMarketScenarios({...fields(tiny),scenarios:manualMtm(tiny,[{sigma:Number.MIN_VALUE},{sigma:.2}])}));
  const actual=success(evaluateEuropeanMarkToMarketScenarioSweep(tiny));expect(actual.points.map(p=>p.financialResult)).toEqual(tinyManual);
  expect(actual.points[0].financialResult.result.value?.optionComponents[0].pricing.result.reason?.code).toBe('INVALID_DATA');
  const discount=mtm('LONG_CALL',[{dimension:'DIVIDEND_YIELD',values:[1000,0]}]);
  discount.baseScenario.assumptions.value.riskFreeRateAnnual=0;
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(discount),scenarios:manualMtm(discount,[{q:1000},{q:0}])}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(discount));expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  expect(out.points[0].financialResult.result.value?.optionComponents[0].pricing.result.value?.pricePerUnit).toBe(0);
});
it.each([0,5])('ESS-19-B ESS-19-C fees=%s are applied only by F0; no static strategic metrics',fee=>{
  const request=mtm('COLLAR');request.fees.amount=fee;
  const expected=success(evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,[{spot:120},{spot:80},{spot:100}])}));
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  for(const p of out.points){
    expect(p).not.toHaveProperty('metrics');expect(p).not.toHaveProperty('reservedCash');
    if(p.financialResult.result.availability==='AVAILABLE')expect(p.financialResult.result.value.fees.amount).toBe(fee);
  }
});
