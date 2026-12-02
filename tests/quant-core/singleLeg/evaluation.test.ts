import { it, expect } from 'vitest';
import { evaluateSingleLegStrategy } from '../../../projects/packages/quant-core/src/strategies/singleLeg/evaluateSingleLegStrategy.js';
import {
  makeSingleLegRequest,
  canonicalExpectations,
  makeMixedScenariosRequest,
  makeAmericanOptionRequest,
  makeExcessiveFeesPutRequest,
  makeFundingContextRequest,
} from './fixtures.js';

it('SLS-04/07/08/09/10: evaluates LONG_CALL matching canonical analytical expectations', () => {
  const req = makeSingleLegRequest('LONG_CALL', { strike: 100, premium: 5, quantity: 1, multiplier: 100, fees: 10 });
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  const { metrics, scenarios } = result.result.value;
  const exp = canonicalExpectations.LONG_CALL;

  // Metrics
  expect(metrics.netEntryPremiumCashFlow).toMatchObject({ availability: 'AVAILABLE', value: exp.netCashFlow });
  expect(metrics.maxProfit).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxProfitKind } });
  expect(metrics.maxLoss).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxLossKind, value: exp.maxLossValue } });
  expect(metrics.breakevens).toMatchObject({ availability: 'AVAILABLE', value: [exp.breakeven] });

  // Scenarios (90 OTM, 100 ATM, 110 ITM)
  expect(scenarios).toHaveLength(3);
  const pnl90 = scenarios[0]?.result.availability === 'AVAILABLE' ? scenarios[0].result.value.pnl.value?.result.value.total : undefined;
  const pnl100 = scenarios[1]?.result.availability === 'AVAILABLE' ? scenarios[1].result.value.pnl.value?.result.value.total : undefined;
  const pnl110 = scenarios[2]?.result.availability === 'AVAILABLE' ? scenarios[2].result.value.pnl.value?.result.value.total : undefined;

  expect(pnl90).toBe(exp.pnlAt90);
  expect(pnl100).toBe(exp.pnlAt100);
  expect(pnl110).toBe(exp.pnlAt110);
});

it('SLS-04/07/08/09/10: evaluates SHORT_CALL matching canonical analytical expectations', () => {
  const req = makeSingleLegRequest('SHORT_CALL', { strike: 100, premium: 5, quantity: 1, multiplier: 100, fees: 10 });
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  const { metrics, scenarios } = result.result.value;
  const exp = canonicalExpectations.SHORT_CALL;

  expect(metrics.netEntryPremiumCashFlow).toMatchObject({ availability: 'AVAILABLE', value: exp.netCashFlow });
  expect(metrics.maxProfit).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxProfitKind, value: exp.maxProfitValue } });
  expect(metrics.maxLoss).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxLossKind } });
  expect(metrics.breakevens).toMatchObject({ availability: 'AVAILABLE', value: [exp.breakeven] });

  const pnl90 = scenarios[0]?.result.availability === 'AVAILABLE' ? scenarios[0].result.value.pnl.value?.result.value.total : undefined;
  const pnl100 = scenarios[1]?.result.availability === 'AVAILABLE' ? scenarios[1].result.value.pnl.value?.result.value.total : undefined;
  const pnl110 = scenarios[2]?.result.availability === 'AVAILABLE' ? scenarios[2].result.value.pnl.value?.result.value.total : undefined;

  expect(pnl90).toBe(exp.pnlAt90);
  expect(pnl100).toBe(exp.pnlAt100);
  expect(pnl110).toBe(exp.pnlAt110);
});

it('SLS-04/07/08/09/10: evaluates LONG_PUT matching canonical analytical expectations', () => {
  const req = makeSingleLegRequest('LONG_PUT', { strike: 100, premium: 4, quantity: 1, multiplier: 100, fees: 10 });
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  const { metrics, scenarios } = result.result.value;
  const exp = canonicalExpectations.LONG_PUT;

  expect(metrics.netEntryPremiumCashFlow).toMatchObject({ availability: 'AVAILABLE', value: exp.netCashFlow });
  expect(metrics.maxProfit).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxProfitKind, value: exp.maxProfitValue } });
  expect(metrics.maxLoss).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxLossKind, value: exp.maxLossValue } });
  expect(metrics.breakevens).toMatchObject({ availability: 'AVAILABLE', value: [exp.breakeven] });

  const pnl90 = scenarios[0]?.result.availability === 'AVAILABLE' ? scenarios[0].result.value.pnl.value?.result.value.total : undefined;
  const pnl100 = scenarios[1]?.result.availability === 'AVAILABLE' ? scenarios[1].result.value.pnl.value?.result.value.total : undefined;
  const pnl110 = scenarios[2]?.result.availability === 'AVAILABLE' ? scenarios[2].result.value.pnl.value?.result.value.total : undefined;

  expect(pnl90).toBe(exp.pnlAt90);
  expect(pnl100).toBe(exp.pnlAt100);
  expect(pnl110).toBe(exp.pnlAt110);
});

