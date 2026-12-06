import type { CorePlugin } from '../types.js';
import { evaluateStrategyPropia, STRATEGY_PROPIA_VERSION } from './evaluator.js';

// Registration belongs to the integrator. Importing this module has no side effects.
export const strategyPropiaCore = Object.freeze({
  id: 'ESTRATEGIA_PROPIA',
  name: 'Estrategia propia CC/CSP',
  version: STRATEGY_PROPIA_VERSION,
  defaultWeight: 1,
  evaluate: evaluateStrategyPropia,
} satisfies CorePlugin);

export { evaluateStrategyPropia };
export { STRATEGY_PROPIA_DEFAULT_BANDS } from './input.js';
