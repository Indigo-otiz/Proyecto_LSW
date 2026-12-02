import { expect, it } from 'vitest';
import { available, unavailable } from '@sixseven/contracts/common';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
import { evaluateExpiryScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { expiry, fields, manualExpiry, success, kinds } from './fixtures.js';

it.each(kinds)('ESS-19-A ESS-15-A %s composition delegates terminal scenarios exactly',kind=>{
  const request=expiry(kind);
  const direct=success(evaluateExpiryPayoffScenarios({...fields(request),scenarios:manualExpiry(request,[0,80,100,120])}));
  const out=success(evaluateExpiryScenarioSweep(request));
  expect(out.points.map(p=>p.financialResult)).toEqual(direct);
  expect(out.points.map(p=>p.scenario)).toEqual(direct.map(p=>p.result.availability==='AVAILABLE'?p.result.value.scenario:undefined));
});
it.each([0,5])('ESS-15-B ESS-19-B fees=%s and post-expiry label are passed unchanged',fee=>{
  const initial=expiry('COLLAR',[120,0,100]), request={...initial,fees:{...initial.fees,amount:fee},
    baseScenario:{...initial.baseScenario,scenarioAt:'2027-01-02T00:00:00.000Z'}};
  const expected=success(evaluateExpiryPayoffScenarios({...fields(request),scenarios:manualExpiry(request,[120,0,100])}));
  const out=success(evaluateExpiryScenarioSweep(request));
  expect(out.points.map(p=>p.axisValues[0])).toEqual([120,0,100]);
  expect(out.points.map(p=>p.financialResult)).toEqual(expected);
  for(const p of out.points)if(p.financialResult.result.availability==='AVAILABLE')expect(p.financialResult.result.value.fees.amount).toBe(fee);
});
it('ESS-18-A EUROPEAN/AMERICAN mixed terminal preserves unsupported model and independent contributions',()=>{
  const request=expiry('COLLAR');request.composition.legs[0].contract.exerciseStyle='AMERICAN';
  const direct=success(evaluateExpiryPayoffScenarios({...fields(request),scenarios:manualExpiry(request,[0,80,100,120])}));
  const out=success(evaluateExpiryScenarioSweep(request));expect(out.points.map(p=>p.financialResult)).toEqual(direct);
  for(const p of out.points){
    const payload=success(p.financialResult).result;
    expect(payload.availability).toBe('AVAILABLE');
    if(payload.availability==='AVAILABLE'){
      expect(payload.value.components[0].intrinsicUnit).toEqual(unavailable('UNSUPPORTED_MODEL'));
      expect(payload.value.components[1].intrinsicUnit.availability).toBe('AVAILABLE');
      expect(payload.value.netPnl).toEqual(unavailable('DEPENDENCY_UNAVAILABLE'));
    }
  }
});
it('ESS-18-C terminal numeric unavailability is preserved without deleting points',()=>{
  const request=expiry('LONG_CALL',[100,120]);
  request.composition.legs[0].entryPremiumPerUnit=available(1e308);request.composition.legs[0].contractQuantity=2;request.composition.legs[0].contract.multiplier=1;
  const direct=success(evaluateExpiryPayoffScenarios({...fields(request),scenarios:manualExpiry(request,[100,120])}));
  const out=success(evaluateExpiryScenarioSweep(request));expect(out.points).toHaveLength(2);expect(out.points.map(p=>p.financialResult)).toEqual(direct);
  expect(out.points[0].financialResult.result.value?.components[0].grossPnl.availability).toBe('UNAVAILABLE');
});
