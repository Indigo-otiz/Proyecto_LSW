import { available, unavailable } from '@sixseven/contracts/common';
import type { UnderlyingComboRequest, StrategyResult } from '@sixseven/contracts/strategies';
import type { ScenarioResult } from '@sixseven/contracts/quant';
import type { StrategyMetrics } from './metrics.js';

/** Informational, deterministic coverage codes. They never change numbers nor reject a composition (SC-06). */
export function coverageWarnings(request: UnderlyingComboRequest): string[] {
  const { underlyingPosition, legs } = request.composition;
  if (underlyingPosition.availability !== 'AVAILABLE') return [];
  const units = underlyingPosition.value.quantity;
  const legUnits = (type: 'CALL' | 'PUT', side: 'LONG' | 'SHORT') => {
    const matching = legs.filter(l => l.contract.optionType === type && l.side === side);
    return matching.length ? matching.reduce((sum, l) => sum + l.contractQuantity * l.contract.multiplier, 0) : undefined;
  };
  const shortCall = legUnits('CALL', 'SHORT'), longPut = legUnits('PUT', 'LONG');
  const warnings: string[] = [];
  if (shortCall !== undefined && shortCall > units) warnings.push('COVERAGE_EXCESS_SHORT_CALL');
  if (shortCall !== undefined && shortCall < units) warnings.push('COVERAGE_PARTIAL');
  if (longPut !== undefined && longPut < units) warnings.push('PROTECTION_PARTIAL');
  return warnings.sort();
}

export function buildResult(request: UnderlyingComboRequest, metrics: StrategyMetrics, scenarios: ScenarioResult[]): StrategyResult {
  return {
    context: { inputId: request.inputId, inputRef: { kind: 'STRATEGY_COMPOSITION', id: request.composition.compositionId },
      instrument: { underlyingSymbol: request.composition.underlyingSymbol }, valuationAt: request.valuationAt,
      currency: request.composition.currency, contractVersion: request.contractVersion,
      calculationProvenance: { kind: 'ALGORITHM', algorithmId: 'UNDERLYING_COMBO_EVALUATOR', algorithmVersion: '1.0.0' } },
    result: available({ composition: request.composition, fundingContext: request.fundingContext, metrics, scenarios,
      pnl: unavailable('NOT_APPLICABLE'), warnings: coverageWarnings(request) }),
  };
}
