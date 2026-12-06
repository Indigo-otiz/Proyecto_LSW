// v2-ordenes-paper-desde-modos · D1. Política de opciones DOBLE para las pruebas de la tubería de órdenes con dobles
// (S3, custodia, DS-1, propiedad…). Sustituye, solo en la instancia de la prueba, la lista de brokers habilitados y el
// preflight real: NO modifica `OPTIONS_ENABLED_BROKERS`, que sigue vacía en producción ([BRK-11]). Las pruebas de D1
// (ordenesPaperD1*.test.ts) usan el preflight real con lectores dobles y comprueban la lista vacía.
import type { SupportedBroker } from '@sixseven/contracts';
import type { OptionsOrderPolicy } from '../../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import type { OptionsOrderPreflight } from '../../../projects/rest-api/options_api/src/services/f2a/optionsOrderPreflight.js';

export function pipelineTestOptionsPolicy(brokers: SupportedBroker[] = ['ALPACA', 'WEBULL', 'IBKR']): OptionsOrderPolicy {
  const preflight = {
    check: async () => ({ passed: true, message: 'preflight doble de prueba', checks: [], observedAt: '2026-11-25T00:00:00.000Z' }),
  } as unknown as OptionsOrderPreflight;
  return { enabledBrokers: new Set(brokers), preflight };
}
