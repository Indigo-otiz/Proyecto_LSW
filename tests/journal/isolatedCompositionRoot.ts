// Raíz de composición DE PRUEBAS del camino aislado (propiedad de C, tarea 4.1). Reúne solo lo que el journal ofrece:
// router, puertos y el adaptador al repositorio. No importa el gestor heredado, bootstrapV2 ni los servicios de D.
import { createOrderJournalRouter, resolveOrderIntentRepository } from '../../projects/rest-api/options_api/src/journal/index.js';
import type { OrderJournalPort, VerifiedPrincipal, Datastore } from '../../projects/rest-api/options_api/src/journal/index.js';

export interface IsolatedTestRootOptions {
  /** Valor de `ORDER_JOURNAL_MODE`; en producción lo lee D con el cargador de entorno. */
  mode: string | undefined;
  ports: Partial<Record<Datastore, OrderJournalPort>>;
  allowNonDurable?: boolean;
}

export function createIsolatedTestRoot(opts: IsolatedTestRootOptions) {
  const router = createOrderJournalRouter({ mode: opts.mode, ports: opts.ports, ...(opts.allowNonDurable === undefined ? {} : { allowNonDurable: opts.allowNonDurable }) });
  return {
    router,
    repositoryFor: (principal: VerifiedPrincipal, o?: { requestedDatastore?: string | null | undefined }) => resolveOrderIntentRepository(router, principal, o),
  };
}
