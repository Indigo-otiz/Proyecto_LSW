import { expect, it } from 'vitest';
import { request, results, value } from './fixtures.js';

it.each(['LONG_CALL','SHORT_CALL'] as const)('EPS-13: %s very large signed P&L is finite', kind => {
  const x=request(kind,[1e300],1,1,0);x.composition.legs[0]!.contract.strike=1;
  expect(value(results(x)[0]!.netPnl)).toBe(kind==='LONG_CALL'?1e300:-1e300);
});
it('EPS-13: unit payoff remains available when scale overflows', () => {
  const p=results(request('LONG_CALL',[1e308],2,10,0))[0]!;const c=p.components[0]!;
  if(c.kind!=='OPTION')throw Error('fixture');expect(c.intrinsicUnit.availability).toBe('AVAILABLE');
  expect(c.terminalValue).toMatchObject({availability:'UNAVAILABLE',value:null,reason:{code:'INVALID_DATA'}});
  expect(JSON.stringify(p)).not.toMatch(/Infinity|NaN/);
});
it('EPS-13: no rounding to cents', () => {
  const x=request('LONG_CALL',[100.001],1,1,0);const c=results(x)[0]!.components[0]!;
  expect(value(c.grossPnl)).toBeCloseTo(.001,12);expect(value(c.grossPnl)).not.toBe(0);
});
it('EPS-13: fractional equivalent formulas need not agree bit for bit', () => {
  const x=request('LONG_CALL',[.3],3,7,.1);x.composition.legs[0]!.contract.strike=.1;
  const c=results(x)[0]!.components[0]!;
  const sum=value(c.terminalValue)+value(c.entryCashFlow);
  const stable=((.3-.1)-.1)*3*7;
  expect(value(c.grossPnl)).toBe(stable);expect(value(c.grossPnl)).toBeCloseTo(sum,12);
});
it('EPS-05/13: individually safe quantities with product above safe integer remain valid', () => {
  const x=request('LONG_CALL',[100],Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,0);
  expect(value(results(x)[0]!.netPnl)).toBe(0);
});
