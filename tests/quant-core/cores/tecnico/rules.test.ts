import {it,expect} from 'vitest';
import {selectLevels,evaluateTechnicalRule as rule,describeChannel} from '../../../../projects/packages/quant-core/src/cores/tecnico/rules.js';
import type {TechnicalLevel} from '../../../../projects/packages/quant-core/src/cores/tecnico/levels.js';
import type {LevelRole} from '../../../../projects/packages/quant-core/src/cores/tecnico/pivots.js';
import {deepFreeze} from './fixtures.js';

// Explicit valid levels keep selection/rule oracles independent from detection/clustering.
function level(price:number,role:LevelRole,extra:Partial<TechnicalLevel>={}):TechnicalLevel {
  return {role,price,anchor:price,anchorAt:'2026-10-01T00:00:00Z',lower:price,upper:price,
    members:[],touches:[{} as any,{} as any],decisions:[],lastBreakAt:null,lastBreakIndex:null,
    priceDefinedAt:'2026-10-03T00:00:00Z',validFrom:'2026-10-03T00:00:00Z',availableAt:'2026-10-03T00:00:00Z',validated:true,...extra};
}
it('TEC-09-B nearest valid support100/resistance110 with spot105',()=>{
  const ls=deepFreeze([level(95,'SUPPORT'),level(100,'SUPPORT'),level(110,'RESISTANCE'),level(120,'RESISTANCE'),level(104,'SUPPORT',{validated:false})]);
  const s=selectLevels(ls,105);expect([s.support?.price,s.resistance?.price]).toEqual([100,110]);
});
it('TEC-09 tie break count then availableAt then anchorAt',()=>{
  const base=level(100,'SUPPORT');
  const more=level(100,'SUPPORT',{touches:[{} as any,{} as any,{} as any]});
  expect(selectLevels([base,more],105).support).toBe(more);
  const recent=level(100,'SUPPORT',{availableAt:'2026-10-04T00:00:00Z'});
  expect(selectLevels([base,recent],105).support).toBe(recent);
  const early=level(100,'SUPPORT',{anchorAt:'2026-09-30T00:00:00Z'});
  expect(selectLevels([base,early],105).support).toBe(early);
});
it.each([[99,true],[100,false],[101,false]])('TEC-10-A CSP strike %s is %s', (strike,pass)=>{
  expect(rule('CASH_SECURED_PUT',105,strike,undefined,{support:level(100,'SUPPORT'),resistance:null}).passed).toBe(pass);
});
it('TEC-10-B no valid support is known failure with no probability invented',()=>{
  expect(rule('CASH_SECURED_PUT',105,99,undefined,{support:null,resistance:null})).toMatchObject({passed:false,code:'NO_VALID_SUPPORT'});
});
it.each([[99,true],[100,true],[98.999,false]])('TEC-11-A CC spot%s %s at d=.01', (spot,pass)=>{
  expect(rule('COVERED_CALL',spot,undefined,.01,{support:null,resistance:level(100,'RESISTANCE')}).passed).toBe(pass);
});
it('TEC-11-B spot above every resistance fails; missing support does not block CC',()=>{
  const s=selectLevels([level(100,'RESISTANCE')],101);
  expect(rule('COVERED_CALL',101,undefined,.01,s)).toMatchObject({passed:false,code:'NO_VALID_RESISTANCE'});
  expect(rule('COVERED_CALL',100,undefined,0,selectLevels([level(100,'RESISTANCE')],100)).passed).toBe(true);
});
it('TEC-12-A channel S100/R110/spot105 has width10 and position.5',()=>{
  expect(describeChannel({support:level(100,'SUPPORT'),resistance:level(110,'RESISTANCE')},105))
    .toEqual({availability:'AVAILABLE',value:{width:10,position:.5},reason:null});
});
it.each([{name:'missing',resistance:null},{name:'degenerate',resistance:level(100,'RESISTANCE')}])('TEC-12-B channel missing/degenerate $name', ({resistance})=>{
  expect(describeChannel({support:level(100,'SUPPORT'),resistance},100)).toEqual({availability:'UNAVAILABLE',value:null,reason:{code:'NOT_APPLICABLE'}});
});
it('TEC-16-B no decision epsilon for adjacent representable values',()=>{
  expect(rule('CASH_SECURED_PUT',105,100,undefined,{support:level(100,'SUPPORT'),resistance:null}).passed).toBe(false);
  const above=(100-99)/100+Number.EPSILON;
  expect(rule('COVERED_CALL',99,undefined,.01-Number.EPSILON,{support:null,resistance:level(100,'RESISTANCE')}).passed).toBe(false);
  expect(above).toBeGreaterThan(.01);
});
