import { expect, it, vi, afterEach } from 'vitest';
import { evaluateSingleLegStrategy } from '../../../projects/packages/quant-core/src/strategies/singleLeg/evaluateSingleLegStrategy.js';
import * as expiry from '../../../projects/packages/quant-core/src/expiry/evaluateExpiryPayoffScenarios.js';
import * as mtm from '../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
import { makeMixedScenariosRequest, makeSingleLegRequest, type SingleLegKind } from './fixtures.js';
import { id } from '../../fixtures.js';
afterEach(() => vi.restoreAllMocks());

it.each(['LONG_CALL', 'SHORT_CALL', 'LONG_PUT', 'SHORT_PUT'] as SingleLegKind[])(
  'SLS-04/05/06: %s projects F0 exactly and preserves interleaved order', kind => {
    const mixed = makeMixedScenariosRequest().scenarios;
    const request = makeSingleLegRequest(kind, { scenarios: [mixed[1], mixed[0],
      { ...mixed[1], scenarioId: id(52), underlyingPrice: 95 },
      { ...mixed[0], scenarioId: id(53), underlyingPrice: 90 }] });
    const base = { inputId: request.inputId, composition: request.composition, valuationAt: request.valuationAt,
      fees: request.fees, contractVersion: request.contractVersion };
    const expiryRequest = { ...base, scenarios: request.scenarios.filter(s => s.valuationMode === 'EXPIRY_PAYOFF') };
    const mtmRequest = { ...base, scenarios: request.scenarios.filter(s => s.valuationMode === 'MARK_TO_MARKET') };
    const expiryDirect = expiry.evaluateExpiryPayoffScenarios(expiryRequest);
    const mtmDirect = mtm.evaluateEuropeanMarkToMarketScenarios(mtmRequest);
    if ('category' in expiryDirect || 'category' in mtmDirect) throw new Error('Invalid fixture');
    const spyExpiry = vi.spyOn(expiry, 'evaluateExpiryPayoffScenarios');
    const spyMtm = vi.spyOn(mtm, 'evaluateEuropeanMarkToMarketScenarios');
    const result = evaluateSingleLegStrategy(request);
    if ('category' in result || result.result.availability !== 'AVAILABLE') throw new Error('Missing result');
    expect(spyExpiry).toHaveBeenCalledExactlyOnceWith(expiryRequest);
    expect(spyMtm).toHaveBeenCalledExactlyOnceWith(mtmRequest);
    const direct = [mtmDirect[0], expiryDirect[0], mtmDirect[1], expiryDirect[1]];
    result.result.value.scenarios.forEach((scenario, i) => {
      expect(scenario.context).toEqual(direct[i].context);
      if (scenario.result.availability !== 'AVAILABLE' || direct[i].result.availability !== 'AVAILABLE')
        throw new Error('Missing scenario');
      expect(scenario.result.value.scenario).toEqual(request.scenarios[i]);
      expect(scenario.result.value.pnl).toEqual({ availability: 'AVAILABLE', reason: null,
        value: { context: direct[i].context, result: direct[i].result.value.summary } });
    });
  });

it.each(['expiry', 'mtm'] as const)('SLS-13: propagates %s engine DomainFailure globally', engine => {
  const request = makeMixedScenariosRequest();
  const failure = { category: 'INTERNAL' as const, reasonCode: 'DELEGATE_FAILURE' };
  if (engine === 'expiry') vi.spyOn(expiry, 'evaluateExpiryPayoffScenarios').mockReturnValue(failure);
  else vi.spyOn(mtm, 'evaluateEuropeanMarkToMarketScenarios').mockReturnValue(failure);
  expect(evaluateSingleLegStrategy(request)).toEqual(failure);
});

it('SLS-13: captures delegated exceptions without exposing messages', () => {
  vi.spyOn(expiry, 'evaluateExpiryPayoffScenarios').mockImplementation(() => { throw new Error('private'); });
  expect(evaluateSingleLegStrategy(makeSingleLegRequest())).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
});

it('SLS-13: rejects missing delegated results instead of returning holes', () => {
  vi.spyOn(expiry, 'evaluateExpiryPayoffScenarios').mockReturnValue([]);
  expect(evaluateSingleLegStrategy(makeSingleLegRequest())).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
});

it('SLS-03-B/06: AMERICAN preserves interleaved scenario identities without invoking F0', () => {
  const request = makeMixedScenariosRequest();
  request.composition.legs[0].contract.exerciseStyle = 'AMERICAN';
  const spyExpiry = vi.spyOn(expiry, 'evaluateExpiryPayoffScenarios');
  const spyMtm = vi.spyOn(mtm, 'evaluateEuropeanMarkToMarketScenarios');
  const result = evaluateSingleLegStrategy(request);
  if ('category' in result || result.result.availability !== 'AVAILABLE') throw new Error('Missing result');
  expect(spyExpiry).not.toHaveBeenCalled(); expect(spyMtm).not.toHaveBeenCalled();
  result.result.value.scenarios.forEach((item, i) => {
    if (item.result.availability !== 'AVAILABLE') throw new Error('Missing scenario identity');
    expect(item.result.value.scenario).toEqual(request.scenarios[i]);
    expect(item.context.valuationAt).toBe(request.scenarios[i].scenarioAt);
    expect(item.result.value.pnl).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'UNSUPPORTED_MODEL' } });
  });
});
