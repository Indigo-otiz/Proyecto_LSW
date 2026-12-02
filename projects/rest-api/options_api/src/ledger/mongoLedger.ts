// Libro de MongoDB. Habla solo con su almacén y no crea colecciones ni índices. Colección `cashLedger` con dos índices únicos:
// { accountId, seq } y { accountId, movementType, referenceType, referenceId }.
// Como el journal, exige la estructura antes de operar y DETECTA su pérdida tras escribir (MongoDB recrea de forma implícita una colección eliminada).
import { randomUUID } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { JournalError, isJournalError } from '../journal/errors.js';
import { withDeadline } from '../journal/common.js';
import { assertScope, classifyAfterWrite, decideAppend, isUuid, keyOf, payloadHashOf, toEntry, validateInput, validateKey, validateList, validateRelated, verifyProvenance } from './common.js';
import type { AppendOutcome, Datastore, FillLookup, IntentLookup, JournalReadiness, JournalScope, LedgerEntry, LedgerEntryInput, LedgerNaturalKey, LedgerPage, LedgerPort } from './types.js';

const DEFAULT_COLLECTION = 'cashLedger';
const DUPLICATE_KEY = 11000;
const SEQ_KEY = ['accountId', 'seq'];
const NATURAL_KEY = ['accountId', 'movementType', 'referenceType', 'referenceId'];

export interface MongoLedgerOptions {
  db: Pick<Db, 'collection' | 'listCollections'>;
  collectionName?: string;
  timeoutMs?: number;
  schemaTtlMs?: number;
  now?: () => number;
  fillLookup?: FillLookup; intentLookup?: IntentLookup;
}

const hasUniqueKey = (indexes: Array<{ key?: unknown; unique?: boolean; partialFilterExpression?: unknown }>, fields: string[]): boolean =>
  indexes.some((i) => {
    const keys = Object.entries((i.key ?? {}) as Record<string, unknown>);
    return i.unique === true && !i.partialFilterExpression && keys.length === fields.length && keys.every(([k, v], n) => k === fields[n] && v === 1);
  });

export class MongoLedger implements LedgerPort {
  readonly datastore: Datastore = 'MONGODB';
  readonly durable = true;
  private readonly db: MongoLedgerOptions['db'];
  private readonly name: string;
  private readonly timeoutMs: number;
  private readonly schemaTtlMs: number;
  private readonly now: () => number;
  private readonly lookup: IntentLookup | undefined;
  private readonly fillLookup: FillLookup | undefined;
  /** Marca de la última verificación ESTRUCTURAL positiva (no es estado de negocio). */
  private verifiedAt: number | undefined;

  constructor(opts: MongoLedgerOptions) {
    if (!opts?.db) throw new JournalError('JOURNAL_CONTRACT', 'falta el almacén');
    this.db = opts.db;
    this.name = opts.collectionName ?? DEFAULT_COLLECTION;
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.schemaTtlMs = opts.schemaTtlMs ?? 30_000;
    this.now = opts.now ?? Date.now;
    this.lookup = opts.intentLookup;
    this.fillLookup = opts.fillLookup;
  }

  private col() { return this.db.collection<Document>(this.name); }
  private async run<T>(op: () => Promise<T>): Promise<T> {
    try { return await op(); } catch (e) { if (isJournalError(e)) throw e; throw new JournalError('JOURNAL_UNAVAILABLE'); }
  }

