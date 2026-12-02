import { available, unavailable, type DomainFailure } from '@sixseven/contracts/common';
import type { UnderlyingComboRequest } from '@sixseven/contracts/strategies';
import type { ScenarioResult, ExpiryScenarioResult, EuropeanMarkToMarketScenarioResult } from '@sixseven/contracts/quant';
import { evaluateExpiryPayoffScenarios } from '../../expiry/evaluateExpiryPayoffScenarios.js';
import { evaluateEuropeanMarkToMarketScenarios } from '../../scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';

type EngineResult = ExpiryScenarioResult | EuropeanMarkToMarketScenarioResult;
type Scenario = UnderlyingComboRequest['scenarios'][number];

/** Projection only: the engine summary becomes a ScenarioResult; no formula is applied here. */
function project(engine: EngineResult): ScenarioResult {
  if (engine.result.availability !== 'AVAILABLE') return { context: engine.context, result: unavailable('DEPENDENCY_UNAVAILABLE') };
  const { summary } = engine.result.value;
  return { context: engine.context, result: available({
    scenario: engine.result.value.scenario,
    pnl: summary.availability === 'AVAILABLE'
      ? available({ context: engine.context, result: summary }) : unavailable(summary.reason.code),
    greeks: unavailable('NOT_APPLICABLE'),
  }) };
}

/** Split by valuation mode keeping original indexes, delegate once per engine, reinsert in order. */
export function evaluateScenarios(request: UnderlyingComboRequest): ScenarioResult[] | DomainFailure {
  const base = { inputId: request.inputId, composition: request.composition, valuationAt: request.valuationAt,
    fees: request.fees, contractVersion: request.contractVersion };
  const out: (ScenarioResult | undefined)[] = new Array(request.scenarios.length).fill(undefined);
  for (const [mode, engine] of [['EXPIRY_PAYOFF', evaluateExpiryPayoffScenarios], ['MARK_TO_MARKET', evaluateEuropeanMarkToMarketScenarios]] as const) {
    const indexes = request.scenarios.flatMap((s, i) => (s.valuationMode === mode ? [i] : []));
    if (!indexes.length) continue;
    const results = engine({ ...base, scenarios: indexes.map(i => request.scenarios[i] as Scenario) });
    if ('category' in results) return results;
    results.forEach((engineResult, k) => { const i = indexes[k] as number; out[i] = project(engineResult); });
  }
  return out as ScenarioResult[];
}
