import { calculateConfluenceScore } from '@sixseven/quant-core/cores';
import type { CoreId, CoreResultDTO } from '@sixseven/contracts';
import {
  CORE_IDS,
  ConfluenceCoherenceError,
  MAX_ASOF_SKEW_SECONDS,
  MAX_CORE_WEIGHT,
  type ConfluenceExpectation,
  type ConfluenceRow,
  type ConfluenceSummary,
  type ConfluenceWeights,
  type NeutralizationReason,
} from './confluenceTypes';

/**
 * Valida que los resultados describan el mismo activo, la misma estrategia y un `asOf` coherente.
 * Una entrada incoherente se rechaza: combinarla produciría una confluencia sin significado.
 */
export function assertCoherentResults(results: readonly CoreResultDTO[], expected?: ConfluenceExpectation): void {
  const seen = new Set<CoreId>();
  for (const r of results) {
    if (seen.has(r.coreId)) {
      throw new ConfluenceCoherenceError('DUPLICATE_CORE', `Resultado duplicado para el core ${r.coreId}.`);
    }
    seen.add(r.coreId);
  }
  const symbol = (expected?.symbol ?? results[0]?.symbol)?.toUpperCase();
  const strategy = expected?.strategy ?? results[0]?.strategy;
  for (const r of results) {
    if (r.symbol.toUpperCase() !== symbol) {
      throw new ConfluenceCoherenceError('SYMBOL_MISMATCH', `El core ${r.coreId} evaluó ${r.symbol} y no ${symbol}.`);
    }
    if (r.strategy !== strategy) {
      throw new ConfluenceCoherenceError('STRATEGY_MISMATCH', `El core ${r.coreId} evaluó ${r.strategy} y no ${strategy}.`);
    }
  }
  const reference = expected?.asOf !== undefined ? Date.parse(expected.asOf) : undefined;
  const instants = results.map((r) => Date.parse(r.asOf));
  if (reference !== undefined) {
    if (instants.some((t) => Math.abs(t - reference) / 1000 > MAX_ASOF_SKEW_SECONDS)) {
      throw new ConfluenceCoherenceError('ASOF_INCONSISTENT', `Algún resultado se aleja más de ${MAX_ASOF_SKEW_SECONDS} s del corte esperado.`);
    }
  } else if (instants.length > 1 && (Math.max(...instants) - Math.min(...instants)) / 1000 > MAX_ASOF_SKEW_SECONDS) {
    throw new ConfluenceCoherenceError('ASOF_INCONSISTENT', `Los resultados difieren en más de ${MAX_ASOF_SKEW_SECONDS} s entre sí.`);
  }
}

/**
 * Verifica si la configuración con la que se sintetizó el resultado de IA (AI_APPLIED_CONFIG)
 * coincide exactamente con los cores analíticos activos y las ponderaciones vigentes.
 * Si no coincide, la síntesis está desactualizada (stale) y debe neutralizarse en la confluencia.
 */
export function isIaAppliedConfigMatching(
  result: CoreResultDTO,
  enabled: ReadonlySet<CoreId> | readonly CoreId[],
  weights: ConfluenceWeights = {},
): boolean {
  if (result.coreId !== 'IA') return true;
  const configEv = result.evidence?.find((e) => e.metric === 'AI_APPLIED_CONFIG');
  // C-12: La ausencia de configuración verificable impide considerar vigente una síntesis de IA
  if (!configEv || !configEv.observedValue) return false;
  try {
    const raw = typeof configEv.observedValue === 'string'
      ? JSON.parse(configEv.observedValue)
      : configEv.observedValue;
    if (!raw || typeof raw !== 'object') return false;

    const appliedActive = Array.isArray(raw.activeCoreIds) ? (raw.activeCoreIds as string[]) : [];
    const appliedWeights = (raw.coreWeights && typeof raw.coreWeights === 'object') ? raw.coreWeights : {};

    const enabledSet = enabled instanceof Set ? enabled : new Set(enabled);
    // Cores analíticos activos actualmente (excluyendo IA)
    const currentActiveAnalytical = CORE_IDS.filter((id) => id !== 'IA' && enabledSet.has(id));

    // Si la cantidad de cores analíticos activos difiere, la configuración no coincide
    if (appliedActive.length !== currentActiveAnalytical.length) return false;
    const appliedSet = new Set(appliedActive);
    for (const id of currentActiveAnalytical) {
      if (!appliedSet.has(id)) return false;
    }

    // Comprobar pesos para cada core analítico activo
    for (const id of currentActiveAnalytical) {
      const curW = sanitizeWeight(weights[id]);
      const appW = sanitizeWeight(appliedWeights[id]);
      if (Math.abs(curW - appW) > 0.001) return false;
    }

    return true;
  } catch {
    return false;
  }
}

