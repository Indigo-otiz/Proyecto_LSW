import { available, unavailable, type ResultContext } from '@sixseven/contracts/common';
import { StrategyResultSchema, type StrategyResult, type StrategyPayload, type StrategyMetrics, type SingleLegRequest } from '@sixseven/contracts/strategies';
import type { ScenarioResult } from '@sixseven/contracts/quant';

export function buildSingleLegStrategyResult(
  request: SingleLegRequest,
  scenarios: ScenarioResult[],
  metrics: StrategyMetrics
): StrategyResult {
  const fundingContext = request.fundingContext ?? {
    reservedCash: unavailable('NOT_PROVIDED'),
    eligibility: 'NOT_ASSESSED' as const,
  };

  const payload: StrategyPayload = {
    composition: request.composition,
    fundingContext,
    metrics,
    scenarios,
    pnl: unavailable('NOT_APPLICABLE'),
    warnings: [],
  };

  const context: ResultContext = {
    inputId: request.inputId,
    inputRef: { kind: 'STRATEGY_COMPOSITION', id: request.composition.compositionId },
    instrument: { underlyingSymbol: request.composition.underlyingSymbol },
    valuationAt: request.valuationAt,
    currency: request.composition.currency,
    contractVersion: request.contractVersion,
    calculationProvenance: {
      kind: 'ALGORITHM',
      algorithmId: 'SINGLE_LEG_STRATEGY_EVALUATION',
      algorithmVersion: '1.0.0',
    },
  };

  return StrategyResultSchema.parse({
    context,
    result: available(payload),
  });
}
