import { it,expect } from 'vitest';
import * as c from '@sixseven/contracts/common';
import * as q from '@sixseven/contracts/quant';
// V-3.11 runs the architecture inspection (path-validated workspace walk): 5.9-7.0 s in an independent review, failing alone at the default 5 s.
// 60 s keeps >=8x margin over that. Only this test; the rest keep the default limit.
const V311_TIMEOUT_MS=60_000;
it('V-3.11 publishes pure frontiers and documents quantitative conventions', async () => {
  const core=await import('@sixseven/quant-core');
  expect(core.QUANT_CORE_CAPABILITIES).toEqual({pricing:'IMPLEMENTED',greeks:'IMPLEMENTED',impliedVolatility:'IMPLEMENTED',binomial:'IMPLEMENTED',pnl:'NOT_IMPLEMENTED',expiryPayoffScenarios:'IMPLEMENTED', europeanMarkToMarketScenarios:'IMPLEMENTED', underlyingComboStrategies:'IMPLEMENTED', singleLegStrategies:'IMPLEMENTED', europeanScenarioSweeps:'IMPLEMENTED'});
  const fs=await import('node:fs');
  const doc=fs.readFileSync('projects/packages/contracts/README.md','utf8');
  for(const key of ['ACT/365F','entryPremiumPerUnit','marketPremiumPerUnit','Theta','+0.01']) expect(doc).toContain(key);
  const {inspectWorkspace}=await import('../scripts/check-architecture.mjs');
  expect(inspectWorkspace()).toEqual([]);
},V311_TIMEOUT_MS);
it('V-3.10 distinguishes pre-expiry valuation from terminal payoff', () => {
const s={scenarioId:id(10),scenarioAt:'2026-06-01T00:00:00Z',expirationAt:'2027-01-01T00:00:00Z',underlyingPrice:90,valuationMode:'MARK_TO_MARKET',assumptions:c.available({volatilityAnnual:.25,riskFreeRateAnnual:.05,dividendYieldAnnual:0,timeToExpiryYears:214/365})};
expect(q.ScenarioInputSchema.safeParse(s).success).toBe(true);
expect(q.ScenarioInputSchema.safeParse({...s,assumptions:c.unavailable('NOT_PROVIDED')}).success).toBe(false);
expect(q.ScenarioInputSchema.safeParse({...s,valuationMode:'EXPIRY_PAYOFF'}).success).toBe(false);
expect(q.ScenarioResultSchema.parse({context:context(),result:c.unavailable('NOT_IMPLEMENTED')}).result.value).toBe(null);
});
it('V-3.9 represents signed P&L fixtures and rejects collateral as a P&L component', () => {
const payload={total:-2,optionPnl:0,underlyingPnl:0,fees:2,basis:'ENTRY_COST',costBasis:c.available({amount:2,currency:'USD'}),valuationMode:'EXPIRY_PAYOFF'};
expect(q.PnlResultSchema.parse({context:context(),result:c.available(payload)}).result.value?.total).toBe(-2);
expect(q.PnlPayloadSchema.safeParse({...payload,reservedCash:100}).success).toBe(false);
expect(q.PnlPayloadSchema.safeParse({...payload,total:Infinity}).success).toBe(false);
});
it('V-3.8 preserves entry and market premiums independently', () => {
const entry=q.EntryPremiumPerUnitSchema.parse(c.available(2));
const market=q.MarketPremiumPerUnitSchema.parse(c.available({premiumPerUnit:3,selection:'LAST',quoteRef:id(8),marketTimestamp:c.unavailable('NOT_PROVIDED'),capturedAt:'2026-01-01T00:00:00Z',provenance:{kind:'FIXTURE',fixtureId:'premium'}}));
expect(entry.value).toBe(2);expect(market.value?.premiumPerUnit).toBe(3);
expect(q.MarketPremiumPerUnitSchema.safeParse(c.available(3)).success).toBe(false);
});
it('V-3.7 explains absent IV and diagnostic availability', () => {
for(const reason of ['NO_SOLUTION','NON_CONVERGENCE'] as const){
const result=q.ImpliedVolatilityResultSchema.parse({context:context(),result:c.unavailable(reason),diagnostics:c.available({iterations:100,residual:.01})});
expect(result.result.value).toBe(null);
}
expect(q.ImpliedVolatilityResultSchema.safeParse({context:context(),result:{availability:'UNAVAILABLE',value:.25,reason:{code:'NO_SOLUTION'}},diagnostics:c.unavailable('NOT_IMPLEMENTED')}).success).toBe(false);
});
it('V-3.6 declares solver options and target source without running a solver', () => {
const {volatilityAnnual,...v}=valuation();
const request={valuation:v,targetPremiumPerUnit:2,targetPriceSource:'INPUT',solverOptions:{priceTolerance:.0001,volatilityTolerance:.0001,maxIterations:100,bracket:{low:.001,high:5}},contractVersion:'1.0.0'};
expect(q.ImpliedVolatilityRequestSchema.parse(request).valuation.timeToExpiryYears).toBe(1);
expect(q.ImpliedVolatilityRequestSchema.safeParse({...request,solverOptions:{...request.solverOptions,maxIterations:1.5}}).success).toBe(false);
expect(q.SolverOptionsSchema.safeParse({...request.solverOptions,bracket:{low:5,high:1}}).success).toBe(false);
});
it('V-3.5 describes pricing inputs/results without inventing a computed price', () => {
expect(q.PricingRequestSchema.parse({valuation:valuation(),modelId:'BLACK_SCHOLES',contractVersion:'1.0.0'}).valuation.timeToExpiryYears).toBe(1);
expect(q.PricingResultSchema.parse({context:context(),result:c.unavailable('NOT_IMPLEMENTED')}).result.value).toBe(null);
expect(q.PricingResultSchema.safeParse({result:c.available({pricePerUnit:1})}).success).toBe(false);
});
it('V-3.4 fixes Theta direction without implementing its financial formula', () => {
expect(q.THETA_CONVENTION.direction).toBe('ADVANCE_VALUATION_DATE_ONE_CALENDAR_DAY');
expect(q.THETA_CONVENTION.heldConstant).toContain('expirationAt');
expect(q.THETA_CONVENTION.timeToExpiryChangeYears).toBe(-1/365);
expect(q.THETA_CONVENTION.boundary).toContain('CROSSES_EXPIRATION');
expect(greeks().thetaPerDay.value).toBe(-.05);
});
const greeks=()=>({delta:c.available(.5),gamma:c.available(.01),thetaPerDay:c.available(-.05),vegaPerPercentagePoint:c.available(.2),rhoPerPercentagePoint:c.unavailable('NOT_PROVIDED'),units:q.GREEK_UNITS});
it('V-3.3 keeps unit Greeks and position exposures separate with missing fields explained', () => {
  const unit=greeks(),exposure={...unit,delta:c.available(-100)};
  expect(q.PositionGreeksSchema.parse({legId:id(3),side:'SHORT',contractQuantity:2,contractMultiplier:100,unitGreeks:unit,exposureGreeks:exposure}).unitGreeks.delta.value).toBe(.5);
  expect(q.GreeksResultSchema.parse({context:context(),result:c.available(unit)}).result.value?.rhoPerPercentagePoint.reason?.code).toBe('NOT_PROVIDED');
  expect(q.GreeksPayloadSchema.safeParse({...unit,units:{...q.GREEK_UNITS,thetaPerDay:'PER_YEAR'}}).success).toBe(false);
});
it('V-3.2 derives ACT/365F and accepts boundaries/rates without guessing units', () => {
const v=valuation();
expect(q.ValuationInputSchema.parse(v).timeToExpiryYears).toBe(1);
expect(q.ValuationInputSchema.parse({...v,volatilityAnnual:1.5,riskFreeRateAnnual:-.01}).volatilityAnnual).toBe(1.5);
expect(q.ValuationInputSchema.parse({...v,timeToExpiryYears:1+1/q.SECONDS_PER_ACT365_YEAR}).timeToExpiryYears).toBe(1);
expect(q.ValuationInputSchema.safeParse({...v,timeToExpiryYears:1.1}).success).toBe(false);
expect(q.ValuationInputSchema.parse({...v,valuationAt:v.contract.expirationAt}).timeToExpiryYears).toBe(0);
expect(q.ValuationInputSchema.safeParse({...v,valuationAt:'2028-01-01T00:00:00Z'}).success).toBe(false);
expect(q.ValuationInputSchema.safeParse({...v,dividendYieldAnnual:undefined}).success).toBe(false);
});
const id=(n:number)=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const option=()=>({contractId:id(2),underlyingSymbol:'SPY',optionType:'CALL',exerciseStyle:'EUROPEAN',strike:100,expirationAt:'2027-01-01T00:00:00Z',multiplier:10,currency:'USD'});
const valuation=()=>({inputId:id(1),contract:option(),spot:100,valuationAt:'2026-01-01T00:00:00Z',volatilityAnnual:.25,riskFreeRateAnnual:.05,dividendYieldAnnual:0});
const context=()=>({inputId:id(1),inputRef:{kind:'OPTION_CONTRACT',id:id(2)},instrument:{underlyingSymbol:'SPY'},valuationAt:'2026-01-01T00:00:00Z',currency:'USD',contractVersion:'1.0.0',calculationProvenance:{kind:'FIXTURE',fixtureId:'quant-local'}});
it('V-3.1 validates an explicit option contract without implicit multiplier/currency', () => {
expect(q.OptionContractSchema.parse(option()).multiplier).toBe(10);
expect(q.OptionContractSchema.safeParse({...option(),multiplier:undefined}).success).toBe(false);
expect(q.OptionContractSchema.safeParse({...option(),optionType:'OTHER'}).success).toBe(false);
expect(q.OptionContractSchema.safeParse({...option(),strike:0}).success).toBe(false);
});
it('V-3.10 enforces ACT/365F and one-second tolerance for scenario assumptions',()=>{
 const scenario={scenarioId:id(10),scenarioAt:'2026-01-01T00:00:00Z',expirationAt:'2026-01-02T00:00:00Z',underlyingPrice:100,valuationMode:'MARK_TO_MARKET',assumptions:c.available({volatilityAnnual:.25,riskFreeRateAnnual:.05,dividendYieldAnnual:0,timeToExpiryYears:1/365})};
 const withTime=(years:number)=>({...scenario,assumptions:c.available({...scenario.assumptions.value!,timeToExpiryYears:years})});
 expect(q.ScenarioInputSchema.parse(scenario).assumptions.value?.timeToExpiryYears).toBe(1/365);
 expect(q.ScenarioInputSchema.parse(withTime(1/365+1/q.SECONDS_PER_ACT365_YEAR)).assumptions.value?.timeToExpiryYears).toBe(1/365);
 expect(q.ScenarioInputSchema.safeParse(withTime(1/365+2/q.SECONDS_PER_ACT365_YEAR)).success).toBe(false);
 expect(q.ScenarioInputSchema.safeParse(withTime(100)).success).toBe(false);
 expect(q.ScenarioInputSchema.safeParse({...scenario,expirationAt:'2025-12-31T00:00:00Z'}).success).toBe(false);
 expect(q.ScenarioInputSchema.parse({...scenario,expirationAt:scenario.scenarioAt,assumptions:c.available({...scenario.assumptions.value!,timeToExpiryYears:0})}).assumptions.value?.timeToExpiryYears).toBe(0);
 expect(q.ScenarioInputSchema.safeParse({...scenario,valuationMode:'EXPIRY_PAYOFF',expirationAt:'2025-12-31T00:00:00Z',assumptions:c.unavailable('NOT_APPLICABLE')}).success).toBe(true);
});
it('V-3.3 records Vega and Theta unit conversions without financial formulas',()=>{
 const fixture={kind:'FIXTURE',vegaPerAbsoluteIv:20,thetaPerYearInAdvanceDirection:-18.25,factors:{vega:1/100,theta:1/365}};
 const normalized=q.GreeksPayloadSchema.parse({...greeks(),vegaPerPercentagePoint:c.available(fixture.vegaPerAbsoluteIv*fixture.factors.vega),thetaPerDay:c.available(fixture.thetaPerYearInAdvanceDirection*fixture.factors.theta)});
 expect(fixture.factors).toEqual({vega:.01,theta:1/365});
 expect(normalized.vegaPerPercentagePoint.value).toBe(.2);
 expect(normalized.thetaPerDay.value).toBe(-.05);
 expect(normalized.units.vegaPerPercentagePoint).toBe('CURRENCY_PER_0_01_IV');
 expect(normalized.units.thetaPerDay).toBe('CURRENCY_PER_CALENDAR_DAY');
 expect(q.THETA_CONVENTION.direction).toBe('ADVANCE_VALUATION_DATE_ONE_CALENDAR_DAY');
});
