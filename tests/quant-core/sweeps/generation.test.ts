import { expect, it } from 'vitest';
import { UuidSchema } from '@sixseven/contracts/common';
import { generateScenarios } from '../../../projects/packages/quant-core/src/scenarios/sweeps/generation.js';
import { expiry, mtm, manualMtm, manualExpiry, oneDimensional, grids } from './fixtures.js';
import { evaluateExpiryScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { success } from './fixtures.js';

it('ESS-02-A ESS-15-A generation terminal includes zero in explicit order',()=>{
  const request=expiry();expect(generateScenarios(request)).toEqual(manualExpiry(request,[0,80,100,120]));
});
it.each(oneDimensional)('ESS-03-A ESS-04-A ESS-11-A ESS-11-B 1D $name follows independent explicit points',fixture=>{
  const request=mtm('LONG_CALL',[fixture.axis]);
  expect(generateScenarios(request)).toEqual(manualMtm(request,fixture.changes));
});
it.each(grids)('ESS-08-A ESS-10-A ESS-12-A ESS-12-C $name is axis0 outer/axis1 inner',fixture=>{
  const request=mtm('COLLAR',fixture.axes), out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
  expect(generateScenarios(request)).toEqual(manualMtm(request,fixture.changes));
  expect(out.shape).toEqual(fixture.shape);expect(out.points.map(p=>p.coordinates)).toEqual(fixture.coordinates);
  expect(out.points.map(p=>p.flatIndex)).toEqual(fixture.changes.map((_,i)=>i));
});
it('ESS-12-B reversing axes preserves supplied orders rather than dimension/key precedence',()=>{
  const request=mtm('LONG_CALL',[{dimension:'VOLATILITY',values:[.4,.2]},{dimension:'SPOT',values:[120,80,100]}]);
  const expected=manualMtm(request,[{sigma:.4,spot:120},{sigma:.4,spot:80},{sigma:.4,spot:100},{sigma:.2,spot:120},{sigma:.2,spot:80},{sigma:.2,spot:100}]);
  expect(generateScenarios(request)).toEqual(expected);
});
it('ESS-11-C ESS-12-D ESS-12-E one point and 1xN/Nx1/1x1 have exact shapes and reversible indices',()=>{
  expect(success(evaluateExpiryScenarioSweep(expiry('LONG_CALL',[100]))).shape).toEqual([1]);
  for(const [n,m] of [[1,1],[1,3],[3,1],[2,3]]){
    const request=mtm('LONG_CALL',[{dimension:'SPOT',values:Array.from({length:n},(_,i)=>90+i)},{dimension:'VOLATILITY',values:Array.from({length:m},(_,j)=>.2+j*.1)}]);
    const out=success(evaluateEuropeanMarkToMarketScenarioSweep(request));
    expect(out.shape).toEqual([n,m]);expect(out.totalGenerated).toBe(n*m);
    out.points.forEach((point,k)=>{expect(point.coordinates).toEqual([Math.floor(k/m),k%m]);expect(point.coordinates[0]*m+point.coordinates[1]).toBe(k);});
  }
});
it('ESS-13-A UUIDv8 format is exact and in-list unique for every one of 2500 points',()=>{
  const scenarios=generateScenarios(expiry('LONG_CALL',Array.from({length:2500},(_,i)=>i)));
  expect(new Set(scenarios.map(s=>s.scenarioId)).size).toBe(2500);
  scenarios.forEach(s=>expect(UuidSchema.safeParse(s.scenarioId).success).toBe(true));
  expect(scenarios[0].scenarioId).toBe('00000000-0000-8000-8000-000000000000');
  expect(scenarios[5].scenarioId).toBe('00000000-0000-8000-8000-000000000005');
  expect(scenarios[16].scenarioId).toBe('00000000-0000-8000-8000-000000000010');
  expect(scenarios[2499].scenarioId).toBe('00000000-0000-8000-8000-0000000009c3');
});
it('ESS-08-C generation derives positive one-second T without truncation',()=>{
  const request=mtm('LONG_CALL',[{dimension:'VALUATION_TIME',values:['2026-12-31T23:59:59Z']}]);
  const out=generateScenarios(request);
  expect(out[0].assumptions.availability).toBe('AVAILABLE');
  if(out[0].assumptions.availability==='AVAILABLE')expect(out[0].assumptions.value.timeToExpiryYears).toBe(1/31536000);
  expect(request.baseScenario.assumptions.value.timeToExpiryYears).toBe(1);
});
