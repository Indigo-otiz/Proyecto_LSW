import type { DomainFailure } from '@sixseven/contracts/common';
import type { SingleLegRequest, StrategyResult } from '@sixseven/contracts/strategies';
import { validateSingleLegRequest } from './validation.js';
import { evaluateSingleLegScenarios } from './scenarios.js';
import { calculateSingleLegMetrics } from './metrics.js';
import { buildSingleLegStrategyResult } from './results.js';

/**
 * Pure deterministic evaluator for Single Leg strategies (Long Call, Short Call, Long Put, Short Put).
 * Composes existing F0 expiry payoff and European mark-to-market engines without external I/O.
 */
export function evaluateSingleLegStrategy(input: SingleLegRequest): StrategyResult | DomainFailure {
  try {
    const validated = validateSingleLegRequest(input);
    if ('category' in validated) return validated;

    const scenariosOutcome = evaluateSingleLegScenarios(validated);
    if ('category' in scenariosOutcome) return scenariosOutcome;

    const metrics = calculateSingleLegMetrics(validated);
    if ('category' in metrics) return metrics;
    return buildSingleLegStrategyResult(validated, scenariosOutcome, metrics);
  } catch {
    return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
