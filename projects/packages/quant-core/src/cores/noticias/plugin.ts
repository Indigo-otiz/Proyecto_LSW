import type { CorePlugin } from '../types.js';
import { evaluateNoticias, NOTICIAS_VERSION } from './evaluator.js';

/** Plugin local: su registro corresponde al integrador, nunca ocurre al importarlo. */
export const noticiasPlugin: CorePlugin = {
  id: 'NOTICIAS',
  name: 'Noticias y sentimiento',
  version: NOTICIAS_VERSION,
  evaluate: evaluateNoticias,
};
