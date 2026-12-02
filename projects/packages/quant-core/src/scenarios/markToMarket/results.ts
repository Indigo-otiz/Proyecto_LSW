import { available, unavailable } from '@sixseven/contracts/common';
import { EuropeanMarkToMarketScenarioResultSchema, type EuropeanMarkToMarketScenarioPayload, type EuropeanMarkToMarketScenarioResult } from '@sixseven/contracts/quant';
import type { EuropeanMarkToMarketRequest } from '@sixseven/contracts/strategies';
import { finiteMetric } from './components.js';

type Metric = EuropeanMarkToMarketScenarioPayload['grossPnl'];
function sum(metrics: Metric[]): Metric {
  if (metrics.some(x => x.availability !== 'AVAILABLE')) return unavailable('DEPENDENCY_UNAVAILABLE');
  let total = 0;
  for (const metric of metrics) {
    if (metric.availability !== 'AVAILABLE') return unavailable('DEPENDENCY_UNAVAILABLE');
    total += metric.value;
    if (!Number.isFinite(total)) return unavailable('INVALID_DATA');
  }
  return finiteMetric(total);
}

export function scenarioResult(request: EuropeanMarkToMarketRequest, scenario: EuropeanMarkToMarketRequest['scenarios'][number],
  optionComponents: EuropeanMarkToMarketScenarioPayload['optionComponents'], underlyingComponent: EuropeanMarkToMarketScenarioPayload['underlyingComponent']): EuropeanMarkToMarketScenarioResult {
  const underlying = (key: 'grossPnl' | 'scenarioValue' | 'entryCashFlow') => underlyingComponent.availability === 'AVAILABLE' ? underlyingComponent.value[key] : available(0);
  const optionGrossPnl = sum(optionComponents.map(x => x.grossPnl)), underlyingGrossPnl = underlying('grossPnl');
  const grossPnl = sum([optionGrossPnl, underlyingGrossPnl]);
  const fees = { ...request.fees, amount: request.fees.amount === 0 ? 0 : request.fees.amount };
  const netPnl = grossPnl.availability === 'AVAILABLE' ? finiteMetric(grossPnl.value - fees.amount) : unavailable('DEPENDENCY_UNAVAILABLE');
  const totalScenarioValue = sum([...optionComponents.map(x => x.scenarioValue), underlying('scenarioValue')]);
  const totalEntryCashFlow = sum([...optionComponents.map(x => x.entryCashFlow), underlying('entryCashFlow')]);
  const costBasis = totalEntryCashFlow.availability === 'AVAILABLE'
    ? available({ amount: totalEntryCashFlow.value === 0 ? 0 : -totalEntryCashFlow.value, currency: request.composition.currency }) : unavailable('DEPENDENCY_UNAVAILABLE');
  const summary = netPnl.availability === 'AVAILABLE' && optionGrossPnl.availability === 'AVAILABLE' && underlyingGrossPnl.availability === 'AVAILABLE'
    ? available({ total: netPnl.value, optionPnl: optionGrossPnl.value, underlyingPnl: underlyingGrossPnl.value, fees: fees.amount, basis: 'ENTRY_COST' as const, costBasis, valuationMode: 'MARK_TO_MARKET' as const })
    : unavailable('DEPENDENCY_UNAVAILABLE');
  return EuropeanMarkToMarketScenarioResultSchema.parse({
    context: { inputId: request.inputId, inputRef: { kind: 'STRATEGY_COMPOSITION', id: request.composition.compositionId }, instrument: { underlyingSymbol: request.composition.underlyingSymbol },
      valuationAt: scenario.scenarioAt, currency: request.composition.currency, contractVersion: request.contractVersion,
      calculationProvenance: { kind: 'ALGORITHM', algorithmId: 'EUROPEAN_MARK_TO_MARKET_SCENARIOS', algorithmVersion: '1.0.0' } },
    result: available({ scenario, baseValuationAt: request.valuationAt, optionComponents, underlyingComponent, optionGrossPnl, underlyingGrossPnl, totalScenarioValue, totalEntryCashFlow, grossPnl, netPnl, fees, summary }),
  });
}
