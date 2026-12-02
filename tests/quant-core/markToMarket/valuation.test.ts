import { it, expect, vi, afterEach } from 'vitest';
import { available } from '@sixseven/contracts/common';
import * as pricing from '../../../projects/packages/quant-core/dist/pricing/priceEuropeanOption.js';
import { makeRequest, expiry, references, payloadFor, resultsFor, unitBand, positionBand, id } from './fixtures.js';
afterEach(() => vi.restoreAllMocks());
it('EMT-05-A quantity/side/multiplier never change the real unit price', () => {
  for(const side of ['LONG','SHORT'] as const) for(const multiplier of [1,10,100]) for(const quantity of [1,3]) {
    const request=makeRequest(`${side}_CALL`);request.composition.legs[0].contract.multiplier=multiplier;request.composition.legs[0].contractQuantity=quantity;
    const result=payloadFor(request).optionComponents[0].pricing.result;
    expect(result.availability).toBe('AVAILABLE');if(result.availability==='AVAILABLE')expect(Math.abs(result.value.pricePerUnit-10.450583572185566782)).toBeLessThanOrEqual(unitBand(10.450583572185566782));
  }
});

it.each(references)('EMT-04-A EMT-05-A EMT-14-B independent CALL/PUT reference $id', fixture => {
  for (const type of ['CALL','PUT'] as const) for (const side of ['LONG','SHORT'] as const) {
    const request = makeRequest(`${side}_${type}`); const scenario = request.scenarios[0];
    scenario.underlyingPrice = fixture.S;
    scenario.expirationAt = fixture.T === 1 ? '2027-01-01T00:00:00Z' : '2026-01-01T00:00:01Z';
    request.composition.legs[0].contract.expirationAt = scenario.expirationAt;
    scenario.assumptions = available({ volatilityAnnual:fixture.sigma,riskFreeRateAnnual:fixture.r,dividendYieldAnnual:fixture.q,timeToExpiryYears:fixture.T });
    const expected = type === 'CALL' ? fixture.call : fixture.put, d = side === 'LONG' ? 1 : -1;
    const payload = payloadFor(request), component = payload.optionComponents[0];
    if (component.pricing.result.availability !== 'AVAILABLE') throw Error('pricing fixture');
    expect(Math.abs(component.pricing.result.value.pricePerUnit - expected)).toBeLessThanOrEqual(unitBand(expected));
    const gross = d * (expected - 2) * 30;
    for (const [metric, value] of [[component.scenarioValue,d*expected*30],[component.grossPnl,gross],[payload.netPnl,gross-5]] as const) {
      expect(metric.availability).toBe('AVAILABLE');
      if (metric.availability === 'AVAILABLE') expect(Math.abs(metric.value-value)).toBeLessThanOrEqual(positionBand(expected,2,3,10,value)+32*Number.EPSILON*Math.max(1,Math.abs(gross),5));
    }
  }
});
it('EMT-03-A EMT-14-A expiry CALL/PUT both sides and spots preserve exact pricing branch', () => {
  for (const type of ['CALL','PUT'] as const) for (const side of ['LONG','SHORT'] as const) for (const spot of [80,100,120]) {
    const request = expiry(makeRequest(`${side}_${type}`),spot);
    const value = type === 'CALL' ? Math.max(spot-100,0) : Math.max(100-spot,0), d = side==='LONG'?1:-1;
    const p = payloadFor(request);
    expect(p.optionComponents[0].pricing.result).toMatchObject({availability:'AVAILABLE',value:{pricePerUnit:value,assumptions:{timeToExpiryYears:0}}});
    expect(p.optionComponents[0].grossPnl).toEqual(available(d*(value-2)*30));
    expect(p.netPnl).toEqual(available(d*(value-2)*30-5));
    expect(p.scenario.valuationMode).toBe('MARK_TO_MARKET');
  }
});
it('EMT-05-A/B EMT-10-C explicit combined scenarios delegate original contracts and preserve full pricing result', () => {
  const request = makeRequest('COLLAR'); request.scenarios = Array.from({length:6},(_,i) => ({...structuredClone(request.scenarios[0]),scenarioId:id(40+i)}));
  request.scenarios.forEach((s,i) => {
    s.underlyingPrice = i<4 ? 120 : 100;
    s.scenarioAt = [2,3].includes(i) ? '2026-07-02T00:00:00Z' : '2026-01-01T00:00:00Z';
    s.assumptions = available({volatilityAnnual:[1,3].includes(i)?.6:.2,riskFreeRateAnnual:i===4?-.01:.05,dividendYieldAnnual:i===5?0:.02,timeToExpiryYears:(Date.parse(s.expirationAt)-Date.parse(s.scenarioAt))/1000/31_536_000});
  });
  request.composition.legs[0].contract.multiplier=10; request.composition.legs[1].contract.multiplier=100;
  const spy = vi.spyOn(pricing,'priceEuropeanOption'); const results = resultsFor(request);
  expect(spy).toHaveBeenCalledTimes(12);
  for (let i=0;i<6;i++) for(let j=0;j<2;j++) {
    const call = spy.mock.calls[i*2+j][0], scenario = request.scenarios[i];
    expect(call).toMatchObject({modelId:'BLACK_SCHOLES',contractVersion:'1.0.0',valuation:{inputId:scenario.scenarioId,contract:{...request.composition.legs[j].contract,expirationAt:'2027-01-01T00:00:00.000Z'},spot:scenario.underlyingPrice,valuationAt:new Date(scenario.scenarioAt).toISOString()}});
    expect(call.valuation).not.toHaveProperty('side'); expect(call.valuation).not.toHaveProperty('contractQuantity');
    if (scenario.assumptions.availability==='AVAILABLE') expect(call.valuation).toMatchObject(scenario.assumptions.value);
    const result = results[i]; if(result.result.availability!=='AVAILABLE') throw Error('fixture');
    expect(result.result.value.optionComponents[j].pricing).toEqual(spy.mock.results[i*2+j].value);
    expect(result.context).toEqual({inputId:request.inputId,inputRef:{kind:'STRATEGY_COMPOSITION',id:request.composition.compositionId},instrument:{underlyingSymbol:'SPY'},valuationAt:new Date(scenario.scenarioAt).toISOString(),currency:'USD',contractVersion:'1.0.0',calculationProvenance:{kind:'ALGORITHM',algorithmId:'EUROPEAN_MARK_TO_MARKET_SCENARIOS',algorithmVersion:'1.0.0'}});
    expect(result.result.value.optionComponents[j].pricing.context).toMatchObject({inputId:scenario.scenarioId,inputRef:{kind:'OPTION_CONTRACT',id:request.composition.legs[j].contract.contractId}});
  }
});
