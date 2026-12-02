import {describe, it, expect} from 'vitest';
import {validateTechnicalInput as validate, TechnicalInputError} from '../../../../projects/packages/quant-core/src/cores/tecnico/input.js';
import {fixture, bars, deepFreeze} from './fixtures.js';

describe('TEC-01/02 identity and data', () => {
  it.each(['CASH_SECURED_PUT', 'COVERED_CALL'] as const)('TEC-01-A TEC-02-A %s normalized copy', strategy => {
    const f = fixture(strategy); f.symbol = ' aapl '; const before = structuredClone(f);
    const r = validate(deepFreeze(f)); expect(r.issues).toEqual([]); expect(r.identity.symbol).toBe('AAPL');
    expect(f).toEqual(before); expect(r.bars).not.toBe(f.technicalInput.history.value.bars);
  });
  it.each(['symbol','strategy','timeframe','asOf','evaluatedAt'])('TEC-01-B missing %s', key => {
    const f: any = fixture(); delete f[key]; expect(() => validate(f)).toThrow(TechnicalInputError);
  });
  it.each(['2026-02-30T00:00:00Z','not-date','2026-10-26T20:30:00'])('TEC-01-B bad instant %s', asOf => {
    expect(() => validate({...fixture(), asOf})).toThrow(TechnicalInputError);
  });
  it('TEC-01-B time order/strategy/timeframe', () => {
    for (const patch of [{asOf:'2027-01-01T00:00:00Z'}, {strategy:'BUY'}, {timeframe:'1D'}])
      expect(() => validate({...fixture(), ...patch})).toThrow(TechnicalInputError);
  });
  const mutations: [string, (f: any) => void][] = [
    ['currency missing', f => delete f.technicalInput.currency], ['EUR', f => f.technicalInput.currency='EUR'],
    ['closedAt', f => delete f.technicalInput.history.value.bars[0].closedAt],
    ['NaN', f => f.technicalInput.history.value.bars[0].candle.low=NaN],
    ['Infinity', f => f.technicalInput.history.value.bars[0].candle.high=Infinity],
    ['negative', f => f.technicalInput.history.value.bars[0].candle.open=-1],
    ['volume', f => f.technicalInput.history.value.bars[0].candle.volume=-1],
    ['vwap', f => f.technicalInput.history.value.bars[0].candle.vwap=Infinity],
    ['OHLC', f => f.technicalInput.history.value.bars[0].candle.close=200],
    ['time mismatch', f => f.technicalInput.history.value.bars[0].candle.time++],
    ['duplicate', f => f.technicalInput.history.value.bars[1]=f.technicalInput.history.value.bars[0]],
    ['order', f => f.technicalInput.history.value.bars.reverse()],
    ['overlap', f => f.technicalInput.history.value.bars[0].closedAt=f.technicalInput.history.value.bars[2].closedAt],
    ['reverse close', f => f.technicalInput.history.value.bars[0].closedAt='2026-10-26T13:00:00Z'],
    ['symbol mismatch', f => f.technicalInput.history.value.symbol='MSFT'],
    ['quote mismatch', f => f.technicalInput.quote.value.symbol='MSFT'],
    ['timeframe mismatch', f => f.technicalInput.history.value.timeframe='1Day'],
    ['adjustment', f => f.technicalInput.history.value.priceAdjustment='UNKNOWN'],
    ['blank source', f => f.technicalInput.history.value.source=' '],
    ['too many', f => f.technicalInput.history.value.bars=bars(Array(1001).fill(103))],
  ];
  it.each(mutations)('TEC-02-B %s', (name, mutate) => {
    const f=fixture();
    if (name==='too many') {
      // Isolate size: 1000 distinct, ordered, coherent bars are accepted;
      // the 1001st is the only structural violation, even outside the cutoff.
      f.technicalInput.history.value.bars=bars(Array(1000).fill(103));
      expect(validate(f).issues).toEqual([]);
    }
    mutate(f);
    const issues=validate(f).issues;
    expect(issues.length).toBeGreaterThan(0);
    if (name==='too many') expect(issues).toEqual([
      expect.objectContaining({path:'history.value.bars',code:'INVALID_DATA'}),
    ]);
  });
});

