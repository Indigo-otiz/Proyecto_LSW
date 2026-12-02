import type { CoreId, CoreResultDTO } from '@sixseven/contracts';
import type { ConfluenceCalculationResult, ConfluenceBreakdownItem } from './types.js';
import { coreRegistry } from './coreRegistry.js';

export function calculateConfluenceScore(
  results: readonly CoreResultDTO[] | Iterable<CoreResultDTO>,
  activeCoreIds: ReadonlySet<CoreId | string> | readonly (CoreId | string)[],
  weights?: Record<string, number> | Map<string, number>
): ConfluenceCalculationResult {
  const activeSet = activeCoreIds instanceof Set
    ? (activeCoreIds as ReadonlySet<string>)
    : new Set(activeCoreIds as readonly string[]);

  const resultMap = new Map<CoreId, CoreResultDTO>();
  for (const result of results) {
    if (activeSet.has(result.coreId)) {
      resultMap.set(result.coreId, result);
    }
  }

  const breakdown: Record<string, ConfluenceBreakdownItem> = {};
  const evaluatedCoreIds: CoreId[] = [];
  let totalWeightedScore = 0;
  let totalWeight = 0;
  let passCount = 0;

  for (const [coreId, result] of resultMap.entries()) {
    let weight = 1.0;
    if (weights) {
      if (weights instanceof Map) {
        if (weights.has(coreId)) {
          weight = weights.get(coreId)!;
        }
      } else if (Object.prototype.hasOwnProperty.call(weights, coreId)) {
        weight = weights[coreId]!;
      }
    } else {
      const plugin = coreRegistry.get(coreId);
      if (plugin?.defaultWeight !== undefined) {
        weight = plugin.defaultWeight;
      }
    }

    if (weight < 0) {
      weight = 0;
    }

    const score = Math.max(0, Math.min(1, result.score));
    const weightedScore = score * weight;

    totalWeightedScore += weightedScore;
    totalWeight += weight;
    evaluatedCoreIds.push(coreId);

    if (result.status === 'PASS') {
      passCount++;
    }

    breakdown[coreId] = {
      score,
      weight,
      weightedScore,
      status: result.status,
      signal: result.signal,
    };
  }

  const activeCount = evaluatedCoreIds.length;
  const score = totalWeight > 0 ? totalWeightedScore / totalWeight : 0;
  const confluencePct = Math.round(score * 10000) / 100;

  return {
    confluencePct,
    score,
    activeCount,
    passCount,
    evaluatedCoreIds,
    breakdown,
  };
}
