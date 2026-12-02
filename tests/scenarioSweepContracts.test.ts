import { expect, it } from 'vitest';
import * as contracts from '@sixseven/contracts';
import { ExpiryScenarioSweepRequestSchema, EuropeanMarkToMarketScenarioSweepRequestSchema } from '@sixseven/contracts/strategies';
import { TerminalSpotAxisSchema, EuropeanMtmAxisSchema, ExpiryScenarioSweepResultSchema, EuropeanMarkToMarketScenarioSweepResultSchema } from '@sixseven/contracts/quant';
import { evaluateExpiryScenarioSweep } from '../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { expiry, mtm, changed, grids, success } from './quant-core/sweeps/fixtures.js';

it('ESS-01-A ESS-01-B public schemas/root exports are additive and strict',()=>{
  for (const name of ['ExpiryScenarioSweepRequestSchema','EuropeanMarkToMarketScenarioSweepRequestSchema','TerminalSpotAxisSchema','EuropeanMtmAxisSchema','ExpiryScenarioSweepResultSchema','EuropeanMarkToMarketScenarioSweepResultSchema'])
    expect(contracts).toHaveProperty(name);
  expect(contracts.ScenarioInputSchema).toBeDefined();expect(contracts.ReadyCompositionSchema).toBeDefined();
  expect(ExpiryScenarioSweepRequestSchema.safeParse(expiry()).success).toBe(true);
  expect(EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse(mtm()).success).toBe(true);
});
it('ESS-02-B ESS-02-C ESS-02-D ESS-04-B contracts reject wrong-mode/empty/unknown axes and range syntax',()=>{
  const bad=[[],[{dimension:'SPOT',values:[]}],[{dimension:'UNKNOWN',values:[1]}],[{dimension:'SPOT',start:1,end:2,step:1}],
    [{dimension:'SPOT',values:['2026-01-01T00:00:00Z']}],[{dimension:'VALUATION_TIME',values:[1]}]];
  for(const axes of bad)expect(EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse({...mtm(),axes}).success).toBe(false);
  for(const dimension of ['SPOT','VOLATILITY','VALUATION_TIME','RATE','DIVIDEND_YIELD'])
    expect(ExpiryScenarioSweepRequestSchema.safeParse({...expiry(),axes:[{dimension,values:[1]}]}).success).toBe(false);
  expect(ExpiryScenarioSweepRequestSchema.safeParse({...expiry(),axes:[...expiry().axes,...expiry().axes]}).success).toBe(false);
});
it('ESS-03-B ESS-03-C base/context data are required even if overridden; portfolios/funding are absent',()=>{
  for(const [path,value] of [['baseScenario',undefined],['baseScenario.underlyingPrice',0],['baseScenario.assumptions.value.dividendYieldAnnual',undefined],
    ['fees',undefined],['composition.legs.0.entryPremiumPerUnit',contracts.unavailable('NOT_PROVIDED')]] as const)
    expect(EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse(changed(path,value)).success).toBe(false);
  for(const field of ['portfolio','funding','reservedCash','scenarios','pointId'])expect(EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse({...mtm(),[field]:[]}).success).toBe(false);
  expect(ExpiryScenarioSweepRequestSchema.safeParse(changed('baseScenario.scenarioId','00000000-0000-8000-8000-000000000000',expiry())).success).toBe(false);
});
it('ESS-04-C ESS-06-A ESS-06-B axis uniqueness is exact and UTC normalized',()=>{
  const distinct=EuropeanMtmAxisSchema.parse({dimension:'VOLATILITY',values:[.2,.20000000000000004]});
  expect(distinct.values).toEqual([.2,.20000000000000004]);
  for(const axis of [{dimension:'SPOT',values:[100,100]},{dimension:'RATE',values:[-0,+0]},
    {dimension:'VALUATION_TIME',values:['2026-01-01T00:00:00Z','2025-12-31T18:00:00-06:00']}])
    expect(EuropeanMtmAxisSchema.safeParse(axis).success).toBe(false);
  expect(TerminalSpotAxisSchema.safeParse({dimension:'TERMINAL_SPOT',values:[-0,+0]}).success).toBe(false);
});
it('ESS-08-D base T uses the existing one-second tolerance, never a new one',()=>{
  const path='baseScenario.assumptions.value.timeToExpiryYears';
  const inside=EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse(changed(path,1+1/31536000));
  expect(inside.success).toBe(true);
  if(inside.success)expect(inside.data.baseScenario.assumptions.value.timeToExpiryYears).toBe(1);
  expect(EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse(changed(path,1+2/31536000)).success).toBe(false);
});
it('ESS-14-A ESS-14-B result contracts reject incoherent shape, coords, axis projection and scenario correlation',()=>{
  const good=success(evaluateEuropeanMarkToMarketScenarioSweep(mtm('COLLAR',grids[0].axes)));
  expect(EuropeanMarkToMarketScenarioSweepResultSchema.safeParse(good).success).toBe(true);
  for(const [path,value] of [['shape.0',3],['totalGenerated',5],['points.0.flatIndex',1],['points.0.coordinates.0',1],
    ['points.0.axisValues.0',999],['points.0.scenario.underlyingPrice',999],['points.0.financialResult.context.inputId','10000000-0000-4000-8000-000000000999']] as const)
    expect(EuropeanMarkToMarketScenarioSweepResultSchema.safeParse(changed(path,value,good)).success).toBe(false);
  const terminal=success(evaluateExpiryScenarioSweep(expiry()));
  expect(ExpiryScenarioSweepResultSchema.safeParse(terminal).success).toBe(true);
  expect(ExpiryScenarioSweepResultSchema.safeParse({...terminal,shape:[4,1]}).success).toBe(false);
});
