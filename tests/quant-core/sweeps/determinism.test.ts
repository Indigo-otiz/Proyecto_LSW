import { expect, it } from 'vitest';
import { evaluateExpiryScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { expiry, mtm, changed, freeze, grids, success } from './fixtures.js';

it('ESS-20-A frozen terminal/MTM grids and unavailable outcomes are repeatable without mutation',()=>{
  const terminal=expiry('COLLAR'),grid=mtm('COLLAR',grids[0].axes),range=mtm('LONG_CALL',[{dimension:'RATE',values:[-1000,.05]}]);
  for(const request of [terminal,grid,range]){
    const before=structuredClone(request);freeze(request);
    const run=()=>request.mode==='EXPIRY'?evaluateExpiryScenarioSweep(request):evaluateEuropeanMarkToMarketScenarioSweep(request);
    expect(run()).toEqual(run());expect(request).toEqual(before);expect(Object.isFrozen(request)).toBe(true);expect(Object.isFrozen(request.axes[0].values)).toBe(true);
  }
  const invalid=freeze(changed('fees.amount',-1));
  expect(evaluateEuropeanMarkToMarketScenarioSweep(invalid as never)).toEqual(evaluateEuropeanMarkToMarketScenarioSweep(invalid as never));
});
it('ESS-20-B key insertion order cannot affect cartesian ordering or results',()=>{
  const request=mtm('COLLAR',grids[0].axes),reverse=Object.fromEntries(Object.entries(request).reverse());
  expect(evaluateEuropeanMarkToMarketScenarioSweep(reverse as never)).toEqual(evaluateEuropeanMarkToMarketScenarioSweep(request));
});
it('ESS-13-B same inputs repeat ids; public inputId scopes indices without global uniqueness claim',()=>{
  const request=mtm(),first=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  const other={...request,inputId:'10000000-0000-4000-8000-000000000099'};
  const second=success(evaluateEuropeanMarkToMarketScenarioSweep(other));
  expect(first.points.map(p=>p.scenario.scenarioId)).toEqual(second.points.map(p=>p.scenario.scenarioId));
  expect(first.inputId).not.toBe(second.inputId);
  expect(first.points.map(p=>p.flatIndex)).toEqual(second.points.map(p=>p.flatIndex));
  const reused=success(evaluateEuropeanMarkToMarketScenarioSweep({...request,axes:[{dimension:'SPOT',values:[81,101]}]} as never));
  expect(reused.inputId).toBe(first.inputId);expect(reused.points[0].scenario.scenarioId).toBe(first.points[0].scenario.scenarioId);
});
it('ESS-19-B external reservedCash cannot alter the same composition/request; no funding field in output',()=>{
  const request=mtm('CASH_SECURED_PUT'),low={request,reservedCash:0},high={request,reservedCash:10000};
  const a=success(evaluateEuropeanMarkToMarketScenarioSweep(low.request)),b=success(evaluateEuropeanMarkToMarketScenarioSweep(high.request));
  expect(a).toEqual(b);expect(a).not.toHaveProperty('reservedCash');expect(a).not.toHaveProperty('fundingContext');
});