  // ---------- estructura ----------
  private async checkSchema(): Promise<JournalReadiness> {
    const found = await this.db.listCollections({ name: this.name }, { nameOnly: true, maxTimeMS: this.timeoutMs }).toArray();
    if (found.length === 0) return { ok: false, missing: [this.name], reason: 'SCHEMA' };
    const indexes = await this.col().indexes({ maxTimeMS: this.timeoutMs });
    const missing: string[] = [];
    if (!hasUniqueKey(indexes, SEQ_KEY)) missing.push(`${this.name}:índice único cuenta+seq`);
    if (!hasUniqueKey(indexes, NATURAL_KEY)) missing.push(`${this.name}:índice único clave natural`);
    return missing.length === 0 ? { ok: true, missing: [] } : { ok: false, missing, reason: 'SCHEMA' };
  }
  async ready(): Promise<JournalReadiness> {
    try { return await withDeadline(this.timeoutMs, () => this.checkSchema()); } catch { return { ok: false, missing: [], reason: 'UNAVAILABLE' }; }
  }
  /** La escritura la comprueba SIEMPRE (`insertOne` crearía la colección de forma implícita y sin índices); lecturas, con memoria positiva. */
  private async requireSchema(strict: boolean): Promise<void> {
    if (!strict && this.verifiedAt !== undefined && this.now() - this.verifiedAt < this.schemaTtlMs) return;
    let r: JournalReadiness;
    try { r = await withDeadline(this.timeoutMs, () => this.checkSchema()); } catch { this.verifiedAt = undefined; throw new JournalError('JOURNAL_UNAVAILABLE'); }
    if (!r.ok) { this.verifiedAt = undefined; throw new JournalError('JOURNAL_NOT_READY'); }
    this.verifiedAt = this.now();
  }
  /** Detecta, no previene: si la estructura se perdió durante la escritura no se confirma, se invalida lo verificado y no se repara. */
  private async confirmStructureAfterWrite(): Promise<void> {
    let r: JournalReadiness;
    try { r = await withDeadline(this.timeoutMs, () => this.checkSchema()); } catch { this.verifiedAt = undefined; throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable'); }
    if (!r.ok) { this.verifiedAt = undefined; throw new JournalError('JOURNAL_NOT_READY'); }
  }

  // ---------- mapeo ----------
  private docToEntry(d: Document): LedgerEntry {
    const int = (v: unknown): number => { if (!Number.isSafeInteger(v)) throw new JournalError('JOURNAL_CONTRACT', 'valor fuera del contrato'); return v as number; };
    if (typeof d.payloadHash !== 'string' || d.payloadHash.length === 0) throw new JournalError('JOURNAL_CONTRACT', 'movimiento sin huella');
    return {
      id: String(d._id), accountId: String(d.accountId), ownerRef: String(d.ownerRef), seq: int(d.seq), movementType: String(d.movementType),
      amountCents: int(d.amountCents), balanceAfterCents: int(d.balanceAfterCents), reservedAfterCents: int(d.reservedAfterCents),
      referenceType: String(d.referenceType), referenceId: String(d.referenceId), relatedReference: d.relatedReference == null ? null : String(d.relatedReference),
      description: String(d.description ?? ''), actor: d.actor == null ? null : String(d.actor), payloadHash: d.payloadHash, createdAt: String(d.createdAt),
    };
  }
  private entryToDoc(e: LedgerEntry): Document {
    const { id, ...rest } = e;
    return { _id: id as never, ...rest };
  }
  private async lastOf(accountId: string): Promise<LedgerEntry | null> {
    const d = await this.run(() => this.col().find({ accountId }, { maxTimeMS: this.timeoutMs }).sort({ seq: -1 }).limit(1).toArray());
    return d[0] ? this.docToEntry(d[0]) : null;
  }
  private async byKeyOf(accountId: string, k: LedgerNaturalKey): Promise<LedgerEntry | null> {
    const d = await this.run(() => this.col().findOne({ accountId, movementType: k.movementType, referenceType: k.referenceType, referenceId: k.referenceId }, { maxTimeMS: this.timeoutMs }));
    return d ? this.docToEntry(d) : null;
  }

  // ---------- operaciones ----------
  async appendLedger(scope: JournalScope, input: LedgerEntryInput): Promise<AppendOutcome> {
    assertScope(this, scope);
    const valid = validateInput(input);
    await verifyProvenance(scope, valid, this.lookup, this.fillLookup);
    const hash = payloadHashOf(valid);
    await this.requireSchema(true);
    const d = decideAppend(valid, hash, scope, await this.lastOf(valid.accountId), await this.byKeyOf(valid.accountId, keyOf(valid)));
    if (d.kind === 'DUPLICATE') return { outcome: 'DUPLICATE', entry: d.entry };
    if (d.kind === 'KEY_CONFLICT') return { outcome: 'KEY_CONFLICT' };
    if (d.kind === 'SEQ_CONFLICT') return { outcome: 'SEQ_CONFLICT' };

    const entry = toEntry(valid, randomUUID(), scope.ownerRef, hash, new Date().toISOString());
    let ambiguous = false;
    let mayHaveWritten = false;
    try {
      const r = await this.col().insertOne(this.entryToDoc(entry));
      if (r.acknowledged) { await this.confirmStructureAfterWrite(); return { outcome: 'NEW', entry }; }
      ambiguous = true; mayHaveWritten = true;
    } catch (e) {
      if (isJournalError(e)) throw e; // la comprobación posterior fallida no se confunde con un duplicado
      const dup = (e as { code?: number } | null)?.code === DUPLICATE_KEY;
      ambiguous = !dup; mayHaveWritten = !dup;
    }
    if (mayHaveWritten) await this.confirmStructureAfterWrite();
    const c = classifyAfterWrite(valid, hash, await this.lastOf(valid.accountId), await this.byKeyOf(valid.accountId, keyOf(valid)), ambiguous);
    return c.kind === 'DUPLICATE' ? { outcome: 'DUPLICATE', entry: c.entry } : { outcome: c.kind };
  }

  async readLast(scope: JournalScope, accountId: string): Promise<LedgerEntry | null> {
    assertScope(this, scope); validateList(accountId);
    await this.requireSchema(false);
    const d = await this.run(() => this.col().find({ accountId, ownerRef: scope.ownerRef }, { maxTimeMS: this.timeoutMs }).sort({ seq: -1 }).limit(1).toArray());
    return d[0] ? this.docToEntry(d[0]) : null;
  }

  async readByKey(scope: JournalScope, accountId: string, key: LedgerNaturalKey): Promise<LedgerEntry | null> {
    assertScope(this, scope); validateKey(accountId, key);
    if (!isUuid(accountId)) return null;
    await this.requireSchema(false);
    const e = await this.byKeyOf(accountId, key);
    return e && e.ownerRef === scope.ownerRef ? e : null;
  }

  async list(scope: JournalScope, accountId: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage> {
    assertScope(this, scope);
    const { afterSeq, limit } = validateList(accountId, opts);
    await this.requireSchema(false);
    const docs = await this.run(() => this.col().find({ accountId, ownerRef: scope.ownerRef, seq: { $gt: afterSeq } }, { maxTimeMS: this.timeoutMs }).sort({ seq: 1 }).limit(limit + 1).toArray());
    const items = docs.slice(0, limit).map((d) => this.docToEntry(d));
    return docs.length > limit ? { items, next: String(items[items.length - 1]!.seq) } : { items };
  }

  async readByRelated(scope: JournalScope, accountId: string, relatedRef: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage> {
    assertScope(this, scope); validateRelated(relatedRef);
    const { afterSeq, limit } = validateList(accountId, opts);
    await this.requireSchema(false);
    const rows = await this.run(() => this.col().find({ accountId, ownerRef: scope.ownerRef, relatedReference: relatedRef, seq: { $gt: afterSeq } }, { maxTimeMS: this.timeoutMs }).sort({ seq: 1 }).limit(limit+1).toArray());
    const items = rows.slice(0, limit).map(d => this.docToEntry(d));
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }
}
