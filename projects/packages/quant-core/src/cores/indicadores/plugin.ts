import type { CorePlugin } from '../types.js';
import { evaluateIndicadores, INDICADORES_VERSION } from './evaluator.js';

/** Plugin local: su registro corresponde al integrador, nunca ocurre al importarlo. */
export const indicadoresPlugin: CorePlugin = {
  id: 'INDICADORES',
  name: 'Indicadores técnicos',
  version: INDICADORES_VERSION,
  evaluate: evaluateIndicadores,
};
