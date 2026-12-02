import {it, expect} from 'vitest';
import {buildLevels, TechnicalCalculationError} from '../../../../projects/packages/quant-core/src/cores/tecnico/levels.js';
import type {Pivot, LevelRole} from '../../../../projects/packages/quant-core/src/cores/tecnico/pivots.js';
import {fixture,bars,deepFreeze} from './fixtures.js';
const policy=fixture().technicalInput.policy;
const b=bars(Array(15).fill(103));
// Hand-authored pivot events isolate clustering/state machine from the detector.
export function pivot(originIndex:number, price=100, role:LevelRole='SUPPORT', right=1):Pivot {
  return {originIndex, price, role, originAt:b[originIndex]!.candle.timestamp,
    confirmedIndex:originIndex+right, confirmedAt:b[originIndex+right]!.closedAt};
}
it('TEC-06-A/B fixed-anchor groups at inclusive tolerance; no chain',()=>{
  const r=buildLevels(deepFreeze([pivot(7,102),pivot(1,100),pivot(4,101)]),b,policy);
  expect(r.map(x=>[x.anchor,x.price,x.members.length])).toEqual([[100,100.5,2],[102,102,1]]);
  expect(buildLevels([pivot(1,100),pivot(4,101)],b,{...policy,levelToleranceFraction:0})).toHaveLength(2);
});
it('TEC-06 roles separate and equal prices ordered by origin',()=>{
  const r=buildLevels([pivot(4),pivot(1),pivot(1,110,'RESISTANCE')],b,policy);
  expect(r.map(x=>x.role)).toEqual(['SUPPORT','RESISTANCE']);expect(r[0]!.members.map(x=>x.originIndex)).toEqual([1,4]);
});
it('TEC-07-A/B exactly two separated tests validate; one/too close do not',()=>{
  expect(buildLevels([pivot(1)],b,policy)[0]!.validated).toBe(false);
  expect(buildLevels([pivot(1),pivot(4)],b,policy)[0]!.touches.map(x=>x.originIndex)).toEqual([1,4]);
  const near=buildLevels([pivot(1),pivot(3),pivot(4)],b,policy)[0]!;
  expect(near.touches.map(x=>x.originIndex)).toEqual([1,4]);expect(near.decisions[1]!.reason).toBe('TOO_CLOSE');
});
it('TEC-07 no duplicate test, greedy not maximal retrospective selection',()=>{
  const r=buildLevels([pivot(1),pivot(1),pivot(3),pivot(4),pivot(7)],b,policy)[0]!;
  expect(r.touches.map(x=>x.originIndex)).toEqual([1,4,7]);
});
it('TEC-08-A equality 99 does not break; 98 breaks support100',()=>{
  const history=structuredClone(b);history[6]!.candle.close=99;
  expect(buildLevels([pivot(1),pivot(4)],history,policy)[0]!.validated).toBe(true);
  history[6]!.candle.close=98;
  const r=buildLevels([pivot(1),pivot(4)],history,policy)[0]!;
  expect(r.validated).toBe(false);expect(r.lastBreakIndex).toBe(6);expect(r.touches).toEqual([]);
});
it('TEC-08-B two NEW tests reconstruct; delayed old confirmation cannot resurrect',()=>{
  const history=structuredClone(b);history[6]!.candle.close=98;
  const old=pivot(5,100,'SUPPORT',2);
  const one=buildLevels([pivot(1),pivot(4),old,pivot(8)],history,policy)[0]!;
  expect(one.validated).toBe(false);expect(one.decisions.find(x=>x.pivot.originIndex===5)?.reason).toBe('BEFORE_BREAK');
  const two=buildLevels([pivot(1),pivot(4),old,pivot(8),pivot(11)],history,policy)[0]!;
  expect(two.touches.map(x=>x.originIndex)).toEqual([8,11]);expect(two.validFrom).toBe(b[12]!.closedAt);expect(two.availableAt).toBe(b[12]!.closedAt);
});
it('TEC-08 rupture before confirmation on same bar',()=>{
  const history=structuredClone(b);history[5]!.candle.close=98;
  expect(buildLevels([pivot(1),pivot(4)],history,policy)[0]!.touches).toEqual([]);
});
it('TEC-08 resistance mirrors strict upper break without role inversion',()=>{
  const history=structuredClone(b);const p=[pivot(1,110,'RESISTANCE'),pivot(4,110,'RESISTANCE')];
  history[6]!.candle.close=111.1;expect(buildLevels(p,history,policy)[0]!.validated).toBe(true);
  history[6]!.candle.close=112;const r=buildLevels(p,history,policy);expect(r[0]!.validated).toBe(false);expect(r.map(x=>x.role)).toEqual(['RESISTANCE']);
});
it('TEC-14 price not retroprojected before all members are known',()=>{
  const r=buildLevels([pivot(1,100),pivot(4,101),pivot(7,100)],b,policy)[0]!;
  expect(r.validFrom).toBe(b[5]!.closedAt);expect(r.priceDefinedAt).toBe(b[8]!.closedAt);expect(r.availableAt).toBe(b[8]!.closedAt);
});
it('TEC-16 midpoint avoids overflow, upper overflow rejected',()=>{
  const huge=b.map(x=>({...x,candle:{...x.candle,close:1e308}}));
  expect(buildLevels([pivot(1,1e308),pivot(4,1e308)],huge,{...policy,levelToleranceFraction:0})[0]!.price).toBe(1e308);
  expect(()=>buildLevels([pivot(1,Number.MAX_VALUE)],huge,policy)).toThrow(TechnicalCalculationError);
});
