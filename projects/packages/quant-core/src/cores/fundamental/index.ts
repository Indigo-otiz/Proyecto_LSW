import type { CorePlugin } from '../types.js';
import { evaluateFundamental, FUNDAMENTAL_VERSION } from './evaluator.js';

// Registration belongs to the integrator. Importing this module has no side effects.
export const fundamentalCore = Object.freeze({
  id: 'FUNDAMENTAL',
  name: 'Salud Financiera Corporativa',
  version: FUNDAMENTAL_VERSION,
  evaluate: evaluateFundamental,
} satisfies CorePlugin);

export { evaluateFundamental };
export { FundamentalInputError, validateFundamentalPolicy } from './input.js';
