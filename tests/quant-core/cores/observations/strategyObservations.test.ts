import { it, expect, vi } from 'vitest';
import { available, unavailable, CoreResultDTOSchema, type CoreEvaluationContext } from '@sixseven/contracts';
import * as domain from '../../../../projects/packages/quant-core/src/cores/index.js';
import { strategyPropiaCore } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/index.js';
import { technicalFixture, strategyFixture, fundamentalContext, negativeObservation, value, freeze } from './fixtures.js';

const age = 345600;
function evaluate(technical: unknown, cc = false, patch: Record<string, unknown> = {}) {
  const c = strategyFixture(cc);
  return strategyPropiaCore.evaluate({ ...c, strategyInput: { ...c.strategyInput, technical, ...patch } });
}
function prefix(c: ReturnType<typeof technicalFixture>, cutoff: string) {
  c.asOf = cutoff; c.evaluatedAt = cutoff;
  value(c.technicalInput.history).historicalRange.to = cutoff;
  value(c.technicalInput.quote).observedAt = cutoff;
  return c;
}

it('D1-02-A support uses the official analysis, preserves 100/two tests and exact times', () => {
  const projected = domain.observeCspSupport(technicalFixture(), age);
  expect(value(projected.observation)).toMatchObject({ majorSupport: 100, supportTestCount: 2, observedAt: '2026-10-26T20:59:00.000Z' });
  expect(projected.analysis.selection.support).toMatchObject({ validFrom: '2026-10-26T20:00:00.000Z',
    priceDefinedAt: '2026-10-26T20:00:00.000Z', availableAt: '2026-10-26T20:00:00.000Z' });
  expect(evaluate(projected.observation).status).toBe('PASS');
  expect(JSON.stringify(projected.trace)).toContain('TEST-SERIES');
});
it.each([100, 101])('D1-02-B support <= strike %s remains FAIL without epsilon', strike => {
  const c = strategyFixture();
  expect(evaluate(domain.observeCspSupport(technicalFixture(), age).observation, false,
    { market: available({ ...value(c.strategyInput.market), strike }) }).status).toBe('FAIL');
});
it('D1-02-D R-M rejected member moves price but never touch count', () => {
  const c = technicalFixture([103,100,104,101,104,104,100,104]);
  const p = domain.observeCspSupport(c, age);
  expect(value(p.observation)).toMatchObject({ majorSupport: 100.5, supportTestCount: 2 });
  expect(p.analysis.selection.support).toMatchObject({ lower: 99.495, upper: 101.505, availableAt: c.asOf });
  expect(p.analysis.selection.support!.members).toHaveLength(3);
  expect(p.analysis.selection.support!.decisions.map(x => x.reason)).toEqual(['ACCEPTED','TOO_CLOSE','ACCEPTED']);
  const s = strategyFixture(); s.asOf=c.asOf; s.evaluatedAt=c.evaluatedAt;
  expect(strategyPropiaCore.evaluate({ ...s, strategyInput: { ...s.strategyInput, technical: p.observation,
    account: available({ ...value(s.strategyInput.account), availableCash: 10025, willingToOwn: true }),
    market: available({ ...value(s.strategyInput.market), strike: 100.25 }) } }).status).toBe('PASS');
});
it('D1-03-A price changes only after a later member confirmation', () => {
  const lows=[103,100,103,104,100,104,104,101,104];
  const before=domain.observeCspSupport(prefix(technicalFixture(lows),'2026-10-26T22:00:00.000Z'),age);
  const after=domain.observeCspSupport(technicalFixture(lows),age);
  expect(value(before.observation).majorSupport).toBe(100);
  expect(value(after.observation).majorSupport).toBe(100.5);
  expect(after.analysis.selection.support).toMatchObject({ validFrom:'2026-10-26T20:00:00.000Z',
    priceDefinedAt:'2026-10-26T23:00:00.000Z', availableAt:'2026-10-26T23:00:00.000Z' });
});
it('D1-07-B full valid future suffix equals a physically truncated prefix', () => {
  const full=prefix(technicalFixture([103,100,103,104,100,104,103,99,104]),'2026-10-26T21:00:00.000Z');
  const truncated=structuredClone(full);
  value(truncated.technicalInput.history).bars.splice(7);
  expect(domain.observeCspSupport(full,age)).toEqual(domain.observeCspSupport(truncated,age));
  expect(value(domain.observeCspSupport(prefix(technicalFixture(),'2026-10-26T19:59:00.000Z'),age).observation))
    .toMatchObject({ supportAssessment:'NO_VALID_SUPPORT' });
});
it('D1-02-C / D1-03-B rupture clears touches, then two NEW touches revalidate', () => {
  const c=technicalFixture([103,100,103,104,100,104,98,104,100,104,104,100,104]);
  const h=value(c.technicalInput.history);
  h.bars[6]!.candle.close=98;
  const broken=domain.observeCspSupport(prefix(structuredClone(c),'2026-10-26T22:00:00.000Z'),age);
  expect(value(broken.observation)).toMatchObject({supportAssessment:'NO_VALID_SUPPORT'});
  const rebuilt=domain.observeCspSupport(c,age);
  // The low98 pivot is a separate unvalidated level; only two new100 tests count.
  expect(value(rebuilt.observation)).toMatchObject({majorSupport:100,supportTestCount:2});
  expect(rebuilt.analysis.selection.support!.touches.map(x=>x.originIndex)).toEqual([8,11]);
  expect(rebuilt.analysis.selection.support!.lastBreakAt).toBe('2026-10-26T21:00:00.000Z');
});
it('D1-02-C equality at the lower band is not a rupture', () => {
  const c=technicalFixture();const bar=value(c.technicalInput.history).bars[6]!;
  bar.candle.low=99;bar.candle.close=99;
  const p=domain.observeCspSupport(c,age);
  expect(value(p.observation).supportTestCount).toBe(2);
  expect(p.analysis.selection.support!.lastBreakAt).toBeNull();
});
it.each([345600,345601,388800,432000,432001])('D1-03-C age boundary %s preserves both policies', historyAge => {
  const c=technicalFixture(); const end=Date.parse(c.asOf);
  c.asOf=new Date(end+historyAge*1000).toISOString();c.evaluatedAt=c.asOf;
  value(c.technicalInput.quote).observedAt=new Date(Date.parse(c.asOf)-60000).toISOString();
  const p=domain.observeCspSupport(c,age);
  if(historyAge===345600)expect(p.observation.availability).toBe('AVAILABLE');
  else expect(p.observation).toMatchObject({availability:'UNAVAILABLE',reason:{code:'STALE_DATA'}});
  if(historyAge<=432000)expect(p.analysis.issues).toEqual([]);
});
it.each(['missing','insufficient','symbol','duplicate','ohlc','quoteFuture','timeframe'])('D1-02-C / D1-07-A invalid technical %s stays unavailable', kind => {
  const c=technicalFixture();const h=value(c.technicalInput.history);
  if(kind==='missing')c.technicalInput.history=unavailable('NOT_PROVIDED');
  if(kind==='insufficient')h.bars.splice(1);
  if(kind==='symbol')h.symbol='OTHER';
  if(kind==='timeframe')h.timeframe='1Day';
  if(kind==='duplicate')h.bars[1]=structuredClone(h.bars[0]!);
  if(kind==='ohlc')h.bars[1]!.candle.low=111;
  if(kind==='quoteFuture')value(c.technicalInput.quote).observedAt='2026-10-27T00:00:00.000Z';
  expect(domain.observeCspSupport(c,age).observation.availability).toBe('UNAVAILABLE');
});
it('EP-15-A complete computed absence produces FAIL without invented support', () => {
  const p=domain.observeCspSupport(technicalFixture([103,102,103,104,104,104,103]),age);
  expect(value(p.observation)).toMatchObject({supportAssessment:'NO_VALID_SUPPORT'});
  expect(value(p.observation)).not.toHaveProperty('majorSupport');
  expect(evaluate(p.observation).status).toBe('FAIL');
});
it('EP-15-A C02 accepts a dated negative assessment with analysis reference', () => {
  const result=evaluate(available(negativeObservation()));
  expect(result.status).toBe('FAIL');expect(result.confidence).toBe(1);
  expect(result.evidence.some(e=>e.observedValue==='NO_VALID_SUPPORT'&&e.interpretation==='FAIL')).toBe(true);
});
it.each(['analysisRef','source','observedAt','symbol'])('EP-15-B negative missing %s is UNAVAILABLE', key => {
  const n:Record<string,unknown>=negativeObservation();delete n[key];
  expect(evaluate(available(n)).status).toBe('UNAVAILABLE');
});
it.each(['future','wrongCut','wrongSymbol','stale'])('EP-15-B negative %s is not accepted as complete', kind => {
  const n=negativeObservation();
  if(kind==='future')n.observedAt='2026-10-27T00:00:00.000Z';
  if(kind==='wrongCut')n.analysisRef.asOf='2026-10-25T21:00:00.000Z';
  if(kind==='wrongSymbol')n.analysisRef.symbol='OTHER';
  if(kind==='stale')n.observedAt='2026-10-20T21:00:00.000Z';
  expect(evaluate(available(n)).status).toBe('UNAVAILABLE');
});
it('EP-15-C positive compatibility; independent missing portfolio no longer hides a known negative (EP-11 1.3.0)', () => {
  const s=strategyFixture();
  expect(evaluate(s.strategyInput.technical).status).toBe('PASS');
  expect(evaluate(available({...value(s.strategyInput.technical),supportTestCount:1})).status).toBe('FAIL');
  // EP-11 1.3.0: la cartera ausente es independiente; el incumplimiento demostrado de soporte decide FAIL y la cartera sigue declarada.
  const r=evaluate(available(negativeObservation()),false,{account:unavailable('NOT_PROVIDED')});
  expect(r.status).toBe('FAIL');
  expect(r.evidence.some(e=>e.metric.startsWith('EP-12.issue.account'))).toBe(true);
  // Sin ese incumplimiento, la misma cartera ausente mantiene UNAVAILABLE.
  expect(evaluate(s.strategyInput.technical,false,{account:unavailable('NOT_PROVIDED')}).status).toBe('UNAVAILABLE');
  expect(r.evidence.some(e=>e.observedValue==='NO_VALID_SUPPORT'&&e.interpretation==='FAIL')).toBe(true);
});
it('D1-04-B public C05 CSP projection has no CC exception and retains source dates/policy', async () => {
  const c=fundamentalContext();const p=await domain.observeFundamentalEligibility(c,age);
  expect(value(p.observation)).toMatchObject({eligibleToOwn:true,observedAt:'2026-10-26T20:59:00.000Z'});
  expect(JSON.stringify(p.trace)).toContain('2026-10-25T12:00:00.000Z');
  expect(JSON.stringify(p.trace)).toContain('SOURCE_DATES');
  for(const metrics of [{debtToEquity:2.4},{currentRatio:0.9,quickRatio:0.7},{eps:-1}]){
    const negative=fundamentalContext();Object.assign(negative.fundamentalInput!.metrics as object,metrics);
    const projection=await domain.observeFundamentalEligibility(negative,age);
    expect(value(projection.observation).eligibleToOwn).toBe(false);
    expect(evaluate(strategyFixture().strategyInput.technical,false,{fundamental:projection.observation}).status).toBe('FAIL');
  }
});
it.each(['policy','publishedAt','source','observedAt'])('D1-04-C absent fundamental %s is UNAVAILABLE with no defaults', async key => {
  const c=fundamentalContext();delete c.fundamentalInput![key];
  const before=structuredClone(c);
  expect((await domain.observeFundamentalEligibility(c,age)).observation.availability).toBe('UNAVAILABLE');
  expect(c).toEqual(before);
});
it('D1-04-C fundamental independent of account; dated publication cannot be rejuvenated', async () => {
  const c=fundamentalContext();const p=await domain.observeFundamentalEligibility(c,age);
  expect(value(p.observation).eligibleToOwn).toBe(true);
  expect(evaluate(strategyFixture().strategyInput.technical,false,{fundamental:p.observation,account:unavailable('NOT_PROVIDED')}).status).toBe('UNAVAILABLE');
  c.fundamentalInput!.publishedAt='2026-06-01T00:00:00.000Z'; // >120 días antes del corte (C05 1.1.0)
  expect((await domain.observeFundamentalEligibility(c,age)).observation).toMatchObject({availability:'UNAVAILABLE',reason:{code:'STALE_DATA'}});
});
it.each(['observedAt','publishedAt'])('D1-07-A fundamental future %s rejected without changing cutoff', async key => {
  const c=fundamentalContext();c.fundamentalInput![key]='2026-10-27T00:00:00.000Z';
  expect((await domain.observeFundamentalEligibility(c,age)).observation.availability).toBe('UNAVAILABLE');
  expect(c.asOf).toBe('2026-10-26T21:00:00.000Z');
});
it.each(['NEUTRAL','SLIGHTLY_BULLISH','OTHER'])('D1-05-A/B explicit CC %s gives existing rule result', trend => {
  const c=strategyFixture(true);
  const p=domain.observeCcTrend(c,{symbol:'TEST',source:'TEST',observedAt:c.asOf,trend,
    observationId:'TEST-TREND',method:'EXPLICIT-TEST',version:'1'},age);
  expect(evaluate(p.observation,true).status).toBe(trend==='OTHER'?'FAIL':'PASS');
});
it.each([undefined,{trend:'NEUTRAL'},{channel:'HORIZONTAL'},{status:'PASS'}])('D1-05-C no invented classifier from %j', raw => {
  const p=domain.observeCcTrend(strategyFixture(true),raw,age);
  expect(p.observation.availability).toBe('UNAVAILABLE');
  expect(evaluate(p.observation,true).status).toBe('UNAVAILABLE');
});
it('D1-07-A future CC trend / market / account / willingness retains missing-specific evidence', () => {
  const s=strategyFixture(true);const future='2026-10-27T00:00:00.000Z';
  expect(domain.observeCcTrend(s,{symbol:'TEST',source:'TEST',observedAt:future,trend:'NEUTRAL',
    observationId:'TEST',method:'TEST',version:'1'},age).observation.availability).toBe('UNAVAILABLE');
  const c=strategyFixture();
  for(const field of ['market','account','fundamental'] as const){
    const r=strategyPropiaCore.evaluate({...c,strategyInput:{...c.strategyInput,
      [field]:available({...value(c.strategyInput[field]),observedAt:future})}});
    expect(r.status).toBe('UNAVAILABLE');expect(r.evidence.some(e=>e.observedValue==='INVALID_DATA')).toBe(true);
  }
});
it('D1-07 deterministic frozen inputs, pure trace composition survives strict C00 parser', async () => {
  const c=freeze(technicalFixture()), f=freeze(fundamentalContext());
  const now=vi.spyOn(Date,'now').mockImplementation(()=>{throw Error('clock');});
  const random=vi.spyOn(Math,'random').mockImplementation(()=>{throw Error('random');});
  const net=vi.spyOn(globalThis,'fetch').mockImplementation(()=>{throw Error('network');});
  try{
    const p=domain.observeCspSupport(c,age);expect(domain.observeCspSupport(c,age)).toEqual(p);
    const fund=await domain.observeFundamentalEligibility(f,age);
    expect(await domain.observeFundamentalEligibility(f,age)).toEqual(fund);
    const result=evaluate(p.observation,false,{fundamental:fund.observation});
    const traced=CoreResultDTOSchema.parse({...result,evidence:[...result.evidence,...p.trace,...fund.trace]});
    expect(traced.status).toBe('PASS');expect(traced.score).toBe(result.score);
    expect(traced.evidence).toHaveLength(result.evidence.length+p.trace.length+fund.trace.length);
  }finally{now.mockRestore();random.mockRestore();net.mockRestore();}
});
