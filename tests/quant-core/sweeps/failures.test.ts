import { expect, it, vi, afterEach } from 'vitest';
import * as expiryEngine from '../../../projects/packages/quant-core/src/expiry/evaluateExpiryPayoffScenarios.js';
import * as mtmEngine from '../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
import * as generator from '../../../projects/packages/quant-core/src/scenarios/sweeps/generation.js';
import { evaluateExpiryScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { expiry, mtm, fields, manualExpiry, manualMtm, success, changed } from './fixtures.js';
afterEach(()=>vi.restoreAllMocks());
const unexpected={category:'INTERNAL',reasonCode:'UNEXPECTED'};

it.each(['expiry','mtm'] as const)('ESS-17-B %s returns DomainFailure intact, no partial success/retry',mode=>{
  const failure={category:'INTERNAL' as const,reasonCode:'NUMERICAL_INVARIANT_FAILED',details:{safe:'fixture'}};
  const spy=mode==='expiry'?vi.spyOn(expiryEngine,'evaluateExpiryPayoffScenarios').mockReturnValue(failure):vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios').mockReturnValue(failure);
  expect(mode==='expiry'?evaluateExpiryScenarioSweep(expiry()):evaluateEuropeanMarkToMarketScenarioSweep(mtm())).toBe(failure);
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockReturnValue({category:'VALIDATION',reasonCode:'DELEGATE_VALIDATION'});
  expect(mode==='expiry'?evaluateExpiryScenarioSweep(expiry()):evaluateEuropeanMarkToMarketScenarioSweep(mtm())).toEqual({category:'VALIDATION',reasonCode:'DELEGATE_VALIDATION'});
});
it.each(['expiry','mtm'] as const)('ESS-17-C %s programmer exception is visible INTERNAL, sanitized and never partial',mode=>{
  const spy=mode==='expiry'?vi.spyOn(expiryEngine,'evaluateExpiryPayoffScenarios'):vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios');
  spy.mockImplementation(()=>{throw Error('private path/stack/message');});
  const out=mode==='expiry'?evaluateExpiryScenarioSweep(expiry()):evaluateEuropeanMarkToMarketScenarioSweep(mtm());
  expect(out).toEqual(unexpected);expect(JSON.stringify(out)).not.toContain('private');expect(spy).toHaveBeenCalledTimes(1);
});
it('ESS-17-C unexpected generation bug is not converted into INVALID_INPUT or Availability',()=>{
  const spy=vi.spyOn(generator,'generateScenarios').mockImplementation(()=>{throw {category:'VALIDATION',reasonCode:'THROWN_DOMAIN_OBJECT'};});
  expect(evaluateEuropeanMarkToMarketScenarioSweep(mtm())).toEqual(unexpected);expect(spy).toHaveBeenCalledTimes(1);
});
it.each(['expiry','mtm'] as const)('ESS-14-C %s missing/extra/reordered results fail globally without zip truncation',mode=>{
  const exp=expiry(),mark=mtm(),valid=mode==='expiry'?success(expiryEngine.evaluateExpiryPayoffScenarios({...fields(exp),scenarios:manualExpiry(exp,[0,80,100,120])})):
    success(mtmEngine.evaluateEuropeanMarkToMarketScenarios({...fields(mark),scenarios:manualMtm(mark,[{spot:120},{spot:80},{spot:100}])}));
  const spy=mode==='expiry'?vi.spyOn(expiryEngine,'evaluateExpiryPayoffScenarios'):vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios');
  for(const broken of [[],valid.slice(1),[...valid,valid[0]], [...valid].reverse()]){
    spy.mockReturnValue(broken as never);
    expect(mode==='expiry'?evaluateExpiryScenarioSweep(exp):evaluateEuropeanMarkToMarketScenarioSweep(mark)).toEqual(unexpected);
  }
});
it('ESS-14-C corrupted scenario/context is rejected, not repaired or relabeled',()=>{
  const request=mtm(),valid=success(mtmEngine.evaluateEuropeanMarkToMarketScenarios({...fields(request),scenarios:manualMtm(request,[{spot:120},{spot:80},{spot:100}])}));
  const spy=vi.spyOn(mtmEngine,'evaluateEuropeanMarkToMarketScenarios');
  for(const [path,value] of [['0.result.value.scenario.underlyingPrice',999],['0.context.inputId','10000000-0000-4000-8000-000000000999'],
    ['0.context.inputRef.id','10000000-0000-4000-8000-000000000999'],['0.context.instrument.underlyingSymbol','QQQ'],
    ['0.context.valuationAt','2025-12-31T00:00:00.000Z'],['0.context.contractVersion','2.0.0'],['0.context.currency','EUR']] as const){
    spy.mockReturnValue(changed(path,value,valid) as never);
    expect(evaluateEuropeanMarkToMarketScenarioSweep(request)).toEqual(unexpected);
  }
});
