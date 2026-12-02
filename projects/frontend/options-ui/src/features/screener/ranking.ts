import type { CoreId } from '@sixseven/contracts';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { CORE_IDS, type ConfluenceSummary, type ConfluenceWeights } from '../confluence/confluenceTypes';
import { CORES_REQUIRING_OPTION, selectionRequiresOption } from './scanEngine';
import type { Opportunity, ScreenerFilters, SortKey } from './screenerTypes';

// Ranking de empresas con cores seleccionables. UN solo motor: `computeConfluence` (el mismo del análisis detallado).
// Reglas de significado (compartidas por el Modo 1 y el Modo 2):
//  - Core DESACTIVADO por el usuario: no participa y no se cuenta (ni favorable ni «sin datos»).
//  - Core ACTIVADO sin dato suficiente (UNAVAILABLE / DEGRADED sin información): peso efectivo 0; se cuenta como «sin datos».
//  - Core ACTIVADO sin resultado alguno (no se evaluó en este escaneo, p. ej. Monte Carlo en un no finalista o un core
//    activado después del escaneo): «pendiente». No es lo mismo que UNAVAILABLE y NO participa.
//  - Sin ningún core evaluable → NO_EVALUABLE (nunca un 0 %); queda fuera del ranking.
//  - La confluencia NO es la PoP: la PoP solo existe con Monte Carlo y se muestra aparte.

export interface CoreSelection {
  enabled: readonly CoreId[];
  weights: ConfluenceWeights;
}

export const DEFAULT_SELECTION: CoreSelection = Object.freeze({ enabled: [...CORE_IDS], weights: {} });

/** `COMPLETE`: todos los cores activados tienen resultado. `PRELIMINARY`: faltan cores activados (p. ej. Monte Carlo). */
export type EvaluationStage = 'COMPLETE' | 'PRELIMINARY';

export interface RankedRow {
  opportunity: Opportunity;
  summary: ConfluenceSummary;
  stage: EvaluationStage;
  /** Cores activados sin resultado en este escaneo. */
  pendingCores: CoreId[];
  /** Menos de la mitad de los cores activados aportan dato: se ordena después de las filas con cobertura adecuada. */
  lowCoverage: boolean;
}

export interface RankingResult {
  /** Filas con confluencia evaluable, en el orden de la tabla (ya filtradas, sin recortar a Top N). */
  ranked: RankedRow[];
  /** Filas sin ningún core evaluable: se listan aparte, nunca con puntuación. */
  notEvaluable: RankedRow[];
  /** Cores activados que ninguna fila ha evaluado todavía (requieren un nuevo escaneo). */
  pendingCores: CoreId[];
}

const sortValue: Record<SortKey, (r: RankedRow) => number | null> = {
  confluence: (r) => r.summary.confluencePct,
  premium: (r) => r.opportunity.premiumNetUSD,
  roc: (r) => r.opportunity.rocAnnualizedPct,
  pop: (r) => r.opportunity.popPct,
  favorable: (r) => (r.summary.evaluableCount > 0 ? r.summary.favorableCount / r.summary.evaluableCount : null),
  iv: (r) => r.opportunity.iv,
  dte: (r) => r.opportunity.dte,
};

/** Confluencia de una oportunidad con la selección vigente (recalculada, no la guardada en el escaneo). */
export function summarize(o: Opportunity, selection: CoreSelection): ConfluenceSummary {
  return computeConfluence(o.results, selection.enabled, selection.weights, { symbol: o.symbol, strategy: o.strategy, asOf: o.asOf });
}

export function pendingCoresOf(o: Opportunity, selection: CoreSelection): CoreId[] {
  const have = new Set(o.results.map((r) => r.coreId));
  return selection.enabled.filter((id) => !have.has(id));
}

/**
 * Ordena por el criterio elegido (desc; nulos al final; desempate por confluencia y símbolo). Comparación justa entre
 * candidatos evaluados con distinta profundidad: primero las filas COMPLETE con cobertura adecuada, luego COMPLETE con
 * baja cobertura, luego las PRELIMINARY; nunca se intercalan una confluencia con Monte Carlo y otra sin él.
 */
export function rankOpportunities(list: readonly Opportunity[], selection: CoreSelection, sortKey: SortKey, filters: ScreenerFilters): RankingResult {
  const requiresOption = selectionRequiresOption(selection.enabled, filters.strategy);
  const rows: RankedRow[] = list
    .filter((o) => {
      if (o.strategy !== filters.strategy) return false;
      // W-1: Si los cores activos no requieren opción, ningún activo se descarta por RoC contractual
      if (!requiresOption) return true;
      // S-3: Si requiere opción pero no hay contrato, se conserva en rows para reflejarlo en notEvaluable
      if (o.contract === null) return true;
      if (filters.minAnnualizedPct > 0) {
        if (o.rocAnnualizedPct === null || o.rocAnnualizedPct < filters.minAnnualizedPct) return false;
      }
      return true;
    })
    .map((opportunity) => {
      const summary = summarize(opportunity, selection);
      const pendingCores = pendingCoresOf(opportunity, selection);
      return {
        opportunity, summary, pendingCores,
        stage: pendingCores.length === 0 ? 'COMPLETE' : 'PRELIMINARY',
        lowCoverage: summary.state === 'EVALUABLE' && summary.evaluableCount * 2 < Math.max(1, selection.enabled.length),
      } satisfies RankedRow;
    });

  const notEvaluable = rows.filter((r) => r.summary.state === 'NO_EVALUABLE');
  const evaluable = rows.filter((r) => r.summary.state === 'EVALUABLE'
    && (r.summary.confluencePct ?? 0) >= filters.minConfluencePct);
  const tier = (r: RankedRow) => (r.stage === 'PRELIMINARY' ? 2 : r.lowCoverage ? 1 : 0);
  const keys: SortKey[] = [sortKey, 'confluence', 'roc'].filter((k, i, a) => a.indexOf(k) === i) as SortKey[];
  const ranked = [...evaluable].sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b);
    for (const key of keys) {
      const av = sortValue[key](a), bv = sortValue[key](b);
      if (av === bv) continue;
      if (av === null) return 1;
      if (bv === null) return -1;
      return bv - av;
    }
    return a.opportunity.symbol.localeCompare(b.opportunity.symbol);
  });
  const stillPending = selection.enabled.filter((id) => rows.length > 0 && rows.every((r) => r.pendingCores.includes(id)));
  return { ranked, notEvaluable, pendingCores: stillPending };
}

export type TopN = 5 | 10;
export const TOP_N_OPTIONS: readonly TopN[] = [5, 10];

export const sameSelection = (a: CoreSelection, b: CoreSelection): boolean =>
  a.enabled.length === b.enabled.length && a.enabled.every((id) => b.enabled.includes(id))
  && CORE_IDS.every((id) => (a.weights[id] ?? 1) === (b.weights[id] ?? 1));
