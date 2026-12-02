// Router del libro: una petición obtiene exactamente un puerto, según el principal VERIFICADO por D. INDEPENDIENTE del router del
// journal (decisión del responsable: sin refactor cruzado). La selección y la guarda se DUPLICAN de forma pequeña y acotada
// (`journal/orderJournalRouter.ts`); aquí solo cambian los métodos del puerto. No lee el entorno ni escribe al construirse.
import { JournalError, isJournalError } from '../journal/errors.js';
import { DATASTORES } from '../journal/types.js';
import { DEFAULT_READY_TTL_MS, parseJournalMode } from '../journal/orderJournalRouter.js';
import type { JournalMode, VerifiedPrincipal } from '../journal/orderJournalRouter.js';
import type { Datastore, ExpectedPrev, FillObservation, FillPage, FillListOptions, FillRecord, FillPort, JournalReadiness, JournalScope, MarkOutcome, RecordOutcome } from './types.js';

export interface FillRouterOptions {
  /** Cadena del modo que inyecta D (`isolated` activa; ausente o `legacy` inactivo; otro valor, error de configuración). */
  mode: string | undefined;
  ports: Partial<Record<Datastore, FillPort>>;
  now?: () => number;
  readyTtlMs?: number;
  /** Solo para pruebas: admite puertos no durables. */
  allowNonDurable?: boolean;
}
export interface RoutedFill { port: FillPort; scope: JournalScope }
export interface FillRouter {
  readonly mode: JournalMode;
  readonly allowNonDurable: boolean;
  portFor(principal: VerifiedPrincipal, opts?: { requestedDatastore?: string | null | undefined }): Promise<RoutedFill>;
}

class GuardedFill implements FillPort {
  constructor(private readonly inner: FillPort, private readonly onFailure: () => void) {}
  get datastore(): Datastore { return this.inner.datastore; }
  get durable(): boolean { return this.inner.durable; }
  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); } catch (e) {
      if (!isJournalError(e)) { this.onFailure(); throw new JournalError('JOURNAL_UNAVAILABLE'); } // nunca se propaga texto ajeno al contrato
      if (e.code !== 'JOURNAL_CONFLICT') this.onFailure();
      throw e;
    }
  }
  async ready(): Promise<JournalReadiness> {
    try { const r = await this.inner.ready(); if (!r.ok) this.onFailure(); return r; } catch { this.onFailure(); return { ok: false, missing: [], reason: 'UNAVAILABLE' }; }
  }
  recordFill(s: JournalScope, i: FillObservation, p: ExpectedPrev): Promise<RecordOutcome> { return this.guard(() => this.inner.recordFill(s,i,p)); }
  readLastFill(s: JournalScope, a: string, b: string, o: string): Promise<FillRecord | null> { return this.guard(() => this.inner.readLastFill(s,a,b,o)); }
  getById(s: JournalScope, id: string): Promise<FillRecord | null> { return this.guard(() => this.inner.getById(s,id)); }
  markApplied(s: JournalScope, id: string, r: number): Promise<MarkOutcome> { return this.guard(() => this.inner.markApplied(s,id,r)); }
  listUnapplied(s: JournalScope, a: string, o?: FillListOptions): Promise<FillPage> { return this.guard(() => this.inner.listUnapplied(s,a,o)); }
}

export function createFillRouter(opts: FillRouterOptions): FillRouter {
  const mode = parseJournalMode(opts.mode);
  const now = opts.now ?? Date.now;
  const ttl = opts.readyTtlMs ?? DEFAULT_READY_TTL_MS;
  const okAt = new Map<Datastore, number>(); // solo resultados positivos; el negativo nunca se memoriza
  const guarded = new Map<Datastore, { inner: FillPort; guard: GuardedFill }>();

  const guardedFor = (ds: Datastore, port: FillPort): GuardedFill => {
    const g = guarded.get(ds);
    if (g && g.inner === port) return g.guard;
    const guard = new GuardedFill(port, () => okAt.delete(ds));
    guarded.set(ds, { inner: port, guard });
    return guard;
  };

  async function portFor(principal: VerifiedPrincipal, o?: { requestedDatastore?: string | null | undefined }): Promise<RoutedFill> {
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