it('SLS-04/07/08/09/10: evaluates SHORT_PUT matching canonical analytical expectations', () => {
  const req = makeSingleLegRequest('SHORT_PUT', { strike: 100, premium: 4, quantity: 1, multiplier: 100, fees: 10 });
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  const { metrics, scenarios } = result.result.value;
  const exp = canonicalExpectations.SHORT_PUT;

  expect(metrics.netEntryPremiumCashFlow).toMatchObject({ availability: 'AVAILABLE', value: exp.netCashFlow });
  expect(metrics.maxProfit).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxProfitKind, value: exp.maxProfitValue } });
  expect(metrics.maxLoss).toMatchObject({ availability: 'AVAILABLE', value: { kind: exp.maxLossKind, value: exp.maxLossValue } });
  expect(metrics.breakevens).toMatchObject({ availability: 'AVAILABLE', value: [exp.breakeven] });

  const pnl90 = scenarios[0]?.result.availability === 'AVAILABLE' ? scenarios[0].result.value.pnl.value?.result.value.total : undefined;
  const pnl100 = scenarios[1]?.result.availability === 'AVAILABLE' ? scenarios[1].result.value.pnl.value?.result.value.total : undefined;
  const pnl110 = scenarios[2]?.result.availability === 'AVAILABLE' ? scenarios[2].result.value.pnl.value?.result.value.total : undefined;

  expect(pnl90).toBe(exp.pnlAt90);
  expect(pnl100).toBe(exp.pnlAt100);
  expect(pnl110).toBe(exp.pnlAt110);
});

it('SLS-05/06: preserves scenario order and evaluates mixed terminal and MTM scenarios', () => {
  const req = makeMixedScenariosRequest();
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  const { scenarios } = result.result.value;
  expect(scenarios).toHaveLength(2);
  expect(scenarios[0]?.result.availability).toBe('AVAILABLE');
  expect(scenarios[1]?.result.availability).toBe('AVAILABLE');

  if (scenarios[0]?.result.availability === 'AVAILABLE') {
    expect(scenarios[0].result.value.scenario.scenarioId).toBe(req.scenarios[0].scenarioId);
    expect(scenarios[0].result.value.scenario.valuationMode).toBe('EXPIRY_PAYOFF');
  }
  if (scenarios[1]?.result.availability === 'AVAILABLE') {
    expect(scenarios[1].result.value.scenario.scenarioId).toBe(req.scenarios[1].scenarioId);
    expect(scenarios[1].result.value.scenario.valuationMode).toBe('MARK_TO_MARKET');
  }
});

it('SLS-03-B: returns UNSUPPORTED_MODEL for AMERICAN option leg', () => {
  const req = makeAmericanOptionRequest();
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  const { metrics, scenarios } = result.result.value;
  expect(metrics.maxProfit.availability).toBe('UNAVAILABLE');
  expect(metrics.maxProfit.reason?.code).toBe('UNSUPPORTED_MODEL');
  expect(scenarios[0]?.result.availability).toBe('AVAILABLE');
  if (scenarios[0]?.result.availability !== 'AVAILABLE') throw new Error('Missing scenario');
  expect(scenarios[0].result.value.scenario).toEqual(req.scenarios[0]);
  expect(scenarios[0].result.value.pnl).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'UNSUPPORTED_MODEL' } });
});

it('SLS-09: marks breakevens as UNAVAILABLE when strike minus effective cost is negative', () => {
  const req = makeExcessiveFeesPutRequest();
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  expect(result.result.value.metrics.breakevens.availability).toBe('UNAVAILABLE');
  expect(result.result.value.metrics.breakevens.reason?.code).toBe('NO_SOLUTION');
});

it('SLS-11: retains fundingContext with reservedCash intact and eligibility NOT_ASSESSED', () => {
  const req = makeFundingContextRequest();
  const result = evaluateSingleLegStrategy(req);
  if ('category' in result) throw new Error(JSON.stringify(result));

  expect(result.result.availability).toBe('AVAILABLE');
  if (result.result.availability !== 'AVAILABLE') return;

  expect(result.result.value.fundingContext.reservedCash.availability).toBe('AVAILABLE');
  expect(result.result.value.fundingContext.eligibility).toBe('NOT_ASSESSED');
  expect(result.result.value.fundingContext).toEqual(req.fundingContext);
  const withoutFunding = evaluateSingleLegStrategy({ ...req, fundingContext: undefined });
  if ('category' in withoutFunding || withoutFunding.result.availability !== 'AVAILABLE') throw new Error('Missing result');
  expect(result.result.value.metrics).toEqual(withoutFunding.result.value.metrics);
  expect(result.result.value.scenarios).toEqual(withoutFunding.result.value.scenarios);
});
