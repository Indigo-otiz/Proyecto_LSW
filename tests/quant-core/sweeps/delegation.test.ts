import { expect, it, vi, afterEach } from 'vitest';
import { unavailable } from '@sixseven/contracts/common';
import * as expiryEngine from '../../../projects/packages/quant-core/src/expiry/evaluateExpiryPayoffScenarios.js';
import * as mtmEngine from '../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
import * as singleLeg from '../../../projects/packages/quant-core/src/strategies/singleLeg/evaluateSingleLegStrategy.js';
import * as underlyingCombo from '../../../projects/packages/quant-core/src/strategies/underlyingCombo/evaluateUnderlyingComboStrategy.js';
import { evaluateExpiryScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { expiry, mtm, manualExpiry, manualMtm, fields, grids, success } from './fixtures.js';
afterEach(()=>vi.restoreAllMocks());

it('ESS-14-B ESS-15-A one full terminal call, financialResult and scenario retained by reference',()=>{
  const request=expiry(), explicit={...fields(request),scenarios:manualExpiry(request,[0,80,100,120])};
  const returned=success(expiryEngine.evaluateExpiryPayoffScenarios(explicit));
  const spy=vi.spyOn(expiryEngine,'evaluateExpiryPayoffScenarios').mockReturnValue(returned);
  const f1=vi.spyOn(singleLeg,'evaluateSingleLegStrategy'),f2=vi.spyOn(underlyingCombo,'evaluateUnderlyingComboStrategy');
  const out=success(evaluateExpiryScenarioSweep(request));
  expect(spy).toHaveBeenCalledExactlyOnceWith(explicit);expect(f1).not.toHaveBeenCalled();expect(f2).not.toHaveBeenCalled();
  out.points.forEach((p,i)=>{expect(p.financialResult).toBe(returned[i]);expect(p.scenario).toBe(returned[i].result.value?.scenario);});
});
it('ESS-14-B ESS-16-B one full MTM grid call with exact manual input list',()=>{
  const request=mtm('COLLAR',grids[0].axes), explicit={...fields(request),scenarios:manualMtm(request,grids[0].changes)};
  const returned=success(mtmEngine.evaluateEuropeanMarkToMarketScenarios(explicit));
  const spy=vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios').mockReturnValue(returned);
  const f1=vi.spyOn(singleLeg,'evaluateSingleLegStrategy'),f2=vi.spyOn(underlyingCombo,'evaluateUnderlyingComboStrategy');
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  expect(spy).toHaveBeenCalledExactlyOnceWith(explicit);expect(f1).not.toHaveBeenCalled();expect(f2).not.toHaveBeenCalled();
  out.points.forEach((p,i)=>{expect(p.financialResult).toBe(returned[i]);expect(p.scenario).toBe(returned[i].result.value?.scenario);});
});
it('ESS-14-D legitimate F0 normalization of fixed negative zero never becomes INTERNAL',()=>{
  const request=mtm();
  for(const field of ['volatilityAnnual','riskFreeRateAnnual','dividendYieldAnnual'] as const)request.baseScenario.assumptions.value[field]=-0;
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  for(const p of out.points){
    expect(p.scenario.assumptions.availability).toBe('AVAILABLE');
    if(p.scenario.assumptions.availability==='AVAILABLE')for(const field of ['volatilityAnnual','riskFreeRateAnnual','dividendYieldAnnual'] as const)
      expect(Object.is(p.scenario.assumptions.value[field],+0)).toBe(true);
    expect(Object.is(request.baseScenario.assumptions.value.riskFreeRateAnnual,-0)).toBe(true);
  }
});
it('ESS-16-B warning arrays and original financial context pass through without reconstruction',()=>{
  const request=mtm('COLLAR'),explicit={...fields(request),scenarios:manualMtm(request,[{spot:120},{spot:80},{spot:100}])};
  const returned=success(mtmEngine.evaluateEuropeanMarkToMarketScenarios(explicit));
  for(const r of returned)if(r.result.availability==='AVAILABLE')for(const component of r.result.value.optionComponents)
    if(component.pricing.result.availability==='AVAILABLE')component.pricing.result.value.warnings=['ROUNDING_TO_ZERO'];
  vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios').mockReturnValue(returned);
  const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  out.points.forEach((p,i)=>{expect(p.financialResult).toBe(returned[i]);expect(p.financialResult.context).toBe(returned[i].context);});
  expect(out.points[0].financialResult.result.value?.optionComponents[0].pricing.result.value?.warnings).toEqual(['ROUNDING_TO_ZERO']);
});
it('ESS-09-A ESS-09-D ESS-21-A maximum shapes generate exactly P points with a single cheap typed delegate mock',()=>{
  const initial=mtm('LONG_CALL',[{dimension:'SPOT',values:[100]}]);
  const context=success(mtmEngine.evaluateEuropeanMarkToMarketScenarios({...fields(initial),scenarios:manualMtm(initial,[{spot:100}])}))[0].context;
  const spy=vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios').mockImplementation(request=>request.scenarios.map(scenario=>({
    context:{...context,inputId:request.inputId,valuationAt:scenario.scenarioAt},
    result:unavailable('NOT_IMPLEMENTED'),
  })));
  for(const [n,m] of [[1,2500],[2500,1],[50,50],[25,100]]){
    spy.mockClear();
    const request=mtm('LONG_CALL',[{dimension:'SPOT',values:Array.from({length:n},(_,i)=>i+1)},{dimension:'VOLATILITY',values:Array.from({length:m},(_,j)=>j/100)}]);
    const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));expect(out.shape).toEqual([n,m]);expect(out.totalGenerated).toBe(2500);expect(out.points).toHaveLength(2500);
    expect(spy).toHaveBeenCalledTimes(1);expect(spy.mock.calls[0][0].scenarios).toHaveLength(2500);
  }
  const request=mtm('LONG_CALL',[{dimension:'SPOT',values:Array.from({length:2500},(_,i)=>i+1)}]);
  expect(success(evaluateEuropeanMarkToMarketScenarioSweep(request)).shape).toEqual([2500]);
});
it('ESS-09-A terminal exactly 2500 reaches one full delegate and keeps every unavailable envelope',()=>{
  const initial=expiry('LONG_CALL',[100]),context=success(expiryEngine.evaluateExpiryPayoffScenarios({...fields(initial),scenarios:manualExpiry(initial,[100])}))[0].context;
  const spy=vi.spyOn(expiryEngine,'evaluateExpiryPayoffScenarios').mockImplementation(request=>request.scenarios.map(()=>({context:{...context,inputId:request.inputId},result:unavailable('NOT_IMPLEMENTED')})));
  const out=success(evaluateExpiryScenarioSweep(expiry('LONG_CALL',Array.from({length:2500},(_,i)=>i))));
  expect(out.shape).toEqual([2500]);expect(out.points).toHaveLength(2500);expect(spy).toHaveBeenCalledTimes(1);
  expect(out.points.every(p=>p.financialResult.result.availability==='UNAVAILABLE')).toBe(true);
});
