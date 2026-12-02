import type { CorePlugin } from '../types.js';
import { evaluateTechnical, TECHNICAL_VERSION } from './evaluator.js';

/** Registration is explicit and belongs to the integrator, never to import time. */
export const technicalCore = Object.freeze({
  id: 'TECNICO', name: 'Soportes y resistencias CC/CSP', version: TECHNICAL_VERSION,
  defaultWeight: 1, evaluate: evaluateTechnical,
} satisfies CorePlugin);
export { analyzeTechnical, evaluateTechnical, TECHNICAL_VERSION } from './evaluator.js';
export type { TechnicalAnalysis } from './evaluator.js';
export { TechnicalInputError } from './input.js';
export type { TechnicalPolicy, ClosedBar } from './input.js';
export type { TechnicalLevel } from './levels.js';
