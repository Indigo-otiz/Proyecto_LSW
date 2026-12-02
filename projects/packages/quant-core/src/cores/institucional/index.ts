import type { CorePlugin } from '../types.js';
import { evaluateInstitucional, INSTITUCIONAL_VERSION } from './evaluator.js';

// Registration belongs to the integrator. Importing this module has no side effects.
export const institucionalCore = Object.freeze({
  id: 'INSTITUCIONAL',
  name: 'Flujo Institucional de Opciones',
  version: INSTITUCIONAL_VERSION,
  evaluate: evaluateInstitucional,
} satisfies CorePlugin);

export { evaluateInstitucional };
export { InstitutionalInputError, validateInstitutionalPolicy } from './input.js';
