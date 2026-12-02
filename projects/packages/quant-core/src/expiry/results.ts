import { available, unavailable, type Availability } from '@sixseven/contracts/common';
import type { ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import type { ExpiryComponent, ExpiryScenarioPayload, ExpiryScenarioResult } from '@sixseven/contracts/quant';
import { mapAmount, sumAmounts } from './numericPolicy.js';

export function scenarioResult(request: ExpiryPayoffRequest, scenario: ExpiryPayoffRequest['scenarios'][number],
  components: ExpiryComponent[]): ExpiryScenarioResult {
  const optionGrossPnl = sumAmounts(components.filter(c => c.kind === 'OPTION').map(c => c.grossPnl));
  const underlyingGrossPnl = sumAmounts(components.filter(c => c.kind === 'UNDERLYING').map(c => c.grossPnl));
  const grossPnl = sumAmounts([optionGrossPnl, underlyingGrossPnl]);
  const netPnl: Availability<number> = grossPnl.availability === 'AVAILABLE'
    ? mapAmount(grossPnl, value => value - request.fees.amount) : unavailable('DEPENDENCY_UNAVAILABLE');
  const aggregateTerminalValue = sumAmounts(components.map(c => c.terminalValue));
  const aggregateEntryCashFlow = sumAmounts(components.map(c => c.entryCashFlow));
  const aggregateSignedEntryCost = mapAmount(aggregateEntryCashFlow, value => -value);
  const costBasis = aggregateSignedEntryCost.availability === 'AVAILABLE'
    ? available({ amount: aggregateSignedEntryCost.value, currency: request.composition.currency }) : aggregateSignedEntryCost;
  // Projection only: no additional financial arithmetic or fee deduction here.
  const summary: ExpiryScenarioPayload['summary'] = optionGrossPnl.availability === 'AVAILABLE' &&
    underlyingGrossPnl.availability === 'AVAILABLE' && netPnl.availability === 'AVAILABLE'
    ? available({ total: netPnl.value, optionPnl: optionGrossPnl.value, underlyingPnl: underlyingGrossPnl.value,
      fees: request.fees.amount, basis: 'ENTRY_COST', costBasis, valuationMode: 'EXPIRY_PAYOFF' })
    : unavailable('DEPENDENCY_UNAVAILABLE');
  return {
    context: { inputId: request.inputId, inputRef: { kind: 'STRATEGY_COMPOSITION', id: request.composition.compositionId },
      instrument: { underlyingSymbol: request.composition.underlyingSymbol }, valuationAt: request.valuationAt,
      currency: request.composition.currency, contractVersion: request.contractVersion,
      calculationProvenance: { kind: 'ALGORITHM', algorithmId: 'EXPIRY_PAYOFF', algorithmVersion: '1.0.0' } },
    result: available({ scenario, components, aggregateTerminalValue, aggregateEntryCashFlow, aggregateSignedEntryCost,
      optionGrossPnl, underlyingGrossPnl, grossPnl, netPnl, fees: request.fees, summary }),
  };
}
