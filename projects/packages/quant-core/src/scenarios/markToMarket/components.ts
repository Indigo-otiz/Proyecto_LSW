import { available, unavailable, type Availability, type DomainFailure } from '@sixseven/contracts/common';
import type { EuropeanMarkToMarketRequest, OptionLeg } from '@sixseven/contracts/strategies';
import type { EuropeanMarkToMarketScenarioPayload } from '@sixseven/contracts/quant';
import { priceEuropeanOption } from '../../pricing/priceEuropeanOption.js';

type Scenario = EuropeanMarkToMarketRequest['scenarios'][number];
type OptionComponent = EuropeanMarkToMarketScenarioPayload['optionComponents'][number];
export const finiteMetric = (value: number): Availability<number> => Number.isFinite(value) ? available(value === 0 ? 0 : value) : unavailable('INVALID_DATA');

export function optionComponent(leg: OptionLeg, scenario: Scenario, contractVersion: string): OptionComponent | DomainFailure {
  if (scenario.assumptions.availability !== 'AVAILABLE' || leg.entryPremiumPerUnit.availability !== 'AVAILABLE') throw Error('Invalid validated request');
  const pricing = priceEuropeanOption({ modelId: 'BLACK_SCHOLES', contractVersion,
    valuation: { inputId: scenario.scenarioId, contract: leg.contract, spot: scenario.underlyingPrice, valuationAt: scenario.scenarioAt, ...scenario.assumptions.value } });
  if ('category' in pricing) return { category: pricing.category, reasonCode: pricing.reasonCode };
  const d = leg.side === 'LONG' ? 1 : -1, p = leg.entryPremiumPerUnit.value, n = leg.contractQuantity, m = leg.contract.multiplier;
  return { legId: leg.legId, pricing, entryCashFlow: finiteMetric(-d * (p * n * m)),
    scenarioValue: pricing.result.availability === 'AVAILABLE' ? finiteMetric(d * (pricing.result.value.pricePerUnit * n * m)) : unavailable('DEPENDENCY_UNAVAILABLE'),
    // Difference before scaling preserves representable P&L when notionals overflow.
    grossPnl: pricing.result.availability === 'AVAILABLE' ? finiteMetric(d * ((pricing.result.value.pricePerUnit - p) * n * m)) : unavailable('DEPENDENCY_UNAVAILABLE') };
}

export function underlyingComponent(request: EuropeanMarkToMarketRequest, scenario: Scenario): EuropeanMarkToMarketScenarioPayload['underlyingComponent'] {
  const position = request.composition.underlyingPosition;
  if (position.availability !== 'AVAILABLE') return unavailable('NOT_APPLICABLE');
  const { quantity, costBasisPerUnit } = position.value;
  if (costBasisPerUnit.availability !== 'AVAILABLE') throw Error('Invalid validated request');
  return available({ entryCashFlow: finiteMetric(-(costBasisPerUnit.value * quantity)), scenarioValue: finiteMetric(scenario.underlyingPrice * quantity),
    grossPnl: finiteMetric((scenario.underlyingPrice - costBasisPerUnit.value) * quantity) });
}
