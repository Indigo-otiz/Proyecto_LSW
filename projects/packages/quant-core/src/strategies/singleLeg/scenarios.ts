import { available, unavailable, type DomainFailure, type Availability } from '@sixseven/contracts/common';
import type { SingleLegRequest, ExpiryPayoffRequest, EuropeanMarkToMarketRequest } from '@sixseven/contracts/strategies';
import type { ScenarioResult, PnlResult } from '@sixseven/contracts/quant';
import { evaluateExpiryPayoffScenarios } from '../../expiry/evaluateExpiryPayoffScenarios.js';
import { evaluateEuropeanMarkToMarketScenarios } from '../../scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
type ScenarioInput = SingleLegRequest['scenarios'][number];

export function evaluateSingleLegScenarios(
  request: SingleLegRequest
): ScenarioResult[] | DomainFailure {
  const leg = request.composition.legs[0];
  if (!leg || leg.contract.exerciseStyle !== 'EUROPEAN') {
    return request.scenarios.map(scenario => ({
      context: {
        inputId: request.inputId,
        inputRef: { kind: 'STRATEGY_COMPOSITION', id: request.composition.compositionId },
        instrument: { underlyingSymbol: request.composition.underlyingSymbol },
        valuationAt: scenario.scenarioAt,
        currency: request.composition.currency,
        contractVersion: request.contractVersion,
        calculationProvenance: {
          kind: 'ALGORITHM',
          algorithmId: 'SINGLE_LEG_STRATEGY_EVALUATION',
          algorithmVersion: '1.0.0',
        },
      },
      result: available({
        scenario,
        pnl: unavailable('UNSUPPORTED_MODEL'),
        greeks: unavailable('NOT_APPLICABLE'),
      }),
    }));
  }

  const expiryEntries: { index: number; scenario: ScenarioInput }[] = [];
  const mtmEntries: { index: number; scenario: ScenarioInput }[] = [];

  request.scenarios.forEach((scenario, index) => {
    if (scenario.valuationMode === 'EXPIRY_PAYOFF') {
      expiryEntries.push({ index, scenario });
    } else {
      mtmEntries.push({ index, scenario });
    }
  });

  const results: ScenarioResult[] = new Array(request.scenarios.length);

  // 1. Evaluate EXPIRY_PAYOFF scenarios
  if (expiryEntries.length > 0) {
    const expiryRequest: ExpiryPayoffRequest = {
      inputId: request.inputId,
      composition: request.composition,
      valuationAt: request.valuationAt,
      fees: request.fees,
      scenarios: expiryEntries.map(e => e.scenario),
      contractVersion: request.contractVersion,
    };
    const outcome = evaluateExpiryPayoffScenarios(expiryRequest);
    if ('category' in outcome) return outcome;

    expiryEntries.forEach((entry, i) => {
      const item = outcome[i];
      if (!item) throw new Error('Missing delegated scenario');

      const summary = item.result.availability === 'AVAILABLE'
        ? item.result.value.summary
        : unavailable('DEPENDENCY_UNAVAILABLE');

      const pnl: Availability<PnlResult> = summary.availability === 'AVAILABLE'
        ? available({ context: item.context, result: summary })
        : unavailable(summary.reason?.code ?? 'DEPENDENCY_UNAVAILABLE');

      results[entry.index] = {
        context: item.context,
        result: available({
          scenario: entry.scenario,
          pnl,
          greeks: unavailable('NOT_APPLICABLE'),
        }),
      };
    });
  }

  // 2. Evaluate MARK_TO_MARKET scenarios
  if (mtmEntries.length > 0) {
    const mtmRequest: EuropeanMarkToMarketRequest = {
      inputId: request.inputId,
      composition: request.composition,
      valuationAt: request.valuationAt,
      fees: request.fees,
      scenarios: mtmEntries.map(e => e.scenario),
      contractVersion: request.contractVersion,
    };
    const outcome = evaluateEuropeanMarkToMarketScenarios(mtmRequest);
    if ('category' in outcome) return outcome;

    mtmEntries.forEach((entry, i) => {
      const item = outcome[i];
      if (!item) throw new Error('Missing delegated scenario');

      const summary = item.result.availability === 'AVAILABLE'
        ? item.result.value.summary
        : unavailable('DEPENDENCY_UNAVAILABLE');

      const pnl: Availability<PnlResult> = summary.availability === 'AVAILABLE'
        ? available({ context: item.context, result: summary })
        : unavailable(summary.reason?.code ?? 'DEPENDENCY_UNAVAILABLE');

      results[entry.index] = {
        context: item.context,
        result: available({
          scenario: entry.scenario,
          pnl,
          greeks: unavailable('NOT_APPLICABLE'),
        }),
      };
    });
  }

  return results;
}
