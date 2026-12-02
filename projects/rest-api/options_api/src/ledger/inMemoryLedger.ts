// Libro en memoria: SOLO para pruebas. Se declara no durable y ningún modo lo selecciona.
import { randomUUID } from 'node:crypto';
import { assertScope, decideAppend, keyOf, payloadHashOf, toEntry, validateInput, validateKey, validateList, validateRelated, verifyProvenance } from './common.js';
import type { AppendOutcome, Datastore, FillLookup, IntentLookup, JournalReadiness, JournalScope, LedgerEntry, LedgerEntryInput, LedgerNaturalKey, LedgerPage, LedgerPort } from './types.js';

export interface InMemoryLedgerStore { rows: LedgerEntry[] }
export const createInMemoryLedgerStore = (): InMemoryLedgerStore => ({ rows: [] });

const copy = (e: LedgerEntry): LedgerEntry => ({ ...e });

export class InMemoryLedger implements LedgerPort {
  readonly datastore: Datastore;
  readonly durable = false;
  private readonly store: InMemoryLedgerStore;
  private readonly lookup: IntentLookup | undefined;
  private readonly fillLookup: FillLookup | undefined;

  constructor(opts: { datastore: Datastore; store?: InMemoryLedgerStore; fillLookup?: FillLookup; intentLookup?: IntentLookup }) {
    this.datastore = opts.datastore;
    this.store = opts.store ?? createInMemoryLedgerStore();
    this.lookup = opts.intentLookup;
    this.fillLookup = opts.fillLookup;
  }

  async ready(): Promise<JournalReadiness> { return { ok: true, missing: [] }; }

  private lastOf(accountId: string): LedgerEntry | null {
    let last: LedgerEntry | null = null;
    for (const r of this.store.rows) if (r.accountId === accountId && (!last || r.seq > last.seq)) last = r;
    return last;
  }
  private byKey(accountId: string, k: LedgerNaturalKey): LedgerEntry | null {
    return this.store.rows.find((r) => r.accountId === accountId && r.movementType === k.movementType && r.referenceType === k.referenceType && r.referenceId === k.referenceId) ?? null;
  }

  async appendLedger(scope: JournalScope, input: LedgerEntryInput): Promise<AppendOutcome> {
    assertScope(this, scope);
    const valid = validateInput(input);
    await verifyProvenance(scope, valid, this.lookup, this.fillLookup);
    const hash = payloadHashOf(valid);
    const d = decideAppend(valid, hash, scope, this.lastOf(valid.accountId), this.byKey(valid.accountId, keyOf(valid)));
    if (d.kind === 'DUPLICATE') return { outcome: 'DUPLICATE', entry: copy(d.entry) };
    if (d.kind === 'KEY_CONFLICT') return { outcome: 'KEY_CONFLICT' };
    if (d.kind === 'SEQ_CONFLICT') return { outcome: 'SEQ_CONFLICT' };
    const entry = toEntry(valid, randomUUID(), scope.ownerRef, hash, new Date().toISOString());
    this.store.rows.push(entry);
    return { outcome: 'NEW', entry: copy(entry) };
  }

  async readLast(scope: JournalScope, accountId: string): Promise<LedgerEntry | null> {
    assertScope(this, scope); validateList(accountId);
    const last = this.lastOf(accountId);
    return last && last.ownerRef === scope.ownerRef ? copy(last) : null;
  }

  async readByKey(scope: JournalScope, accountId: string, key: LedgerNaturalKey): Promise<LedgerEntry | null> {
    assertScope(this, scope); validateKey(accountId, key);
    const e = this.byKey(accountId, key);
    return e && e.ownerRef === scope.ownerRef ? copy(e) : null;
  }

  async list(scope: JournalScope, accountId: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage> {
    assertScope(this, scope);
    const { afterSeq, limit } = validateList(accountId, opts);
    const rows = this.store.rows.filter((r) => r.accountId === accountId && r.ownerRef === scope.ownerRef && r.seq > afterSeq).sort((a, b) => a.seq - b.seq);
    const items = rows.slice(0, limit).map(copy);
    return rows.length > limit ? { items, next: String(items[items.length - 1]!.seq) } : { items };
  }

  async readByRelated(scope: JournalScope, accountId: string, relatedRef: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage> {
    assertScope(this, scope); validateRelated(relatedRef);
    const { afterSeq, limit } = validateList(accountId, opts);
    const rows = this.store.rows.filter(r => r.accountId === accountId && r.ownerRef === scope.ownerRef && r.relatedReference === relatedRef && r.seq > afterSeq).sort((a,b) => a.seq-b.seq);
    const items = rows.slice(0, limit).map(copy);
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }
}
