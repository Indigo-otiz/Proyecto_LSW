// Journal de MongoDB. Habla solo con su almacén (OJP-01) y no crea colecciones ni índices (OJP-12).
// Usa la colección `orderIntents` de la contribución `diario-ordenes`: índice único `{ clientOrderId: 1 }` (OJP-05).
import type { Db, Document } from 'mongodb';
import type { BrokerOrderIntent, OrderIntentStatus } from '@sixseven/contracts';
import { BrokerOrderIntentSchema } from '@sixseven/contracts';
import { JournalError, isJournalError } from './errors.js';
import { MAX_UNRESOLVED, TERMINAL_STATUSES, assertScope, encodeCursor, requestHashOf, validateIntent, validatePage, validateTransition, withDeadline } from './common.js';
import type { Datastore, JournalPage, JournalPageRequest, JournalReadiness, JournalRecord, JournalScope, OrderJournalPort, TransitionPatch, TransitionPrecondition } from './types.js';

const DEFAULT_COLLECTION = 'orderIntents';
const DUPLICATE_KEY = 11000;

export interface MongoOrderJournalOptions {
  db: Pick<Db, 'collection' | 'listCollections'>;
  collectionName?: string;
  timeoutMs?: number;
  /** Vigencia de la verificación estructural positiva que usan las lecturas y transiciones (30 s por omisión). */
  schemaTtlMs?: number;
  now?: () => number;
}

export class MongoOrderJournal implements OrderJournalPort {
  readonly datastore: Datastore = 'MONGODB';
  readonly durable = true;
  private readonly db: MongoOrderJournalOptions['db'];
  private readonly name: string;
  private readonly timeoutMs: number;
  private readonly schemaTtlMs: number;
  private readonly now: () => number;
  /** Marca de la última verificación ESTRUCTURAL positiva (no es estado de negocio ni una revisión). */
  private verifiedAt: number | undefined;

  constructor(opts: MongoOrderJournalOptions) {
    if (!opts?.db) throw new JournalError('JOURNAL_CONTRACT', 'falta el almacén');
    this.db = opts.db;
    this.name = opts.collectionName ?? DEFAULT_COLLECTION;
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.schemaTtlMs = opts.schemaTtlMs ?? 30_000;
    this.now = opts.now ?? Date.now;
  }

  private col() { return this.db.collection<Document>(this.name); }

  /** Cualquier fallo del controlador que no sea una condición esperada se informa como «no disponible», sin detalle. */
  private async run<T>(op: () => Promise<T>): Promise<T> {
    try { return await op(); } catch (e) {
      if (isJournalError(e)) throw e;
      throw new JournalError('JOURNAL_UNAVAILABLE');
    }
  }

  /**
   * OJP-03/12: sobre una colección ausente `insertOne` la crearía de forma implícita y sin índice único, y una lectura
   * devolvería «sin resultados». Por eso toda operación exige antes la estructura: la escritura la comprueba SIEMPRE
   * (nunca crea objetos) y las lecturas y transiciones aceptan una verificación positiva reciente.
   */
  private async requireSchema(strict: boolean): Promise<void> {
    if (!strict && this.verifiedAt !== undefined && this.now() - this.verifiedAt < this.schemaTtlMs) return;
    let r: JournalReadiness;
    try { r = await withDeadline(this.timeoutMs, () => this.checkSchema()); } catch { this.verifiedAt = undefined; throw new JournalError('JOURNAL_UNAVAILABLE'); }
    if (!r.ok) { this.verifiedAt = undefined; throw new JournalError('JOURNAL_NOT_READY'); }
    this.verifiedAt = this.now();
  }

  /**
   * W-1: si la colección desaparece entre la comprobación y la escritura, el controlador la recrea de forma implícita y sin el
   * índice único. No existe un «insertar sin crear»: el puerto DETECTA la pérdida de estructura tras escribir, no declara éxito,
   * invalida toda verificación previa (cada operación vuelve a comprobar) y NO repara, crea índices ni borra datos. Si la
   * comprobación no puede completarse, la escritura es ambigua: no se da por hecha.
   */
  private async confirmStructureAfterWrite(): Promise<void> {
    let r: JournalReadiness;
    try { r = await withDeadline(this.timeoutMs, () => this.checkSchema()); } catch { this.verifiedAt = undefined; throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable'); }
    if (!r.ok) { this.verifiedAt = undefined; throw new JournalError('JOURNAL_NOT_READY'); }
  }

  private docToRecord(doc: Document): JournalRecord {
    const { _id, revision, requestHash, ...rest } = doc;
    void _id;
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) throw new JournalError('JOURNAL_CONTRACT', 'documento sin revisión');
    const parsed = BrokerOrderIntentSchema.safeParse(rest);
    if (!parsed.success) throw new JournalError('JOURNAL_CONTRACT', 'documento fuera del contrato');
    return { intent: parsed.data, revision: revision as number, requestHash: typeof requestHash === 'string' ? requestHash : '' };
  }

  /** Solo lee y está acotado en TODO su camino (selección de servidor incluida) por `timeoutMs`; si vence, `UNAVAILABLE`. */
  async ready(): Promise<JournalReadiness> {
    try {
      return await withDeadline(this.timeoutMs, () => this.checkSchema());
    } catch {
      return { ok: false, missing: [], reason: 'UNAVAILABLE' };
    }
  }

