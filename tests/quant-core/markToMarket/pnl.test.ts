import { it, expect, vi, afterEach } from 'vitest';
import { available, unavailable } from '@sixseven/contracts/common';
import * as pricing from '../../../projects/packages/quant-core/dist/pricing/priceEuropeanOption.js';
import { makeRequest, expiry, collar, payloadFor, id } from './fixtures.js';
afterEach(() => vi.restoreAllMocks());
const pricedAt = (value:number) => vi.spyOn(pricing,'priceEuropeanOption').mockImplementation(request => ({context:{inputId:request.valuation.inputId,inputRef:{kind:'OPTION_CONTRACT',id:request.valuation.contract.contractId},instrument:{underlyingSymbol:'SPY'},valuationAt:request.valuation.valuationAt,currency:'USD',contractVersion:'1.0.0',calculationProvenance:{kind:'ALGORITHM',algorithmId:'BLACK_SCHOLES_MERTON',algorithmVersion:'1.0.0'}},result:available({pricePerUnit:value,assumptions:{volatilityAnnual:request.valuation.volatilityAnnual,riskFreeRateAnnual:request.valuation.riskFreeRateAnnual,dividendYieldAnnual:request.valuation.dividendYieldAnnual,timeToExpiryYears:request.valuation.timeToExpiryYears},warnings:[]})}));
it('EMT-06-A/C EMT-07-A EMT-09-B sign/scale/zero and fees are applied exactly once', () => {
  pricedAt(5);
  for (const type of ['CALL','PUT'] as const) for(const side of ['LONG','SHORT'] as const) for(const [n,m] of [[3,10],[2,1],[2,10],[1,100]]) for (const fee of [0,5]) {
    const r = makeRequest(`${side}_${type}`); r.fees.amount=fee; r.composition.legs[0].contractQuantity=n;r.composition.legs[0].contract.multiplier=m;
    const p = payloadFor(r), d=side==='LONG'?1:-1;
    expect(p.optionComponents[0]).toMatchObject({entryCashFlow:available(-d*2*n*m),scenarioValue:available(d*5*n*m),grossPnl:available(d*3*n*m)});
    expect(p.netPnl).toEqual(available(d*3*n*m-fee));
    expect(p.summary).toMatchObject({availability:'AVAILABLE',value:{total:d*3*n*m-fee,optionPnl:d*3*n*m,underlyingPnl:0,fees:fee,costBasis:available({amount:d*2*n*m,currency:'USD'})}});
    r.composition.legs[0].entryPremiumPerUnit=available(5); expect(payloadFor(r).netPnl).toEqual(available(-fee || 0));
    r.composition.legs[0].entryPremiumPerUnit=available(0); expect(payloadFor(r).optionComponents[0].entryCashFlow).toEqual(available(0));
  }
});
it('EMT-08-A/B/C EMT-09-C all eight patterns retain structural scope and fractional underlying units', () => {
  for(const kind of ['LONG_CALL','LONG_PUT','SHORT_CALL','SHORT_PUT','COVERED_CALL','CASH_SECURED_PUT','PROTECTIVE_PUT','COLLAR'] as const) {
    const r=expiry(makeRequest(kind),120), p=payloadFor(r);
    if(r.composition.underlyingPosition.availability==='AVAILABLE') expect(p.underlyingComponent).toEqual(available({entryCashFlow:available(-50),scenarioValue:available(60),grossPnl:available(10)}));
    else { expect(p.underlyingComponent).toEqual(unavailable('NOT_APPLICABLE'));expect(p.underlyingGrossPnl).toEqual(available(0)); }
  }
});
it('EMT-09-A/C EMT-10-A/B Collar preserves component order, signed totals and summary projection', () => {
  const r=collar(), p=payloadFor(r);
  expect(p.optionComponents.map(x=>x.legId)).toEqual(r.composition.legs.map(x=>x.legId));
  expect(p.optionComponents.map(x=>x.grossPnl)).toEqual([available(-60),available(20)]);
  expect(p).toMatchObject({optionGrossPnl:available(-40),underlyingGrossPnl:available(60),grossPnl:available(20),netPnl:available(15),totalScenarioValue:available(300),totalEntryCashFlow:available(-280),summary:available({total:15,optionPnl:-40,underlyingPnl:60,fees:5,basis:'ENTRY_COST',valuationMode:'MARK_TO_MARKET',costBasis:available({amount:280,currency:'USD'})})});
  r.scenarios.push({...structuredClone(r.scenarios[0]),scenarioId:id(41)});expect(payloadFor(r).netPnl).toEqual(available(15));
  r.composition.legs.reverse();expect(payloadFor(r).optionComponents.map(x=>x.legId)).toEqual(r.composition.legs.map(x=>x.legId));
  const example=expiry(makeRequest('PROTECTIVE_PUT'),100);
  example.composition.legs[0].entryPremiumPerUnit=available(3);example.composition.legs[0].contractQuantity=1;
  if(example.composition.underlyingPosition.availability==='AVAILABLE'){example.composition.underlyingPosition.value.quantity=10;example.composition.underlyingPosition.value.costBasisPerUnit=available(90);}
  expect(payloadFor(example)).toMatchObject({optionGrossPnl:available(-30),underlyingGrossPnl:available(100),grossPnl:available(70),netPnl:available(65)});
  const short=expiry(makeRequest('SHORT_CALL'));short.composition.legs[0].entryPremiumPerUnit=available(3);
  expect(payloadFor(short).netPnl).toEqual(available(85));short.fees.amount=0;expect(payloadFor(short).netPnl).toEqual(available(90));
});
it('EMT-08-C openedAt and rates create no extra entry, underlying carry or dividend cashflow',()=>{
  const r=makeRequest('COVERED_CALL');const first=payloadFor(r);
  r.composition.legs[0].openedAt=available('2030-01-01T00:00:00Z');
  if(r.composition.underlyingPosition.availability==='AVAILABLE')r.composition.underlyingPosition.value.openedAt=available('2030-01-01T00:00:00Z');
  r.scenarios[0].assumptions=available({volatilityAnnual:.2,riskFreeRateAnnual:-.01,dividendYieldAnnual:.02,timeToExpiryYears:1});
  const second=payloadFor(r);expect(second.underlyingComponent).toEqual(first.underlyingComponent);expect(second.totalEntryCashFlow).toEqual(first.totalEntryCashFlow);
});
