import type { CorePlugin } from '../types.js';
import { evaluateMonteCarlo, MONTE_CARLO_VERSION } from './evaluator.js';

/** Declarative local plugin: importing it has no registry side effects. */
export const monteCarloPlugin: CorePlugin = {
  id: 'MONTE_CARLO', name: 'Monte Carlo y probabilidad de beneficio',
  version: MONTE_CARLO_VERSION, evaluate: evaluateMonteCarlo,
};
