import { it, expect } from 'vitest';
import * as strategies from '@sixseven/contracts/strategies';
import * as quant from '@sixseven/contracts/quant';
import { available, unavailable } from '@sixseven/contracts/common';
import { makeRequest, expiry, id, invalidCases, collar, changed } from './quant-core/markToMarket/fixtures.js';

it('EMT-01-A public specialized schemas are additive', () => {
  expect(typeof (strategies as Record<string, unknown>).EuropeanMarkToMarketRequestSchema).toBe('object');
  expect(typeof (quant as Record<string, unknown>).EuropeanMarkToMarketScenarioResultSchema).toBe('object');
});
it.each(invalidCases())('EMT-02-A/B/C EMT-03-B/C EMT-04-A/C EMT-06-B EMT-07-B EMT-08-B/C rejects $name', ({input}) => {
  expect(strategies.EuropeanMarkToMarketRequestSchema.safeParse(input).success).toBe(false);
});
it('EMT-03-A/C EMT-04-B UTC and redundant T normalization use existing one-second band', () => {
  const request = makeRequest(); request.scenarios[0].scenarioAt = '2025-12-31T19:00:00-05:00';
  request.scenarios[0].expirationAt = '2026-12-31T19:00:00-05:00';
  if (request.scenarios[0].assumptions.availability === 'AVAILABLE') request.scenarios[0].assumptions.value.timeToExpiryYears += 1 / 31_536_000;
  const normalized = strategies.EuropeanMarkToMarketRequestSchema.parse(request);
  expect(normalized.scenarios[0].scenarioAt).toBe('2026-01-01T00:00:00.000Z');
  expect(normalized.scenarios[0].assumptions).toMatchObject({ value: { timeToExpiryYears: 1 } });
  expect(strategies.EuropeanMarkToMarketRequestSchema.safeParse(changed('scenarios.0.assumptions.value.timeToExpiryYears', 1 + 1.00001 / 31_536_000)).success).toBe(false);
  expect(strategies.EuropeanMarkToMarketRequestSchema.safeParse(expiry()).success).toBe(true);
});
it('EMT-02-A/B EMT-04-A valid zeros, negative r and definition metadata are retained', () => {
  const request = collar(); request.fees.amount = 0; request.composition.definitionVersion = '2.0.0';
  request.composition.legs.forEach(x => { x.entryPremiumPerUnit = available(0); });
  if (request.composition.underlyingPosition.availability === 'AVAILABLE') request.composition.underlyingPosition.value.costBasisPerUnit = available(0);
  request.scenarios[0].assumptions = available({ volatilityAnnual: 0, riskFreeRateAnnual: -.01, dividendYieldAnnual: 0, timeToExpiryYears: 0 });
  expect(strategies.EuropeanMarkToMarketRequestSchema.parse(request).composition.definitionVersion).toBe('2.0.0');
});
it('EMT-01-B EMT-10-A/B EMT-11-A EMT-13-A result reuses envelopes and permits unavailable costBasis', () => {
  const context = { inputId: id(1), inputRef: {kind:'STRATEGY_COMPOSITION',id:id(2)}, instrument:{underlyingSymbol:'SPY'}, valuationAt:'2026-01-01T00:00:00Z',currency:'USD',contractVersion:'1.0.0',calculationProvenance:{kind:'ALGORITHM',algorithmId:'EUROPEAN_MARK_TO_MARKET_SCENARIOS',algorithmVersion:'1.0.0'} };
  const payload = { scenario: makeRequest().scenarios[0], baseValuationAt:makeRequest().valuationAt,
    optionComponents:[{legId:id(11), pricing:{context:{...context,inputRef:{kind:'OPTION_CONTRACT',id:id(21)}},result:unavailable('NOT_APPLICABLE')},entryCashFlow:available(-60),scenarioValue:unavailable('DEPENDENCY_UNAVAILABLE'),grossPnl:unavailable('DEPENDENCY_UNAVAILABLE')}],
    underlyingComponent:unavailable('NOT_APPLICABLE'), optionGrossPnl:unavailable('DEPENDENCY_UNAVAILABLE'),underlyingGrossPnl:available(0),totalScenarioValue:unavailable('DEPENDENCY_UNAVAILABLE'),totalEntryCashFlow:available(-60),grossPnl:unavailable('DEPENDENCY_UNAVAILABLE'),netPnl:unavailable('DEPENDENCY_UNAVAILABLE'),fees:{amount:5,currency:'USD'},summary:unavailable('DEPENDENCY_UNAVAILABLE') };
  expect(quant.EuropeanMarkToMarketScenarioResultSchema.safeParse({context,result:available(payload)}).success).toBe(true);
  const summary = {total:-5,optionPnl:0,underlyingPnl:0,fees:5,basis:'ENTRY_COST',valuationMode:'MARK_TO_MARKET',costBasis:unavailable('DEPENDENCY_UNAVAILABLE')};
  expect(quant.PnlPayloadSchema.safeParse(summary).success).toBe(true);
  expect(quant.EuropeanMarkToMarketScenarioPayloadSchema.safeParse({...payload,summary:available(summary)}).success).toBe(true);
  expect(quant.EuropeanMarkToMarketScenarioResultSchema.safeParse({context,result:available(payload),status:'PARTIAL'}).success).toBe(false);
  expect(quant.EuropeanMarkToMarketScenarioPayloadSchema.safeParse({...payload,greeks:unavailable('NOT_IMPLEMENTED')}).success).toBe(false);
  expect(quant.EuropeanMarkToMarketScenarioPayloadSchema.safeParse({...payload,netPnl:available(Infinity)}).success).toBe(false);
  expect(quant.ScenarioResultSchema.safeParse({context,result:available({scenario:payload.scenario,pnl:unavailable('NOT_IMPLEMENTED'),greeks:unavailable('NOT_IMPLEMENTED')})}).success).toBe(true);
  expect(quant.PnlResultSchema.safeParse({context,result:available({...summary,costBasis:available({amount:-60,currency:'USD'})})}).success).toBe(true);
});
it('EMT-01-B EMT-04-C general PnlRequest/ScenarioInput still admit terminal spot zero', () => {
  const request = expiry(); request.scenarios[0].valuationMode = 'EXPIRY_PAYOFF'; request.scenarios[0].underlyingPrice = 0;
  request.scenarios[0].assumptions = unavailable('NOT_APPLICABLE');
  expect(strategies.PnlRequestSchema.safeParse(request).success).toBe(true);
  expect(quant.ScenarioInputSchema.safeParse(request.scenarios[0]).success).toBe(true);
});
