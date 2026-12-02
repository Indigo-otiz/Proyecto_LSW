import {describe,it,expect,vi} from 'vitest';
import {CoreResultDTOSchema} from '@sixseven/contracts';
import {analyzeTechnical as analyze,evaluateTechnical,technicalCore} from '../../../../projects/packages/quant-core/src/cores/tecnico/index.js';
import {CoreRegistry,coreRegistry} from '../../../../projects/packages/quant-core/src/cores/coreRegistry.js';
import {fixture,bars,deepFreeze} from './fixtures.js';

function ccFixture() {
  const f=fixture('COVERED_CALL');f.technicalInput.history.value.bars=bars([103,103,103,103,103,103,103],[108,110,108,108,110,108,108]);return f;
}
describe('TEC-13/15 complete evaluation',()=>{
  it.each(['CASH_SECURED_PUT','COVERED_CALL'] as const)('TEC-01-A TEC-13-B TEC-15-B valid PASS %s',strategy=>{
    const f=strategy==='COVERED_CALL'?ccFixture():fixture();const r=evaluateTechnical(f);
    expect(CoreResultDTOSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({coreId:'TECNICO',status:'PASS',score:1,confidence:1,signal:'SELL',freshnessSeconds:60});
  });
  it('TEC-13-B complete unfavorable CSP is FAIL0/1/NONE',()=>{
    const f=fixture();f.technicalInput.strike=100;expect(evaluateTechnical(f)).toMatchObject({status:'FAIL',score:0,confidence:1,signal:'NONE'});
  });
  it('TEC-10-B enough flat history is FAIL; insufficient is UNAVAILABLE',()=>{
    const f=fixture();f.technicalInput.history.value.bars=bars(Array(7).fill(103));expect(analyze(f).rule?.code).toBe('NO_VALID_SUPPORT');
    expect(evaluateTechnical(f).status).toBe('FAIL');f.technicalInput.history.value.bars=bars([103,100]);
    const a=analyze(f);expect(a.result).toMatchObject({status:'UNAVAILABLE',confidence:0});expect(a.issues.some(x=>x.code==='INSUFFICIENT_HISTORY')).toBe(true);
  });
  it('TEC-11 no support or strike required CC; absence of resistance is FAIL',()=>{
    const f:any=ccFixture();delete f.technicalInput.strike;expect(evaluateTechnical(f).status).toBe('PASS');
    f.technicalInput.quote.value.spot=111;expect(evaluateTechnical(f).status).toBe('FAIL');
  });
  it('TEC-13-A missing data dominates a known strike failure and keeps partial evidence',()=>{
    const f:any=fixture();f.technicalInput.strike=101;delete f.technicalInput.inputId;
    const a=analyze(f);expect(a.rule?.passed).toBe(false);expect(a.result).toMatchObject({status:'UNAVAILABLE',score:0,confidence:0,signal:'NONE'});
    expect(a.levels).toHaveLength(1);expect(a.result.evidence.some(x=>x.metric==='TEC.rule.CSP_STRICT_SUPPORT')).toBe(true);
  });
  it('TEC-13-A stale and unfavorable retains rule without approving subset',()=>{
    const f=fixture();f.technicalInput.strike=101;f.technicalInput.quote.value.observedAt='2026-10-26T20:29:59Z';
    const a=analyze(f);expect(a.rule?.passed).toBe(false);expect(a.result.status).toBe('UNAVAILABLE');
  });
  it.each(['history','quote'])('TEC-13 explicit UNAVAILABLE reason preserved for %s',name=>{
    const f:any=fixture();f.technicalInput[name]={availability:'UNAVAILABLE',value:null,reason:{code:'DEPENDENCY_UNAVAILABLE',message:'Synthetic outage'}};
    const r=analyze(f);expect(r.result.status).toBe('UNAVAILABLE');expect(r.issues).toContainEqual({path:name,code:'DEPENDENCY_UNAVAILABLE',message:'Synthetic outage'});
  });
  it.each(['history','quote'])('TEC-02-B malformed availability %s is rejected',name=>{
    const f:any=fixture();f.technicalInput[name].reason={code:'STALE_DATA'};expect(evaluateTechnical(f).status).toBe('UNAVAILABLE');
    f.technicalInput[name]={availability:'UNAVAILABLE',reason:{code:'MADE_UP'},value:null};expect(evaluateTechnical(f).status).toBe('UNAVAILABLE');
  });
  it('TEC-02 missing technicalInput returns unavailable not invented values',()=>{
    const f:any=fixture();delete f.technicalInput;const r=evaluateTechnical(f);expect(r.status).toBe('UNAVAILABLE');
    expect(r.evidence.find(x=>x.metric==='TEC.currency')?.observedValue).toBe('NOT_PROVIDED');
  });
});

describe('TEC-14 evidence and independent end-to-end oracle',()=>{
  it('TEC-14-A TEC-18-A hand computed support100 with origins1/4, confirmations2/5 and strike99',()=>{
    const a=analyze(fixture());const s=a.selection.support!;
    expect([s.price,s.lower,s.upper,s.touches.length]).toEqual([100,99,101,2]);
    expect(s.touches.map(x=>[x.originIndex,x.confirmedIndex])).toEqual([[1,2],[4,5]]);
    expect(s.validFrom).toBe('2026-10-26T19:30:00.000Z');expect(a.rule).toEqual({passed:true,code:'CSP_STRICT_SUPPORT',observed:99,threshold:100});
    expect(a.result.evidence.find(x=>x.metric==='TEC.level.0')?.observedValue).toContain('confirmedAt');
    expect(a.result.evidence.find(x=>x.metric==='TEC.policy')?.observedValue).toContain('SYNTHETIC-NOT-PRODUCTIVE');
  });
  it('TEC-14-B confidence and freshness semantics explicit',()=>{
    const r=evaluateTechnical(fixture());expect(r.limitations.join(' ')).toContain('not source authenticity');
    expect(r.evidence.find(x=>x.metric==='TEC.historyAgeSeconds')?.observedValue).toBe(0);
    expect(r.evidence.find(x=>x.metric==='TEC.quoteAgeSeconds')?.observedValue).toBe(0);expect(r.freshnessSeconds).toBe(60);
  });
  it('TEC-12-A integrated channel with distinct levels does not add vote',()=>{
    const f=fixture();f.technicalInput.history.value.bars=bars(undefined,[108,110,108,108,110,108,108]);
    const a=analyze(f);expect(a.channel).toEqual({availability:'AVAILABLE',value:{width:10,position:.5},reason:null});expect(a.result.score).toBe(1);
  });
  it('TEC-12-B missing channel keeps favorable CSP valid',()=>{
    const a=analyze(fixture());expect(a.channel.reason?.code).toBe('NOT_APPLICABLE');expect(a.result.status).toBe('PASS');
  });
  it('TEC-03-A/05-A prefix cuts must wait for second pivot confirmation',()=>{
    const f=fixture();f.technicalInput.history.value.historicalRange.to='2026-10-26T18:30:00Z';
    f.asOf='2026-10-26T18:30:00Z';f.technicalInput.quote.value.observedAt=f.asOf;
    expect(analyze(f).selection.support).toBeNull();expect(evaluateTechnical(f).status).toBe('FAIL');
    f.technicalInput.history.value.historicalRange.to='2026-10-26T19:30:00Z';f.asOf='2026-10-26T19:30:00Z';f.technicalInput.quote.value.observedAt=f.asOf;
    expect(evaluateTechnical(f).status).toBe('PASS');
  });
  it('TEC-08 integrated break and two new confirmed touches revalidate',()=>{
    const f=fixture();const bs=bars([103,100,103,104,100,104,97,103,100,103,104,100,104]);
    bs[6]!.candle.close=98; // low97 <= close98; all other closes105. Strict support break.
    f.technicalInput.history.value.bars=bs;const end=bs.at(-1)!.closedAt;
    f.asOf=end;f.evaluatedAt=end;f.technicalInput.history.value.historicalRange.to=end;f.technicalInput.quote.value.observedAt=end;
    const a=analyze(f);expect(a.selection.support?.touches.map(x=>x.originIndex)).toEqual([8,11]);expect(a.result.status).toBe('PASS');
  });
  it('TEC-16-A overflow from finite high causes explicit unavailable, no nonfinite output',()=>{
    const f=fixture();f.technicalInput.history.value.bars=bars(undefined,[110,Number.MAX_VALUE,110,110,Number.MAX_VALUE,110,110]);
    const a=analyze(f);expect(a.result.status).toBe('UNAVAILABLE');expect(a.issues.some(x=>x.code==='INVALID_DATA')).toBe(true);
    expect(JSON.stringify(a)).not.toMatch(/Infinity|NaN/);
  });
});

describe('TEC-15/17/18 isolation and actual local integration',()=>{
  it('TEC-15-A registration in new registry; singleton unchanged',async()=>{
    const before=coreRegistry.getAll();const registry=new CoreRegistry();registry.register(technicalCore);
    expect(registry.get('TECNICO')).toBe(technicalCore);expect(CoreResultDTOSchema.safeParse(await registry.get('TECNICO')!.evaluate(fixture())).success).toBe(true);
    expect(coreRegistry.getAll()).toEqual(before);expect(coreRegistry.has('TECNICO')).toBe(false);expect(Object.isFrozen(technicalCore)).toBe(true);
  });
  it('TEC-17-A deterministic frozen input without clock, fetch, random',()=>{
    const f=deepFreeze(fixture());const before=structuredClone(f);
    const clock=vi.spyOn(Date,'now').mockImplementation(()=>{throw Error('clock');});
    const random=vi.spyOn(Math,'random').mockImplementation(()=>{throw Error('random');});
    const network=vi.spyOn(globalThis,'fetch').mockImplementation(()=>{throw Error('network');});
    try {expect(analyze(f)).toEqual(analyze(f));expect(f).toEqual(before);expect(clock).not.toHaveBeenCalled();expect(random).not.toHaveBeenCalled();expect(network).not.toHaveBeenCalled();}
    finally {vi.restoreAllMocks();}
  });
  it('TEC-03-B full analysis and DTO invariant to valid future suffix',()=>{
    const f=fixture();const a=analyze(f);f.technicalInput.history.value.bars.push(bars(Array(9).fill(103))[7]!,bars(Array(9).fill(103))[8]!);
    expect(analyze(f)).toEqual(a);
  });
  it('TEC-17-B equivalent offsets normalize entire result',()=>{
    const f=fixture();const a=analyze(f);const offset=(s:string)=>new Date(Date.parse(s)-6*3600000).toISOString().replace('Z','-06:00');
    f.asOf=offset(f.asOf);f.evaluatedAt=offset(f.evaluatedAt);
    const h=f.technicalInput.history.value;h.historicalRange.from=offset(h.historicalRange.from);h.historicalRange.to=offset(h.historicalRange.to);
    for (const b of h.bars) {b.candle.timestamp=offset(b.candle.timestamp);b.closedAt=offset(b.closedAt);}
    f.technicalInput.quote.value.observedAt=offset(f.technicalInput.quote.value.observedAt);
    expect(analyze(f)).toEqual(a);
  });
  it('TEC-18-B SELL is analytical; no account inputs or PWA assumed',()=>{
    const r=evaluateTechnical(fixture());expect(r.signal).toBe('SELL');expect(r.limitations.join(' ')).toContain('No capital, collateral');
  });

  it('[COR-05]-E/H/I publica outcome en rule.* y antigüedades, y lo omite en informativas',()=>{
    const passDto=evaluateTechnical(fixture());
    expect(passDto.evidence.find(x=>x.metric==='TEC.rule.CSP_STRICT_SUPPORT')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(x=>x.metric==='TEC.historyAgeSeconds')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(x=>x.metric==='TEC.quoteAgeSeconds')?.outcome).toBe('PASS');
    for (const metric of ['TEC.inputId','TEC.currency','TEC.history','TEC.quote','TEC.selection','TEC.channel']) {
      const entry=passDto.evidence.find(x=>x.metric===metric);
      expect(entry,metric).toBeDefined();
      expect('outcome' in entry!,metric).toBe(false);
    }

    const failRule=fixture();failRule.technicalInput.strike=100;
    const failDto=evaluateTechnical(failRule);
    expect(failDto.evidence.find(x=>x.metric==='TEC.rule.CSP_STRICT_SUPPORT')?.outcome).toBe('FAIL');

    const stale=fixture();stale.technicalInput.quote.value.observedAt='2026-10-26T20:29:59Z';
    const staleDto=evaluateTechnical(stale);
    expect(staleDto.evidence.find(x=>x.metric==='TEC.quoteAgeSeconds')?.outcome).toBe('FAIL');

    const missing:any=fixture();delete missing.technicalInput.policy;
    const missingDto=evaluateTechnical(missing);
    expect(missingDto.evidence.find(x=>x.metric==='TEC.historyAgeSeconds')?.outcome).toBe('UNAVAILABLE');
    expect(missingDto.evidence.find(x=>x.metric==='TEC.quoteAgeSeconds')?.outcome).toBe('UNAVAILABLE');
  });
});
