// Router del journal (OJP-01/02/03/14): una petición obtiene exactamente un puerto, según el principal VERIFICADO por D.
// Sin respaldo en el otro almacén ni en memoria; el modo se lee una vez y no cambia en ejecución.
import type { OrderIntentStatus, BrokerOrderIntent } from '@sixseven/contracts';
import { isJournalError, JournalError } from './errors.js';
import { DATASTORES } from './types.js';
import type { Datastore, JournalPage, JournalPageRequest, JournalReadiness, JournalRecord, JournalScope, OrderJournalPort, TransitionPatch, TransitionPrecondition } from './types.js';

export type JournalMode = 'inactive' | 'isolated' | 'invalid';

/** Valor indicativo de la variable de despliegue que activa el modo aislado. */
export const ORDER_JOURNAL_MODE_ENV = 'ORDER_JOURNAL_MODE';
export const DEFAULT_READY_TTL_MS = 30_000;

/** Ausente o `legacy` → inactivo; `isolated` → activo; cualquier otro valor es un error de configuración. */
export function parseJournalMode(raw: string | undefined): JournalMode {
  if (raw === undefined || raw === 'legacy') return 'inactive';
  return raw === 'isolated' ? 'isolated' : 'invalid';
}

/** Principal ya verificado por el frente D (token `v2`); C lo consume, no lo emite. */
export interface VerifiedPrincipal { email: string; datastore: Datastore; sid: string }

export interface OrderJournalRouterOptions {
  mode: string | undefined;
  ports: Partial<Record<Datastore, OrderJournalPort>>;
  now?: () => number;
  readyTtlMs?: number;
  /** Solo para pruebas: admite puertos no durables (OJP-09). */
  allowNonDurable?: boolean;
}

export interface RoutedPort { port: OrderJournalPort; scope: JournalScope }

export interface OrderJournalRouter {
  readonly mode: JournalMode;
  /** `true` solo en pruebas explícitas (OJP-09). */
  readonly allowNonDurable: boolean;
  portFor(principal: VerifiedPrincipal, opts?: { requestedDatastore?: string | null | undefined }): Promise<RoutedPort>;
}

const MEMORY_INVALIDATING: ReadonlySet<string> = new Set(['JOURNAL_UNAVAILABLE', 'JOURNAL_CONTRACT', 'JOURNAL_NOT_READY']);

class GuardedPort implements OrderJournalPort {
  constructor(private readonly inner: OrderJournalPort, private readonly onFailure: () => void) {}
  get datastore(): Datastore { return this.inner.datastore; }
  get durable(): boolean { return this.inner.durable; }
  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); } catch (e) {
      if (!isJournalError(e)) { this.onFailure(); throw new JournalError('JOURNAL_UNAVAILABLE'); } // OJP-11: nunca se propaga texto ajeno al contrato
      if (MEMORY_INVALIDATING.has(e.code)) this.onFailure();
      throw e;
    }
  }
  /** S-3: un ready() no listo o con error invalida la memoria positiva; un error ajeno al contrato no se propaga. */
  async ready(): Promise<JournalReadiness> {
    try {
      const r = await this.inner.ready();
      if (!r.ok) this.onFailure();
      return r;
    } catch {
      this.onFailure();
      return { ok: false, missing: [], reason: 'UNAVAILABLE' };
    }
  }
  append(scope: JournalScope, intent: BrokerOrderIntent) { return this.guard(() => this.inner.append(scope, intent)); }
  transition(scope: JournalScope, id: string, pre: TransitionPrecondition, next: { status: OrderIntentStatus; patch?: TransitionPatch }): Promise<JournalRecord> { return this.guard(() => this.inner.transition(scope, id, pre, next)); }
  getById(scope: JournalScope, id: string) { return this.guard(() => this.inner.getById(scope, id)); }
  getByClientOrderId(scope: JournalScope, clientOrderId: string) { return this.guard(() => this.inner.getByClientOrderId(scope, clientOrderId)); }
  listByAccount(scope: JournalScope, accountId: string, page?: JournalPageRequest): Promise<JournalPage> { return this.guard(() => this.inner.listByAccount(scope, accountId, page)); }
  listUnresolved(scope: JournalScope, accountId?: string) { return this.guard(() => this.inner.listUnresolved(scope, accountId)); }
}

export function createOrderJournalRouter(opts: OrderJournalRouterOptions): OrderJournalRouter {
  const mode = parseJournalMode(opts.mode);
  const now = opts.now ?? Date.now;
  const ttl = opts.readyTtlMs ?? DEFAULT_READY_TTL_MS;
  const okAt = new Map<Datastore, number>(); // solo resultados positivos; el negativo nunca se memoriza
  const guarded = new Map<Datastore, GuardedPort>();

  const guardedFor = (ds: Datastore, port: OrderJournalPort): GuardedPort => {
    let g = guarded.get(ds);
    if (!g || (g as unknown as { inner: OrderJournalPort }).inner !== port) { g = new GuardedPort(port, () => okAt.delete(ds)); guarded.set(ds, g); }
    return g;
  };

  async function portFor(principal: VerifiedPrincipal, o?: { requestedDatastore?: string | null | undefined }): Promise<RoutedPort> {
    if (mode !== 'isolated') throw new JournalError('JOURNAL_NOT_READY', mode === 'invalid' ? 'configuración del modo inválida' : 'modo aislado inactivo');
    if (!principal || typeof principal.email !== 'string' || principal.email.length === 0) throw new JournalError('JOURNAL_CONTRACT', 'principal sin dueño');
    if (!DATASTORES.includes(principal.datastore as Datastore)) throw new JournalError('JOURNAL_CONTRACT', 'principal sin almacén válido');
    if (typeof principal.sid !== 'string' || principal.sid.length === 0) throw new JournalError('JOURNAL_CONTRACT', 'principal sin sesión');
    const requested = o?.requestedDatastore;
    if (requested !== undefined && requested !== null && requested !== '' && requested !== principal.datastore) throw new JournalError('JOURNAL_CONTRACT', 'el encabezado no es autoridad del almacén');

    const ds = principal.datastore;
    const port = opts.ports[ds];
    if (!port || port.datastore !== ds) throw new JournalError('JOURNAL_NOT_READY', 'sin puerto para el almacén de la sesión');
    if (!port.durable && !opts.allowNonDurable) throw new JournalError('JOURNAL_NOT_READY', 'puerto no durable');

    const at = okAt.get(ds);
    if (at === undefined || now() - at >= ttl) {
      let r: JournalReadiness;
      try { r = await port.ready(); } catch { throw new JournalError('JOURNAL_UNAVAILABLE'); }
      if (!r.ok) throw new JournalError(r.reason === 'UNAVAILABLE' ? 'JOURNAL_UNAVAILABLE' : 'JOURNAL_NOT_READY');
      okAt.set(ds, now());
    }
    return { port: guardedFor(ds, port), scope: { datastore: ds, ownerRef: principal.email, sid: principal.sid } };
  }

  return { mode, allowNonDurable: opts.allowNonDurable === true, portFor };
}
