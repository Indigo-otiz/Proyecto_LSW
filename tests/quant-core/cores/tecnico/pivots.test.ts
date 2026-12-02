import {it, expect} from 'vitest';
import {detectPivots} from '../../../../projects/packages/quant-core/src/cores/tecnico/pivots.js';
import {fixture, bars, deepFreeze} from './fixtures.js';
const policy=fixture().technicalInput.policy;
it('TEC-05-A TEC-18-A manual lows yield origins 1/4, confirmations 2/5',()=>{
  expect(detectPivots(deepFreeze(bars()),policy).map(p=>[p.role,p.price,p.originIndex,p.confirmedIndex,p.confirmedAt]))
    .toEqual([['SUPPORT',100,1,2,'2026-10-26T16:30:00.000Z'],['SUPPORT',100,4,5,'2026-10-26T19:30:00.000Z']]);
});
it('TEC-05-A prefix before/after right confirmation',()=>{
  expect(detectPivots(bars().slice(0,2),policy)).toEqual([]);
  expect(detectPivots(bars().slice(0,3),policy).map(x=>x.originIndex)).toEqual([1]);
});
it.each([[103,100,100,103],[100,103,104],[100,100,100]].map(lows=>({lows})))('TEC-05-B ties/endpoints $lows',({lows})=>{
  expect(detectPivots(bars(lows),policy)).toEqual([]);
});
it('TEC-05 mirrored resistance and broad candle with both roles',()=>{
  expect(detectPivots(bars([100,100,100],[110,120,110]),policy).map(x=>[x.role,x.price])).toEqual([['RESISTANCE',120]]);
  expect(detectPivots(bars([103,100,103],[110,120,110]),policy).map(x=>x.role)).toEqual(['SUPPORT','RESISTANCE']);
});
it('TEC-05 asymmetric windows require all right neighbors',()=>{
  const p={...policy,pivotRight:2};
  expect(detectPivots(bars([103,100,103]),p)).toEqual([]);
  expect(detectPivots(bars([103,100,103,104]),p).map(x=>[x.originIndex,x.confirmedIndex])).toEqual([[1,3]]);
});