describe('TEC-03/09 range and freshness', () => {
  it('TEC-03-A inclusive close and exclude partial/from-overlap without filling', () => {
    const f=fixture();f.technicalInput.history.value.historicalRange.from='2026-10-26T14:10:00Z';
    f.technicalInput.history.value.historicalRange.to='2026-10-26T19:30:00Z';
    f.technicalInput.policy.maxHistoryAgeSeconds=3600;
    const r=validate(f);expect(r.bars).toHaveLength(5);expect(r.bars?.at(-1)?.closedAt).toBe('2026-10-26T19:30:00.000Z');expect(r.issues).toEqual([]);
  });
  it('TEC-03-B valid future excluded; invalid future still rejected', () => {
    const f=fixture();f.technicalInput.history.value.bars.push(bars(Array(8).fill(103))[7]!);
    expect(validate(f).bars).toHaveLength(7);
    f.technicalInput.history.value.bars[7]!.candle.low=0;expect(validate(f).issues.length).toBeGreaterThan(0);
  });
  it('TEC-03 range reversed/after asOf and empty', () => {
    for (const range of [{from:'2027-01-01T00:00:00Z',to:'2026-01-01T00:00:00Z'},
      {from:'2026-01-01T00:00:00Z',to:'2027-01-01T00:00:00Z'},
      {from:'2026-10-26T20:30:00Z',to:'2026-10-26T20:30:00Z'}]) {
      const f=fixture();f.technicalInput.history.value.historicalRange=range;expect(validate(f).issues.length).toBeGreaterThan(0);
    }
  });
  it.each(['history','quote'])('TEC-09-A age equality and excess %s', name => {
    const f=fixture();f.asOf='2026-10-26T20:31:00Z';
    f.technicalInput.policy.maxHistoryAgeSeconds=60;f.technicalInput.policy.maxQuoteAgeSeconds=60;
    expect(validate(f).issues).toEqual([]);
    if(name==='history')f.technicalInput.policy.maxHistoryAgeSeconds=59.999;
    else f.technicalInput.policy.maxQuoteAgeSeconds=59.999;
    expect(validate(f).issues.some(x=>x.path===name && x.code==='STALE_DATA')).toBe(true);
  });
  it('TEC-09-A future quote is invalid', () => {const f=fixture();f.technicalInput.quote.value.observedAt=f.evaluatedAt;expect(validate(f).issues[0]?.code).toBe('INVALID_DATA');});
  it('TEC-17-B equivalent offset including DST crossing', () => {
    const f=fixture();f.asOf='2026-10-26T14:30:00-06:00';expect(validate(f).identity.asOf).toBe(fixture().asOf);
    const d=fixture();d.technicalInput.quote.value.observedAt='2026-11-01T01:30:00-04:00';
    d.asOf='2026-11-01T01:30:00-05:00';d.evaluatedAt='2026-11-01T06:30:00Z';
    d.technicalInput.policy.maxQuoteAgeSeconds=3600;d.technicalInput.policy.maxHistoryAgeSeconds=1e7;
    expect(validate(d).quoteAgeSeconds).toBe(3600);expect(validate(d).issues).toEqual([]);
  });
});

describe('TEC-04 policy', () => {
  it.each(['id','version','pivotLeft','pivotRight','minTouchSeparationBars','levelToleranceFraction','maxHistoryAgeSeconds','maxQuoteAgeSeconds'])('TEC-04-A missing %s', key => {
    const f:any=fixture();delete f.technicalInput.policy[key];expect(validate(f).issues.length).toBeGreaterThan(0);
  });
  it.each([['pivotLeft',1.5],['pivotLeft',0],['pivotRight',Number.MAX_SAFE_INTEGER+1],['pivotRight',999],['minTouchSeparationBars',1001],['minTouchSeparationBars',0],['levelToleranceFraction',-1],['levelToleranceFraction',1],['maxQuoteAgeSeconds',Infinity],['maxHistoryAgeSeconds',NaN],['pivotLeft','1']])('TEC-04-B %s %s', (key, value) => {
    const f:any=fixture();f.technicalInput.policy[key]=value;expect(validate(f).issues.length).toBeGreaterThan(0);
  });
  it('TEC-04-B combined window bound',()=>{const f=fixture();f.technicalInput.policy.pivotLeft=500;f.technicalInput.policy.pivotRight=500;expect(validate(f).issues.length).toBeGreaterThan(0);});
  it('TEC-04-A strategy applicability without defaults',()=>{
    const c:any=fixture('COVERED_CALL');delete c.technicalInput.strike;expect(validate(c).issues).toEqual([]);
    delete c.technicalInput.policy.ccMaxDistanceFraction;expect(validate(c).issues.some(x=>x.path==='policy.ccMaxDistanceFraction')).toBe(true);
    const p:any=fixture();delete p.technicalInput.policy.ccMaxDistanceFraction;expect(validate(p).issues).toEqual([]);
    delete p.technicalInput.strike;expect(validate(p).issues.some(x=>x.path==='strike')).toBe(true);
  });
});
