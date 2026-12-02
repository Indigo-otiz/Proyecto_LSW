import { expect, it } from 'vitest';
import { request, collar, results, value } from './fixtures.js';

it.each(['CALL','PUT'] as const)('EPS-05/07: %s side reversal preserves unit payoff and reverses signed values', type => {
  for(const price of [0,80,100,120,1000]){
    const long=results(request(type==='CALL'?'LONG_CALL':'LONG_PUT',[price]))[0]!.components[0]!;
    const short=results(request(type==='CALL'?'SHORT_CALL':'SHORT_PUT',[price]))[0]!.components[0]!;
    if(long.kind!=='OPTION'||short.kind!=='OPTION')throw Error('fixture');
    expect(long.intrinsicUnit).toEqual(short.intrinsicUnit);
    for(const field of ['terminalValue','entryCashFlow','signedEntryCost','grossPnl'] as const)
      expect(value(long[field])+value(short[field])).toBe(0);
  }
});
it.each([1,2,7,100] as const)('EPS-05: quantity and multiplier scaling %s', scale => {
  const base=results(request('LONG_CALL',[120],1,1,3))[0]!;
  const q=results(request('LONG_CALL',[120],scale,1,3))[0]!;
  const m=results(request('LONG_CALL',[120],1,scale,3))[0]!;
  expect(value(q.grossPnl)).toBe(value(base.grossPnl)*scale);expect(q.grossPnl).toEqual(m.grossPnl);
});
it.each([0,.1,5,10000])('EPS-09/11: fees=%s change only net and summary projection', fee => {
  const input=collar();const before=results(input);input.fees.amount=fee;const after=results(input);
  after.forEach((p,i)=>{
    expect(p.components).toEqual(before[i]!.components);expect(p.grossPnl).toEqual(before[i]!.grossPnl);
    expect(value(p.netPnl)).toBe(value(p.grossPnl)-fee);
    if(p.summary.availability!=='AVAILABLE')throw Error('summary');
    expect(p.summary.value.total).toBe(value(p.netPnl));expect(p.summary.value.optionPnl).toBe(value(p.optionGrossPnl));
    expect(p.summary.value.underlyingPnl).toBe(value(p.underlyingGrossPnl));
  });
});
it('EPS-03: adding an alternative scenario never changes an existing economic result', () => {
  const single=results(request())[0]!;const multiple=results(request('LONG_CALL',[120,0,80,100]))[0]!;
  expect(multiple).toEqual(single);
});