  private async checkSchema(): Promise<JournalReadiness> {
    const found = await this.db.listCollections({ name: this.name }, { nameOnly: true, maxTimeMS: this.timeoutMs }).toArray();
    if (found.length === 0) return { ok: false, missing: [this.name], reason: 'SCHEMA' };
    const indexes = await this.col().indexes({ maxTimeMS: this.timeoutMs });
    const unique = indexes.some((i) => i.unique === true && !i.partialFilterExpression && Object.entries(i.key ?? {}).length === 1 && (i.key as Record<string, unknown>).clientOrderId === 1);
    return unique ? { ok: true, missing: [] } : { ok: false, missing: [`${this.name}:índice único clientOrderId`], reason: 'SCHEMA' };
  }

  async append(scope: JournalScope, intent: BrokerOrderIntent): Promise<{ record: JournalRecord; existing: boolean }> {
    assertScope(this, scope);
    const valid = validateIntent(scope, intent);
    const hash = requestHashOf(valid);
    await this.requireSchema(true);
    let mayHaveWritten = false; // si pudo haber escrito el propio insertOne (no un duplicado): la estructura debe seguir intacta
    try {
      const r = await this.col().insertOne({ _id: valid.id as never, ...valid, revision: 1, requestHash: hash });
      if (r.acknowledged) {
        await this.confirmStructureAfterWrite();
        return { record: { intent: valid, revision: 1, requestHash: hash }, existing: false };
      }
      mayHaveWritten = true;
    } catch (e) {
      if (isJournalError(e)) throw e; // la comprobación posterior fallida no se confunde con un duplicado
      mayHaveWritten = (e as { code?: number } | null)?.code !== DUPLICATE_KEY; // duplicado o resultado ambiguo: se verifica leyendo
    }
    if (mayHaveWritten) await this.confirmStructureAfterWrite();
    const doc = await this.run(() => this.col().findOne({ clientOrderId: valid.clientOrderId }, { maxTimeMS: this.timeoutMs }));
    if (!doc) throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable');
    if (doc.ownerRef !== scope.ownerRef) throw new JournalError('JOURNAL_CONFLICT');
    const record = this.docToRecord(doc);
    if (record.requestHash !== hash) throw new JournalError('JOURNAL_CONFLICT');
    return { record, existing: true };
  }

  async transition(scope: JournalScope, id: string, precondition: TransitionPrecondition, next: { status: OrderIntentStatus; patch?: TransitionPatch }): Promise<JournalRecord> {
    assertScope(this, scope);
    const t = validateTransition(precondition, next);
    await this.requireSchema(false);
    const set: Document = { ...t.patch, status: t.status, revision: precondition.expectedRevision + 1, updatedAt: new Date().toISOString() };
    const doc = await this.run(() => this.col().findOneAndUpdate(
      { _id: id as never, ownerRef: scope.ownerRef, revision: precondition.expectedRevision, status: precondition.expectedStatus },
      { $set: set },
      { returnDocument: 'after', maxTimeMS: this.timeoutMs },
    ));
    if (doc) return this.docToRecord(doc);
    // Sin coincidencia: un documento propio sin revisión es un fallo de contrato; en otro caso, conflicto opaco.
    const current = await this.run(() => this.col().findOne({ _id: id as never, ownerRef: scope.ownerRef }, { maxTimeMS: this.timeoutMs }));
    if (current && !(Number.isSafeInteger(current.revision) && (current.revision as number) >= 1)) throw new JournalError('JOURNAL_CONTRACT', 'documento sin revisión');
    throw new JournalError('JOURNAL_CONFLICT');
  }

  async getById(scope: JournalScope, id: string): Promise<JournalRecord | null> {
    assertScope(this, scope);
    await this.requireSchema(false);
    const doc = await this.run(() => this.col().findOne({ _id: id as never, ownerRef: scope.ownerRef }, { maxTimeMS: this.timeoutMs }));
    return doc ? this.docToRecord(doc) : null;
  }

  async getByClientOrderId(scope: JournalScope, clientOrderId: string): Promise<JournalRecord | null> {
    assertScope(this, scope);
    await this.requireSchema(false);
    const doc = await this.run(() => this.col().findOne({ clientOrderId: String(clientOrderId), ownerRef: scope.ownerRef }, { maxTimeMS: this.timeoutMs }));
    return doc ? this.docToRecord(doc) : null;
  }

  async listByAccount(scope: JournalScope, accountId: string, page?: JournalPageRequest): Promise<JournalPage> {
    assertScope(this, scope);
    const { limit, offset } = validatePage(page);
    await this.requireSchema(false);
    const docs = await this.run(() => this.col().find({ ownerRef: scope.ownerRef, accountId: String(accountId) }, { maxTimeMS: this.timeoutMs }).sort({ createdAt: 1, _id: 1 }).skip(offset).limit(limit + 1).toArray());
    const items = docs.slice(0, limit).map((d) => this.docToRecord(d));
    return docs.length > limit ? { items, next: encodeCursor(offset + limit) } : { items };
  }

  async listUnresolved(scope: JournalScope, accountId?: string): Promise<JournalRecord[]> {
    assertScope(this, scope);
    await this.requireSchema(false);
    const filter: Document = { ownerRef: scope.ownerRef, status: { $nin: [...TERMINAL_STATUSES] } };
    if (accountId !== undefined) filter.accountId = String(accountId);
    const docs = await this.run(() => this.col().find(filter, { maxTimeMS: this.timeoutMs }).sort({ createdAt: 1, _id: 1 }).limit(MAX_UNRESOLVED + 1).toArray());
    if (docs.length > MAX_UNRESOLVED) throw new JournalError('JOURNAL_CONTRACT', 'demasiadas intenciones no resueltas');
    return docs.map((d) => this.docToRecord(d));
  }
}
