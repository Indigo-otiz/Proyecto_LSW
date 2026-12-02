import type { DomainFailure } from '@sixseven/contracts/common';
import { StrategyResultSchema, type UnderlyingComboRequest, type StrategyResult } from '@sixseven/contracts/strategies';
import { validateRequest } from './validation.js';
import { evaluateScenarios } from './scenarios.js';
import { computeMetrics } from './metrics.js';
import { buildResult } from './results.js';

/** Evaluate an F2 composition by delegating to the payoff and mark-to-market engines; pure and deterministic. */
export function evaluateUnderlyingComboStrategy(input: UnderlyingComboRequest): StrategyResult | DomainFailure {
  try {
    const request = validateRequest(input);
    if ('category' in request) return request;
    const scenarios = evaluateScenarios(request);
    if ('category' in scenarios) return scenarios;
    const metrics = computeMetrics(request);
    if ('category' in metrics) return metrics;
    return StrategyResultSchema.parse(buildResult(request, metrics, scenarios));
  } catch {
    return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
