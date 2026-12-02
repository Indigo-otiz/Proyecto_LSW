import type {
  CoreId,
  CoreResultDTO,
  CoreEvaluationContext,
  CoreStrategy,
} from '@sixseven/contracts';

export interface CorePluginMetadata {
  readonly id: CoreId;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly defaultWeight: number;
  readonly supportedStrategies: readonly CoreStrategy[];
  readonly authoritativeSources: readonly string[];
}

export interface CorePlugin<TContext extends CoreEvaluationContext = CoreEvaluationContext> {
  readonly id: CoreId;
  readonly name: string;
  readonly version: string;
  readonly metadata?: CorePluginMetadata;
  readonly defaultWeight?: number;
  evaluate(context: TContext): Promise<CoreResultDTO> | CoreResultDTO;
}

export interface ConfluenceBreakdownItem {
  score: number;
  weight: number;
  weightedScore: number;
  status: string;
  signal: string;
}

export interface ConfluenceCalculationResult {
  confluencePct: number;
  score: number;
  activeCount: number;
  passCount: number;
  evaluatedCoreIds: CoreId[];
  breakdown: Record<string, ConfluenceBreakdownItem>;
}
