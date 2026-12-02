import type { CoreId, CoreResultDTO, CoreSignal, CoreStatus, CoreStrategy } from '@sixseven/contracts';

/** Orden canónico de los siete cores analíticos (Plan Maestro). */
export const CORE_IDS: readonly CoreId[] = [
  'ESTRATEGIA_PROPIA',
  'TECNICO',
  'INDICADORES',
  'FUNDAMENTAL',
  'INSTITUCIONAL',
  'NOTICIAS',
  'MONTE_CARLO',
  'IA',
];

export const CORE_LABELS: Readonly<Record<CoreId, string>> = {
  ESTRATEGIA_PROPIA: 'Estrategia propia',
  TECNICO: 'Soportes y resistencias',
  INDICADORES: 'Indicadores técnicos',
  FUNDAMENTAL: 'Fundamental',
  INSTITUCIONAL: 'Flujo institucional',
  NOTICIAS: 'Noticias y earnings',
  MONTE_CARLO: 'Monte Carlo (PoP)',
  IA: 'Inteligencia Artificial (Gemini)',
};

/** Evidencia que marca un resultado calculado con umbrales modificados por el usuario ([UMB-ED-08]). */
export const USER_MODIFIED_METRIC = 'POLICY.userModified';

/** Tolerancia máxima entre los `asOf` de los resultados que se combinan (segundos). */
export const MAX_ASOF_SKEW_SECONDS = 300;

/** Máximo peso configurable en la UI. */
export const MAX_CORE_WEIGHT = 5;

export type ConfluenceState = 'EVALUABLE' | 'NO_EVALUABLE';

export type NeutralizationReason = 'UNAVAILABLE' | 'DEGRADED_NO_INFORMATION' | 'STALE_CONFIG';

export interface ConfluenceRow {
  coreId: CoreId;
  status: CoreStatus;
  signal: CoreSignal;
  score: number;
  requestedWeight: number;
  /** Peso con el que participa realmente (0 si el core está neutralizado). */
  effectiveWeight: number;
  neutralized: boolean;
  neutralizationReason?: NeutralizationReason;
}

export interface ConfluenceSummary {
  state: ConfluenceState;
  /** `null` cuando el estado es NO_EVALUABLE: el 0 no se interpreta como evaluación desfavorable. */
  confluencePct: number | null;
  /** Cores habilitados por el usuario con resultado presente. */
  enabledCount: number;
  /** Cores habilitados con información suficiente y peso efectivo > 0. */
  evaluableCount: number;
  /** Cores habilitados sin datos suficientes (neutralizados). */
  neutralizedCount: number;
  /** Cores evaluables con status PASS. */
  favorableCount: number;
  label: string;
  /** Hay información incompleta (badge ámbar). */
  incomplete: boolean;
  rows: ConfluenceRow[];
}

export interface ConfluenceExpectation {
  symbol: string;
  strategy: CoreStrategy;
  /** Si se indica, todos los `asOf` deben estar a ≤ MAX_ASOF_SKEW_SECONDS de este instante. */
  asOf?: string;
}

export type ConfluenceWeights = Partial<Record<CoreId, number>>;

export type ConfluenceInput = readonly CoreResultDTO[];

export class ConfluenceCoherenceError extends Error {
  readonly code: 'SYMBOL_MISMATCH' | 'STRATEGY_MISMATCH' | 'ASOF_INCONSISTENT' | 'DUPLICATE_CORE';

  constructor(code: ConfluenceCoherenceError['code'], message: string) {
    super(message);
    this.name = 'ConfluenceCoherenceError';
    this.code = code;
  }
}
