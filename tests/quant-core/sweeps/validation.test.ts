import { expect, it, vi, afterEach } from 'vitest';
import { sweepCardinality } from '../../../projects/packages/contracts/src/quant/scenarioSweepAxes.js';
import * as generator from '../../../projects/packages/quant-core/src/scenarios/sweeps/generation.js';
import * as expiryEngine from '../../../projects/packages/quant-core/src/expiry/evaluateExpiryPayoffScenarios.js';
import * as mtmEngine from '../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
import { evaluateExpiryScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { mtm, expiry, changed, success } from './fixtures.js';
afterEach(()=>vi.restoreAllMocks());
const invalid={category:'VALIDATION',reasonCode:'INVALID_INPUT'};
it('ESS-02-B ESS-02-C ESS-02-D ESS-05-A ESS-05-B axes invalid fail before expansion and delegates',()=>{
  const gen=vi.spyOn(generator,'generateScenarios'), exp=vi.spyOn(expiryEngine,'evaluateExpiryPayoffScenarios'), mark=vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios');
  const cases=[[],[{dimension:'SPOT',values:[]}],[{dimension:'UNKNOWN',values:[1]}],
    ...['SPOT','VOLATILITY','RATE','DIVIDEND_YIELD','VALUATION_TIME'].map(dimension=>[{dimension,values:dimension==='VALUATION_TIME'?['2026-01-01T00:00:00Z']:[1]},{dimension,values:dimension==='VALUATION_TIME'?['2026-02-01T00:00:00Z']:[2]}]),
    [{dimension:'SPOT',values:[1]},{dimension:'RATE',values:[0]},{dimension:'VOLATILITY',values:[.2]}],
    ...['TERMINAL_SPOT','strike','quantity','multiplier','fees','reservedCash'].map(dimension=>[{dimension,values:[1]}])];
  for(const axes of cases)expect(evaluateEuropeanMarkToMarketScenarioSweep({...mtm(),axes} as never)).toEqual(invalid);
  expect(evaluateExpiryScenarioSweep({...expiry(),axes:[{dimension:'VOLATILITY',values:[.2]}]} as never)).toEqual(invalid);
  expect(gen).not.toHaveBeenCalled();expect(exp).not.toHaveBeenCalled();expect(mark).not.toHaveBeenCalled();
});
it('ESS-04-B ESS-06-A ESS-06-B ESS-07-C primitive/duplicate values reject before expansion',()=>{
  const gen=vi.spyOn(generator,'generateScenarios');
  for(const axis of [{dimension:'SPOT',values:[100,100]},{dimension:'RATE',values:[-0,+0]},
    {dimension:'VALUATION_TIME',values:['2026-01-01T00:00:00Z','2025-12-31T18:00:00-06:00']},
    {dimension:'SPOT',start:0,end:10,step:1},{dimension:'VOLATILITY',values:['.2']},
    ...[NaN,Infinity,-Infinity].flatMap(value=>['SPOT','VOLATILITY','RATE','DIVIDEND_YIELD'].map(dimension=>({dimension,values:[value]}))),
    ...['invalid','2026-01-01T00:00:00'].map(value=>({dimension:'VALUATION_TIME',values:[value]})),
    ...['VOLATILITY','DIVIDEND_YIELD'].map(dimension=>({dimension,values:[-1]}))])
    expect(evaluateEuropeanMarkToMarketScenarioSweep({...mtm(),axes:[axis]} as never)).toEqual(invalid);
  expect(evaluateExpiryScenarioSweep({...expiry(),axes:[{dimension:'TERMINAL_SPOT',values:[-0,+0]}]} as never)).toEqual(invalid);
  for(const value of [NaN,Infinity,-Infinity,-1])
    expect(evaluateExpiryScenarioSweep({...expiry(),axes:[{dimension:'TERMINAL_SPOT',values:[value]}]} as never)).toEqual(invalid);
  expect(gen).not.toHaveBeenCalled();
});
it('ESS-06-C matching values across different dimensions are not duplicates',()=>{
  expect(success(evaluateEuropeanMarkToMarketScenarioSweep(mtm('LONG_CALL',[{dimension:'SPOT',values:[1]},{dimension:'VOLATILITY',values:[1]}]))).totalGenerated).toBe(1);
});
it('ESS-07-A terminal zero is valid; MTM zero is invalid even in expiry',()=>{
  expect(success(evaluateExpiryScenarioSweep(expiry('LONG_CALL',[0]))).points[0].scenario.underlyingPrice).toBe(0);
  expect(evaluateEuropeanMarkToMarketScenarioSweep(changed('axes',[{dimension:'SPOT',values:[0]}]) as never)).toEqual(invalid);
  const request=mtm('LONG_CALL',[{dimension:'VALUATION_TIME',values:['2027-01-01T00:00:00Z']}]);
  expect(evaluateEuropeanMarkToMarketScenarioSweep(changed('baseScenario.underlyingPrice',0,request) as never)).toEqual(invalid);
});
it('ESS-07-D ESS-03-B existing F0 validation owns composition/history/currency/horizon',()=>{
  for(const [path,value] of [['composition.legs',[]],['fees',undefined],['fees.amount',-1],['fees.currency','EUR'],
    ['composition.legs.0.entryPremiumPerUnit',{availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'}}],
    ['composition.legs.0.contract.strike',0],['composition.legs.0.contractQuantity',1.5],['composition.legs.0.contract.multiplier',undefined],
    ['baseScenario.expirationAt','2028-01-01T00:00:00Z'],['baseScenario.assumptions.value.dividendYieldAnnual',undefined]] as const)
    expect(evaluateEuropeanMarkToMarketScenarioSweep(changed(path,value) as never)).toEqual(invalid);
  const collar=mtm('COLLAR');
  expect(evaluateEuropeanMarkToMarketScenarioSweep(changed('composition.legs.1.contract.expirationAt','2028-01-01T00:00:00Z',collar) as never)).toEqual(invalid);
  expect(evaluateEuropeanMarkToMarketScenarioSweep(changed('composition.underlyingPosition.value.costBasisPerUnit',{availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'}},collar) as never)).toEqual(invalid);
});
it('ESS-08-B ESS-17-A invalid generated time fails globally before the financial call',()=>{
  const spy=vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios');
  for(const time of ['2025-12-30T00:00:00Z','2027-01-01T00:00:01Z'])
    expect(evaluateEuropeanMarkToMarketScenarioSweep({...mtm(),axes:[{dimension:'VALUATION_TIME',values:['2026-01-01T00:00:00Z',time]}]} as never)).toEqual(invalid);
  expect(spy).not.toHaveBeenCalled();
});
it('ESS-09-B ESS-09-C excess cardinal rejects before generation/engine without override or truncation',()=>{
  const gen=vi.spyOn(generator,'generateScenarios'), spy=vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios');
  const axes=[{dimension:'SPOT',values:Array.from({length:50},(_,i)=>i+1)},{dimension:'VOLATILITY',values:Array.from({length:51},(_,j)=>j/100)}];
  expect(evaluateEuropeanMarkToMarketScenarioSweep({...mtm(),axes} as never)).toEqual(invalid);
  expect(evaluateExpiryScenarioSweep({...expiry(),axes:[{dimension:'TERMINAL_SPOT',values:Array.from({length:2501},(_,i)=>i)}]} as never)).toEqual(invalid);
  expect(evaluateEuropeanMarkToMarketScenarioSweep({...mtm(),MAX_GENERATED_SCENARIOS:9999} as never)).toEqual(invalid);
  const sparse:number[]=[];sparse.length=2**32-1;
  expect(evaluateExpiryScenarioSweep({...expiry(),axes:[{dimension:'TERMINAL_SPOT',values:sparse}]} as never)).toEqual(invalid);
  expect(gen).not.toHaveBeenCalled();expect(spy).not.toHaveBeenCalled();
});
it('ESS-09-A ESS-09-D ESS-10-B cardinal guard matches independent BigInt and exact boundary products',()=>{
  for(const shape of [[1],[2500],[50,50],[1,2500],[2500,1],[25,100]])expect(sweepCardinality(shape)).toBe(shape.reduce((n,m)=>n*m,1));
  for(const shape of [[],[0],[2501],[1,2501],[2501,1],[50,51],[1,1,1],[Number.MAX_SAFE_INTEGER],[1.5],[NaN],[Infinity]])expect(sweepCardinality(shape)).toBeUndefined();
  const sizes=[1,2,49,50,51,100,2500,2501,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER+1];
  for(const n of sizes)for(const m of sizes){
    const accepted=Number.isSafeInteger(n)&&Number.isSafeInteger(m)&&BigInt(n)*BigInt(m)<=2500n;
    expect(sweepCardinality([n,m])).toBe(accepted?Number(BigInt(n)*BigInt(m)):undefined);
  }
});
it('ESS-17-D unsupported version is separate from structural errors',()=>{
  expect(evaluateEuropeanMarkToMarketScenarioSweep(changed('contractVersion','2.0.0') as never)).toEqual({category:'VALIDATION',reasonCode:'UNSUPPORTED_CONTRACT_VERSION'});
  expect(evaluateExpiryScenarioSweep(changed('contractVersion','2.0.0',expiry()) as never)).toEqual({category:'VALIDATION',reasonCode:'UNSUPPORTED_CONTRACT_VERSION'});
  const both=changed('axes',[{dimension:'SPOT',values:[0]}],changed('contractVersion','2.0.0'));
  expect(evaluateEuropeanMarkToMarketScenarioSweep(both as never)).toEqual(invalid);
});