function neutralization(
  result: CoreResultDTO,
  enabled?: ReadonlySet<CoreId> | readonly CoreId[],
  weights?: ConfluenceWeights,
): NeutralizationReason | undefined {
  if (result.status === 'UNAVAILABLE') return 'UNAVAILABLE';
  // C07 y otros cores informan DEGRADED con confidence 0 y score 0 cuando no hay información: ese 0 no es una evaluación.
  if (result.status === 'DEGRADED' && result.confidence === 0) return 'DEGRADED_NO_INFORMATION';
  // Si el core es IA y su síntesis no coincide con los cores analíticos activos y pesos actuales, se neutraliza por configuración obsoleta
  if (result.coreId === 'IA' && enabled && !isIaAppliedConfigMatching(result, enabled, weights)) {
    return 'STALE_CONFIG';
  }
  return undefined;
}

function sanitizeWeight(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  return Math.min(MAX_CORE_WEIGHT, Math.max(0, raw));
}

/**
 * Confluencia dinámica sobre `calculateConfluenceScore` de Quant Core.
 * - Los cores no habilitados no participan.
 * - Los cores UNAVAILABLE (o DEGRADED sin información) quedan con peso efectivo 0.
 * - Sin peso efectivo total el estado es NO_EVALUABLE (no 0 %).
 * La confluencia NO es PoP: es la media ponderada de scores individuales.
 */
export function computeConfluence(
  results: readonly CoreResultDTO[],
  enabled: ReadonlySet<CoreId> | readonly CoreId[],
  weights: ConfluenceWeights = {},
  expected?: ConfluenceExpectation,
): ConfluenceSummary {
  assertCoherentResults(results, expected);
  const enabledSet = new Set<CoreId>(enabled);
  const present = results.filter((r) => enabledSet.has(r.coreId));

  const rows: ConfluenceRow[] = [];
  const effective: Record<string, number> = {};
  for (const coreId of CORE_IDS) {
    const result = present.find((r) => r.coreId === coreId);
    if (!result) continue;
    const requestedWeight = sanitizeWeight(weights[coreId]);
    const reason = neutralization(result, enabled, weights);
    const effectiveWeight = reason ? 0 : requestedWeight;
    effective[coreId] = effectiveWeight;
    rows.push({
      coreId,
      status: result.status,
      signal: result.signal,
      score: result.score,
      requestedWeight,
      effectiveWeight,
      neutralized: reason !== undefined,
      ...(reason ? { neutralizationReason: reason } : {}),
    });
  }

  const evaluableRows = rows.filter((r) => r.effectiveWeight > 0);
  const neutralizedCount = rows.filter((r) => r.neutralized).length;
  const totalWeight = evaluableRows.reduce((acc, r) => acc + r.effectiveWeight, 0);
  const favorableCount = evaluableRows.filter((r) => r.status === 'PASS').length;

  if (totalWeight <= 0) {
    return {
      state: 'NO_EVALUABLE',
      confluencePct: null,
      enabledCount: rows.length,
      evaluableCount: 0,
      neutralizedCount,
      favorableCount: 0,
      label: 'Sin evaluación cuantitativa disponible',
      incomplete: true,
      rows,
    };
  }

  const calc = calculateConfluenceScore(present, enabledSet, effective);
  const suffix = neutralizedCount > 0 ? ` (${neutralizedCount} ${neutralizedCount === 1 ? 'core sin datos suficientes' : 'cores sin datos suficientes'})` : '';
  return {
    state: 'EVALUABLE',
    confluencePct: calc.confluencePct,
    enabledCount: rows.length,
    evaluableCount: evaluableRows.length,
    neutralizedCount,
    favorableCount,
    label: `${favorableCount} de ${evaluableRows.length} cores evaluables favorables${suffix}`,
    incomplete: neutralizedCount > 0,
    rows,
  };
}
