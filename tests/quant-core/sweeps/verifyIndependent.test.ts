import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { available, unavailable, UuidSchema } from '@sixseven/contracts/common';
import { ExpiryPayoffRequestSchema, EuropeanMarkToMarketRequestSchema } from '@sixseven/contracts/strategies';
import * as expiryF0 from '../../../projects/packages/quant-core/src/expiry/evaluateExpiryPayoffScenarios.js';
import * as mtmF0 from '../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
import * as generation from '../../../projects/packages/quant-core/src/scenarios/sweeps/generation.js';
import { evaluateExpiryScenarioSweep as expiry } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateExpiryScenarioSweep.js';
import { evaluateEuropeanMarkToMarketScenarioSweep as mtm } from '../../../projects/packages/quant-core/src/scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';
import { sweepCardinality } from '../../../projects/packages/contracts/src/quant/scenarioSweepAxes.js';

// Final verify oracle: neither fixtures nor expected scenarios import apply helpers.
// Deliberately separate dates, quantities, premiums and symbols from apply fixtures.
type Kind = 'LONG_CALL'|'LONG_PUT'|'SHORT_CALL'|'SHORT_PUT'|'COVERED_CALL'|'CASH_SECURED_PUT'|'PROTECTIVE_PUT'|'COLLAR';
type Axis = { dimension:string; values:(number|string)[] };
const kinds:Kind[]=['LONG_CALL','LONG_PUT','SHORT_CALL','SHORT_PUT','COVERED_CALL','CASH_SECURED_PUT','PROTECTIVE_PUT','COLLAR'];
const anchor='2030-01-01T00:00:00.000Z', end='2031-01-01T00:00:00.000Z';
const id=(n:number)=>`ca000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(mode:'EXPIRY'|'EUROPEAN_MTM', axes:Axis[], kind:Kind='LONG_CALL') {
  const both=kind==='COLLAR';
  const leg=(put:boolean,short:boolean,n:number)=>({legId:id(n),side:short?'SHORT':'LONG',contractQuantity:n===11?2:1,
    entryPremiumPerUnit:available(n===11?7:3),openedAt:unavailable('NOT_PROVIDED'),
    contract:{contractId:id(n+20),underlyingSymbol:'QQQ',optionType:put?'PUT':'CALL',exerciseStyle:'EUROPEAN',
      strike:both?(put?95:115):105,expirationAt:end,multiplier:100,currency:'USD'}});
  return {inputId:id(1),mode,valuationAt:anchor,contractVersion:'1.0.0',fees:{amount:7.25,currency:'USD'},
    composition:{compositionId:id(2),kind,definitionVersion:'1.0.0',underlyingSymbol:'QQQ',currency:'USD',
      legs:both?[leg(true,false,11),leg(false,true,12)]:[leg(kind.includes('PUT'),['SHORT_CALL','SHORT_PUT','COVERED_CALL','CASH_SECURED_PUT'].includes(kind),11)],
      underlyingPosition:['COLLAR','PROTECTIVE_PUT','COVERED_CALL'].includes(kind)?available({underlyingSymbol:'QQQ',side:'LONG',
        quantity:200,currency:'USD',costBasisPerUnit:available(99),openedAt:unavailable('NOT_PROVIDED')}):unavailable('NOT_APPLICABLE')},
    baseScenario:{scenarioAt:mode==='EXPIRY'?end:anchor,expirationAt:end,underlyingPrice:107,
      valuationMode:mode==='EXPIRY'?'EXPIRY_PAYOFF':'MARK_TO_MARKET',
      assumptions:mode==='EXPIRY'?unavailable('NOT_APPLICABLE'):available({volatilityAnnual:.27,riskFreeRateAnnual:.03,dividendYieldAnnual:.015,timeToExpiryYears:1})},axes};
}
function checked<T>(value:T):Exclude<T,{category:unknown}> {
  expect(value).not.toHaveProperty('category');return value as Exclude<T,{category:unknown}>;
}
const call=(request:ReturnType<typeof fixture>)=>request.mode==='EXPIRY'?expiry(request as never):mtm(request as never);
function expected(request:ReturnType<typeof fixture>) {
  const points:{scenario:Record<string,any>;coordinates:number[];axisValues:(number|string)[]}[]=[];
  const visit=(indices:number[])=>{
    const scenario=structuredClone(request.baseScenario) as Record<string,any>;
    // UUID independently encoded as a 128-bit integer with fixed version/variant bits.
    const hex=(0x80008000000000000000n+BigInt(points.length)).toString(16).padStart(32,'0');
    scenario.scenarioId=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    const scalars=request.axes.map((axis,a)=>axis.values[indices[a]]);
    for(let a=0;a<request.axes.length;a++){
      const axis=request.axes[a],v=scalars[a];
      if(axis.dimension==='SPOT'||axis.dimension==='TERMINAL_SPOT')scenario.underlyingPrice=v;
      if(axis.dimension==='VOLATILITY')scenario.assumptions.value.volatilityAnnual=v;
      if(axis.dimension==='RATE')scenario.assumptions.value.riskFreeRateAnnual=v;
      if(axis.dimension==='DIVIDEND_YIELD')scenario.assumptions.value.dividendYieldAnnual=v;
      if(axis.dimension==='VALUATION_TIME'){
        scenario.scenarioAt=new Date(v as string).toISOString();
        scenario.assumptions.value.timeToExpiryYears=(Date.parse(end)-Date.parse(v as string))/31536000000;
        scalars[a]=scenario.scenarioAt;
      }
    }
    points.push({scenario,coordinates:indices,axisValues:scalars});
  };
  if(request.axes.length===1)request.axes[0].values.forEach((_,i)=>visit([i]));
  else for(let i=0;i<request.axes[0].values.length;i++)for(let j=0;j<request.axes[1].values.length;j++)visit([i,j]);
  return points;
}
function compare(request:ReturnType<typeof fixture>) {
  const plan=expected(request),{mode,axes,baseScenario,...fields}=request;
  const manual={...fields,scenarios:plan.map(p=>p.scenario)};
  const delegated=mode==='EXPIRY'?ExpiryPayoffRequestSchema.parse(manual):EuropeanMarkToMarketRequestSchema.parse(manual);
  const financial=checked(mode==='EXPIRY'?expiryF0.evaluateExpiryPayoffScenarios(delegated):mtmF0.evaluateEuropeanMarkToMarketScenarios(delegated));
  const spy=mode==='EXPIRY'?vi.spyOn(expiryF0,'evaluateExpiryPayoffScenarios'):vi.spyOn(mtmF0,'evaluateEuropeanMarkToMarketScenarios');
  const out=checked(call(request));
  expect(spy).toHaveBeenCalledExactlyOnceWith(delegated);
  expect(out.inputId).toBe(request.inputId);expect(out.mode).toBe(mode);expect(out.order).toBe('AXIS_0_OUTER_AXIS_1_INNER');
  expect(out.shape).toEqual(axes.map(a=>a.values.length));expect(out.totalGenerated).toBe(plan.length);
  expect(out.axes).toEqual(axes.map(a=>({...a,values:a.values.map(v=>typeof v==='string'?new Date(v).toISOString():v===0?0:v)})));
  expect(out.points.map(p=>p.financialResult)).toEqual(financial);
  const returned=spy.mock.results[0].value;
  out.points.forEach((point,k)=>{
    expect(point.financialResult).toBe(returned[k]);
    expect(point.scenario).toEqual(delegated.scenarios[k]);expect(point.flatIndex).toBe(k);
    expect(point.coordinates).toEqual(plan[k].coordinates);expect(point.axisValues).toEqual(plan[k].axisValues);
    const m=axes[1]?.values.length??1;
    expect(axes.length===1?point.coordinates[0]:point.coordinates[0]*m+point.coordinates[1]).toBe(k);
    expect(point.coordinates).toEqual(axes.length===1?[k]:[Math.floor(k/m),k%m]);
  });
  spy.mockRestore();return out;
}
afterEach(()=>vi.restoreAllMocks());

it.each(kinds)('VERIFY independent eight-pattern F0 equivalence %s in both modes',kind=>{
  compare(fixture('EXPIRY',[{dimension:'TERMINAL_SPOT',values:[130,0,85,105]}],kind));
  compare(fixture('EUROPEAN_MTM',[{dimension:'SPOT',values:[125,85,107]}],kind));
});
it.each([
  {dimension:'SPOT',values:[125,85,107]}, {dimension:'VOLATILITY',values:[.41,0,.19]},
  {dimension:'VALUATION_TIME',values:[end,'2030-06-01T03:00:00+03:00',anchor]},
  {dimension:'RATE',values:[.07,-.025,0]}, {dimension:'DIVIDEND_YIELD',values:[.02,0,.01]},
] as Axis[])('VERIFY manual full result 1D $dimension',axis=>{compare(fixture('EUROPEAN_MTM',[axis],'COLLAR'));});
it.each([
  [{dimension:'SPOT',values:[123,87]},{dimension:'VOLATILITY',values:[.4,0,.2]}],
  [{dimension:'SPOT',values:[123,87]},{dimension:'VALUATION_TIME',values:[end,anchor]}],
  [{dimension:'RATE',values:[-.03,.07]},{dimension:'DIVIDEND_YIELD',values:[.02,0,.01]}],
] as Axis[][])('VERIFY independent Collar cartesian financial equivalence %j',(...axes)=>{compare(fixture('EUROPEAN_MTM',axes,'COLLAR'));});
it.each([[1,1],[1,3],[3,1],[2,3],[3,2]])('VERIFY round trip grid %ix%i', (n,m)=>{
  compare(fixture('EUROPEAN_MTM',[{dimension:'SPOT',values:[125,85,107].slice(0,n)},{dimension:'VOLATILITY',values:[.4,0,.2].slice(0,m)}]));
});
it('VERIFY finite exact duplicate rules and UTC with both offset signs',()=>{
  for(const values of [[0,-0],[.2,.2],[NaN],[Infinity],[-Infinity]])expect(call(fixture('EUROPEAN_MTM',[{dimension:'VOLATILITY',values}]))).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  compare(fixture('EUROPEAN_MTM',[{dimension:'VOLATILITY',values:[.2,.20000000000000004]}]));
  for(const other of ['2030-01-01T03:00:00+03:00','2029-12-31T18:00:00-06:00','invalid'])
    expect(call(fixture('EUROPEAN_MTM',[{dimension:'VALUATION_TIME',values:[anchor,other]}]))).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  const out=compare(fixture('EUROPEAN_MTM',[{dimension:'VALUATION_TIME',values:[anchor,'2030-01-01T00:00:00.001Z','2030-01-01T00:00:01Z']} ]));
  expect(new Set(out.points.map(p=>p.scenario.scenarioAt)).size).toBe(3);
});
it('VERIFY time anchor/end frontiers and fixed valuationAt at every nested context',()=>{
  for(const at of ['2029-12-31T23:59:59.999Z','2031-01-01T00:00:00.001Z'])
    expect(call(fixture('EUROPEAN_MTM',[{dimension:'VALUATION_TIME',values:[anchor,at]}]))).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  const out=compare(fixture('EUROPEAN_MTM',[{dimension:'VALUATION_TIME',values:[anchor,'2030-06-01T00:00:00Z','2030-12-31T23:59:59Z',end]}]));
  out.points.forEach(p=>{
    const result=p.financialResult.result;expect(p.financialResult.context.valuationAt).toBe(p.scenario.scenarioAt);
    if(result.availability==='AVAILABLE'&&'optionComponents' in result.value){
      expect(result.value.baseValuationAt).toBe(anchor);
      for(const component of result.value.optionComponents)expect(component.pricing.context.valuationAt).toBe(p.scenario.scenarioAt);
    }
  });
  const last=out.points.at(-1)!;expect(last.scenario.assumptions.value?.timeToExpiryYears).toBe(0);
  expect(out.points[2].scenario.assumptions.value?.timeToExpiryYears).toBe(1/31536000);
});
it('VERIFY BigInt cardinal oracle, max-safe manipulated lengths, no expansion on excess',()=>{
  const lengths=[0,1,2,49,50,51,2499,2500,2501,2**32-1,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER+1,Infinity,NaN,-1,.5];
  for(const n of lengths)for(const m of lengths){
    const valid=Number.isSafeInteger(n)&&n>0&&Number.isSafeInteger(m)&&m>0;
    const count=valid?BigInt(n)*BigInt(m):0n;
    expect(sweepCardinality([n,m])).toBe(valid&&count<=2500n?Number(count):undefined);
  }
  for(const [n,m] of [[1,2500],[2500,1],[50,50],[49,51]])expect(sweepCardinality([n,m])).toBe(n*m);
  const gen=vi.spyOn(generation,'generateScenarios'),engine=vi.spyOn(mtmF0,'evaluateEuropeanMarkToMarketScenarios');
  for(const [n,m] of [[1,2501],[2501,1],[50,51]]){
    const request=fixture('EUROPEAN_MTM',[{dimension:'SPOT',values:Array.from({length:n},(_,i)=>i+1)},{dimension:'VOLATILITY',values:Array.from({length:m},(_,i)=>i/100)}]);
    expect(call(request)).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  }
  for(const length of [2**32-1,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER+1]){
    const values=new Proxy([],{get(target,key,receiver){if(key==='length')return length;return Reflect.get(target,key,receiver);}});
    expect(call(fixture('EUROPEAN_MTM',[{dimension:'SPOT',values}]))).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  }
  expect(gen).not.toHaveBeenCalled();expect(engine).not.toHaveBeenCalled();
});
it('VERIFY real 2500-point Expiry and MTM pricing smoke, full result equivalence and UUIDv8',()=>{
  const observations=[];
  for(const mode of ['EXPIRY','EUROPEAN_MTM'] as const){
    const start=performance.now(),heap=process.memoryUsage().heapUsed;
    const request=fixture(mode,[{dimension:mode==='EXPIRY'?'TERMINAL_SPOT':'SPOT',values:Array.from({length:2500},(_,i)=>2500-i)}]);
    const out=compare(request);expect(out.points).toHaveLength(2500);
    expect(new Set(out.points.map(p=>p.scenario.scenarioId)).size).toBe(2500);
    expect(out.points[0].scenario.scenarioId).toBe('00000000-0000-8000-8000-000000000000');
    expect(out.points[2499].scenario.scenarioId).toBe('00000000-0000-8000-8000-0000000009c3');
    for(const p of out.points){
      expect(UuidSchema.safeParse(p.scenario.scenarioId).success).toBe(true);
      expect(p.scenario.scenarioId[14]).toBe('8');expect(['8','9','a','b']).toContain(p.scenario.scenarioId[19]);
      expect(Number(BigInt('0x'+p.scenario.scenarioId.replaceAll('-',''))&0xffffffffffffn)).toBe(p.flatIndex);
      expect(p.financialResult.result.availability).toBe('AVAILABLE');
    }
    observations.push({mode,points:out.points.length,firstIndex:out.points[0].flatIndex,lastIndex:out.points.at(-1)!.flatIndex,
      durationMs:performance.now()-start,serializedBytes:Buffer.byteLength(JSON.stringify(out)),heapDeltaBytes:process.memoryUsage().heapUsed-heap});
  }
  // Diagnostic observations for this verify, not a latency/memory acceptance threshold.
  fs.mkdirSync('.cache',{recursive:true});fs.writeFileSync('.cache/sweeps-verify-smoke.json',JSON.stringify(observations,null,2)+'\n');
},30000);
it('VERIFY numeric range and American retain F0 Availability without skip or retries',()=>{
  const range=compare(fixture('EUROPEAN_MTM',[{dimension:'RATE',values:[-1000,.03]}],'COLLAR'));
  const payload=range.points[0].financialResult.result.value;
  expect(payload).toBeDefined();expect(payload?.netPnl.availability).toBe('UNAVAILABLE');
  expect(range.points[1].financialResult.result.value?.netPnl.availability).toBe('AVAILABLE');
  for(const mode of ['EXPIRY','EUROPEAN_MTM'] as const){
    const request=fixture(mode,[{dimension:mode==='EXPIRY'?'TERMINAL_SPOT':'SPOT',values:[130,87]}],'COLLAR');
    request.composition.legs[0].contract.exerciseStyle='AMERICAN';compare(request);
  }
});
it.each(['EXPIRY','EUROPEAN_MTM'] as const)('VERIFY %s exception boundary, returned failure identity, unavailable envelope',mode=>{
  const request=fixture(mode,[{dimension:mode==='EXPIRY'?'TERMINAL_SPOT':'SPOT',values:[123,87]}]);
  const spy=mode==='EXPIRY'?vi.spyOn(expiryF0,'evaluateExpiryPayoffScenarios'):vi.spyOn(mtmF0,'evaluateEuropeanMarkToMarketScenarios');
  const failure={category:'VALIDATION' as const,reasonCode:'FROM_F0'};
  spy.mockReturnValue(failure);expect(call(request)).toBe(failure);expect(spy).toHaveBeenCalledTimes(1);
  spy.mockClear().mockImplementation(()=>{throw Error('private C:/secret stack');});
  expect(call(request)).toEqual({category:'INTERNAL',reasonCode:'UNEXPECTED'});expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRestore();
  const out=checked(call(request)), unavailableResults=out.points.map(p=>({...p.financialResult,result:unavailable('INVALID_DATA')}));
  const mock=mode==='EXPIRY'?vi.spyOn(expiryF0,'evaluateExpiryPayoffScenarios'):vi.spyOn(mtmF0,'evaluateEuropeanMarkToMarketScenarios');
  mock.mockReturnValue(unavailableResults as never);const preserved=checked(call(request));
  preserved.points.forEach((p,k)=>{expect(p.financialResult).toBe(unavailableResults[k]);expect(p.coordinates).toEqual([k]);});
  expect(mock).toHaveBeenCalledTimes(1);
});
function freeze<T>(x:T):T{if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
it('VERIFY deep-frozen requests and repeat identity across two inputIds, no hidden public ids',()=>{
  for(const mode of ['EXPIRY','EUROPEAN_MTM'] as const){
    const raw=fixture(mode,[{dimension:mode==='EXPIRY'?'TERMINAL_SPOT':'SPOT',values:[123,87]}],'COLLAR'),before=structuredClone(raw),request=freeze(raw);
    const first=checked(call(request));expect(call(request)).toEqual(first);expect(call(request)).toEqual(first);expect(request).toEqual(before);
    const other=structuredClone(before);other.inputId=id(99);const second=checked(call(freeze(other)));
    expect(second.inputId).not.toBe(first.inputId);expect(second.points.map(p=>p.scenario.scenarioId)).toEqual(first.points.map(p=>p.scenario.scenarioId));
    expect(Object.keys(first).sort()).toEqual(['axes','inputId','mode','order','points','shape','totalGenerated'].sort());
    expect(Object.keys(first.points[0]).sort()).toEqual(['flatIndex','coordinates','axisValues','scenario','financialResult'].sort());
    const invalid=structuredClone(before);invalid.axes[0].values=[87,87];freeze(invalid);expect(call(invalid)).toEqual(call(invalid));
  }
  const range=fixture('EUROPEAN_MTM',[{dimension:'RATE',values:[-1000,.03]}],'COLLAR'),copy=structuredClone(range);
  freeze(range);expect(call(range)).toEqual(call(range));expect(range).toEqual(copy);
});
it('VERIFY conceptual mutation oracle rejects ten artificial behavior mutations',()=>{
  const request=fixture('EUROPEAN_MTM',[{dimension:'SPOT',values:[123,87]},{dimension:'VOLATILITY',values:[.4,0,.2]}]);
  const correct=compare(request),explicit=expected(request);
  const validate=(out:typeof correct,calls=1)=>{
    expect(calls).toBe(1);expect(out.shape).toEqual([2,3]);
    expect(out.points.map(p=>p.coordinates)).toEqual(explicit.map(p=>p.coordinates));
    expect(out.points.map(p=>p.scenario)).toEqual(explicit.map(p=>p.scenario));
    expect(out.points.map(p=>p.flatIndex)).toEqual([0,1,2,3,4,5]);
  };
  validate(correct);
  const mutated=(edit:(out:typeof correct)=>void)=>{const out=structuredClone(correct);edit(out);expect(()=>validate(out)).toThrow();};
  mutated(out=>{out.points=[out.points[0],out.points[3],out.points[1],out.points[4],out.points[2],out.points[5]];}); // loops reversed
  mutated(out=>{out.points.sort((a,b)=>a.scenario.underlyingPrice-b.scenario.underlyingPrice);}); // sort values
  const rejectDuplicate=(out:unknown)=>expect(out).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  rejectDuplicate(call(fixture('EUROPEAN_MTM',[{dimension:'RATE',values:[0,-0]}])));
  expect(()=>rejectDuplicate({...correct,totalGenerated:2})).toThrow(); // -0/+0 accepted mutant
  const cardinalOracle=(count:unknown,n:number)=>expect(count).toBe(BigInt(n)<=2500n?n:undefined);
  cardinalOracle(sweepCardinality([2501]),2501);
  expect(()=>cardinalOracle(2501,2501)).toThrow(); // max=2501 mutant
  mutated(out=>{out.shape=[3,2];}); // transpose
  mutated(out=>{out.points[0].scenario.scenarioAt=end;}); // wrong valuation time
  mutated(out=>{out.points[1].flatIndex=3;}); // wrong index formula
  mutated(out=>{out.points[0].scenario.scenarioId='ca000000-0000-4000-8000-000000000888';}); // non-deterministic id
  expect(()=>validate(correct,6)).toThrow(); // per-point F0 calls
  const range=compare(fixture('EUROPEAN_MTM',[{dimension:'RATE',values:[-1000,.03]}]));
  const retainAvailability=(out:unknown)=>{
    expect(out).toHaveProperty('points');
    expect((out as typeof range).points.map(p=>p.financialResult)).toEqual(range.points.map(p=>p.financialResult));
  };
  retainAvailability(range);expect(()=>retainAvailability({category:'INTERNAL',reasonCode:'UNEXPECTED'})).toThrow(); // Availability becomes global failure
});
