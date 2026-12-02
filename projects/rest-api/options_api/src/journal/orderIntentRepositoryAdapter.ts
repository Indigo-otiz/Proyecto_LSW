// Adaptador del repositorio de órdenes sobre `OrderJournalPort` (grupo F, OJP-15).
// Contrato CAS acordado con D: la revisión y el estado previos los aporta la VISTA que el propio servicio leyó; el adaptador no relee
// una revisión fresca ni conserva ninguna (sin mapas ni cachés) y el `updateStatus` heredado falla cerrado en modo aislado.
// Un adaptador es ligero y se construye por petición: su alcance sale del principal verificado.
import type { BrokerOrderIntent, OrderIntentStatus } from '@sixseven/contracts';
import type { F2AOrderIntentRepositoryPort } from '../repositories/f2a/ports.js';
import { JournalError } from './errors.js';
import { MAX_UNRESOLVED, assertDurablePort, assertScope, isTerminalStatus } from './common.js';
import type { OrderJournalRouter, VerifiedPrincipal } from './orderJournalRouter.js';
import type { JournalRecord, JournalScope, OrderJournalPort, TransitionPatch, TransitionPrecondition } from './types.js';

/** Intención más su revisión persistida. La revisión es INTERNA: no debe salir hacia el cliente (la proyección es de D). */
export type JournalIntentView = BrokerOrderIntent & { readonly revision: number };

export interface JournalOrderIntentRepository extends F2AOrderIntentRepositoryPort {
  create(intent: BrokerOrderIntent): Promise<JournalIntentView>;
  findByClientOrderId(clientOrderId: string): Promise<JournalIntentView | null>;
  findIntentById(id: string): Promise<JournalIntentView | null>;
  listByAccount(accountId: string): Promise<JournalIntentView[]>;
  /** Intenciones no terminales (recuperación, 4.5 de D): solo entrega; no bloquea, no reenvía ni modifica. */
  listUnresolved(accountId?: string): Promise<JournalIntentView[]>;
  /** Aplica la transición solo si coinciden la revisión y el estado previo de la vista que el llamador leyó. */
  updateStatusIf(id: string, status: OrderIntentStatus, updates: Partial<BrokerOrderIntent>, precondition: TransitionPrecondition): Promise<JournalIntentView>;
}

export interface JournalOrderIntentRepositoryOptions {
  port: OrderJournalPort;
  scope: JournalScope;
  /** Por omisión se exige un puerto durable (OJP-09); solo las pruebas lo desactivan. */
  requireDurable?: boolean;
}

const PATCH_KEYS = ['brokerOrderId', 'filledQuantity', 'filledAvgPriceCents', 'lastErrorMessage'] as const;
const PAGE = 200;

const toView = (r: JournalRecord): JournalIntentView => ({ ...r.intent, revision: r.revision });

/** Solo los cuatro campos mutables; un valor `undefined` equivale a no enviarlo y cualquier otra clave es un error de contrato. */
function toPatch(updates: Partial<BrokerOrderIntent> | undefined): TransitionPatch {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(updates ?? {})) {
    if (v === undefined) continue;
    if (!(PATCH_KEYS as readonly string[]).includes(k)) throw new JournalError('JOURNAL_CONTRACT', 'campo no modificable en una transición');
    patch[k] = v;
  }
  return patch as TransitionPatch;
}

export function createJournalOrderIntentRepository(opts: JournalOrderIntentRepositoryOptions): JournalOrderIntentRepository {
  const { port, scope } = opts;
  if (opts.requireDurable !== false) assertDurablePort(port);
  assertScope(port, scope);

  return {
    async create(intent) {
      // Un duplicado idéntico del mismo dueño devuelve la vista existente; otro dueño recibe un conflicto opaco (lo decide el puerto).
      return toView((await port.append(scope, intent)).record);
    },
    async findByClientOrderId(clientOrderId) {
      const r = await port.getByClientOrderId(scope, clientOrderId);
      return r ? toView(r) : null;
    },
    async findIntentById(id) {
      const r = await port.getById(scope, id);
      return r ? toView(r) : null;
    },
    async listByAccount(accountId) {
      const out: JournalIntentView[] = [];
      let cursor: string | undefined;
      do {
        const page = await port.listByAccount(scope, accountId, { limit: PAGE, cursor });
        for (const r of page.items) out.push(toView(r));
        if (out.length > MAX_UNRESOLVED * 5) throw new JournalError('JOURNAL_CONTRACT', 'demasiadas intenciones en la cuenta');
        cursor = page.next;
      } while (cursor !== undefined);
      return out;
    },
    async listUnresolved(accountId) {
      return (await port.listUnresolved(scope, accountId)).map(toView);
    },
    async updateStatusIf(id, status, updates, precondition) {
      // El estado previo esperado es el persistido (el CAS lo comprueba): si es terminal, no hay transición posible.
      if (precondition && isTerminalStatus(precondition.expectedStatus)) throw new JournalError('JOURNAL_CONTRACT', 'un estado terminal no admite transiciones');
      const record = await port.transition(scope, id, precondition, { status, patch: toPatch(updates) });
      return toView(record);
    },
    async updateStatus() {
      // Sin precondición no hay forma segura de aplicar la transición: nunca se usa una revisión fresca como sustituta.
      throw new JournalError('JOURNAL_CONTRACT', 'precondición ausente: use updateStatusIf');
    },
  };
}

/** Receta de D: del principal verificado al repositorio ligado al almacén y al dueño de la sesión, o un fallo cerrado clasificado. */
export async function resolveOrderIntentRepository(
  router: OrderJournalRouter,
  principal: VerifiedPrincipal,
  opts?: { requestedDatastore?: string | null | undefined },
): Promise<{ repository: JournalOrderIntentRepository; scope: JournalScope }> {
  const { port, scope } = await router.portFor(principal, opts);
  return { repository: createJournalOrderIntentRepository({ port, scope, requireDurable: !router.allowNonDurable }), scope };
}
