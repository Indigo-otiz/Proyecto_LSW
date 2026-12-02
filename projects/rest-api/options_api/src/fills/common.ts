import { createHash } from 'node:crypto';
import { JournalError, isJournalError } from '../journal/errors.js';
import { assertScope, withDeadline } from '../journal/common.js';
import { isUuid } from '../ledger/common.js';
import type { Datastore, ExpectedPrev, FillIntentLookup, FillListOptions, FillObservation, FillPage, FillPort, FillRecord, JournalForFills, JournalReadiness, JournalScope, MarkOutcome, RecordOutcome } from './types.js';

export const contract = (): never => { throw new JournalError('JOURNAL_CONTRACT'); };
export const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100 && !/[\x00-\x1f]/.test(v);
export function validateObservation(i: FillObservation): FillObservation {
  if (!i || !isUuid(i.accountId) || !isUuid(i.intentId) || i.instrument !== 'OPTION' || !text(i.broker) || !text(i.brokerOrderId)) contract();
  if (i.execId != null && !text(i.execId)) contract();
  for (const v of [i.cumulativeQty, i.cumulativeNotionalCents, i.incrementQty, i.incrementNotionalCents]) if (!Number.isSafeInteger(v) || v <= 0) contract();
  if (i.incrementQty > i.cumulativeQty || i.incrementNotionalCents > i.cumulativeNotionalCents) contract();
  return { accountId: i.accountId.toLowerCase(), intentId: i.intentId.toLowerCase(), instrument: 'OPTION', broker: i.broker,
    brokerOrderId: i.brokerOrderId, execId: i.execId ?? null, cumulativeQty: i.cumulativeQty,
    cumulativeNotionalCents: i.cumulativeNotionalCents, incrementQty: i.incrementQty, incrementNotionalCents: i.incrementNotionalCents };
}
/** Requiere la observacion canonica devuelta por validateObservation. */
export const fillKeyOf = (i: FillObservation): string => JSON.stringify([i.accountId, i.broker, i.brokerOrderId, i.execId == null ? ['cumulative', i.cumulativeQty] : ['exec', i.execId]]);
/** Requiere la observacion canonica devuelta por validateObservation. */
export const fillPayloadHashOf = (i: FillObservation): string => createHash('sha256').update(JSON.stringify([
  i.accountId, i.intentId, i.instrument, i.broker, i.brokerOrderId, i.execId ?? null,
  i.cumulativeQty, i.cumulativeNotionalCents, i.incrementQty, i.incrementNotionalCents,
])).digest('hex');
/** UUID v5 sobre observacion canonica de validateObservation; namespace fijo de SIXSEVEN y cuenta incluida. */
export function fillIdOf(i: FillObservation): string {
  const bytes = createHash('sha1').update(Buffer.from('39bc85db825c58c09d1281d337f960fc', 'hex')).update(fillKeyOf(i)).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const s = bytes.toString('hex'); return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;
}
export function createFillIntentLookup(journal: JournalForFills): FillIntentLookup {
  return async (scope, id) => {
    if (journal.datastore !== scope.datastore) contract();
    const found = await journal.getById(scope, id);
    return found ? { accountId: found.intent.accountId, broker: found.intent.broker, brokerOrderId: found.intent.brokerOrderId ?? null, optionSymbol: found.intent.optionSymbol } : null;
  };
}
export function validateFillRecord(f: FillRecord): FillRecord {
  const o = validateObservation(f);
  if (typeof f.ownerRef !== 'string' || f.ownerRef.length < 1 || f.ownerRef.length > 255 || !Number.isSafeInteger(f.fillSeq) || f.fillSeq < 1 || ![1,2].includes(f.revision)
    || f.fillId !== fillIdOf(o) || f.key !== fillKeyOf(o) || f.payloadHash !== fillPayloadHashOf(o)
    || typeof f.applied !== 'boolean' || f.revision !== (f.applied ? 2 : 1)
    || !Number.isFinite(Date.parse(f.createdAt)) || (f.applied ? typeof f.appliedAt !== 'string' || !Number.isFinite(Date.parse(f.appliedAt)) : f.appliedAt !== null)) contract();
  return f;
}

/** Operaciones privadas de persistencia. Ninguna deriva efectos contables ni reintenta escrituras. */
export interface FillStore {
  ready(): Promise<JournalReadiness>;
  beforeWrite?(): Promise<void>;
  afterWrite?(): Promise<void>;
  last(accountId: string, broker: string, order: string): Promise<FillRecord | null>;
  existing(i: FillObservation): Promise<FillRecord[]>;
  get(id: string): Promise<FillRecord | null>;
  insert(f: FillRecord): Promise<boolean>;
  mark(f: FillRecord, at: string): Promise<boolean>;
  pending(accountId: string, owner: string, after: string | undefined, limit: number): Promise<FillRecord[]>;
}
export class StoredFills implements FillPort {
  constructor(readonly datastore: Datastore, readonly durable: boolean, private readonly store: FillStore, private readonly lookup: FillIntentLookup | undefined, private readonly timeoutMs = 3000) {}
  private async run<T>(op: () => Promise<T>): Promise<T> {
    try { return await withDeadline(this.timeoutMs, op); } catch (e) { if (isJournalError(e)) throw e; throw new JournalError('JOURNAL_UNAVAILABLE'); }
  }
  async ready(): Promise<JournalReadiness> {
    try { return await this.run(() => this.store.ready()); } catch { return { ok: false, missing: [], reason: 'UNAVAILABLE' }; }
  }
  private async provenance(s: JournalScope, i: FillObservation) {
    const found = await this.lookup?.(s, i.intentId);
    if (!found || found.accountId !== i.accountId || found.broker !== i.broker || found.brokerOrderId !== i.brokerOrderId || !found.optionSymbol) contract();
  }
  async recordFill(s: JournalScope, input: FillObservation, prev: ExpectedPrev): Promise<RecordOutcome> {
    assertScope(this, s); const i = validateObservation(input);
    if (prev !== null && (!prev || !Number.isSafeInteger(prev.fillSeq) || prev.fillSeq < 1 || typeof prev.key !== 'string' || !/^[a-f0-9]{64}$/.test(prev.payloadHash))) contract();
    return this.run(async () => {
      await this.provenance(s, i); await this.store.beforeWrite?.();
      const classify = async (): Promise<RecordOutcome | null> => {
        const existing = await this.store.existing(i);
        for (const f of existing) { validateFillRecord(f); if (f.ownerRef !== s.ownerRef) contract(); }
        if (existing.length) return existing.every(f => f.payloadHash === fillPayloadHashOf(i)) ? { outcome: 'DUPLICATE', fill: existing[0]! } : { outcome: 'CONFLICT' };
        return null;
      };
      const duplicate = await classify(); if (duplicate) return duplicate;
      const last = await this.store.last(i.accountId, i.broker, i.brokerOrderId);
      if (last) { validateFillRecord(last); if (last.ownerRef !== s.ownerRef || last.intentId !== i.intentId) contract(); }
      // Otro procesador puede insertar entre la lectura de clave y la de secuencia: reclasificar antes de STALE.
      if (last ? !prev || prev.fillSeq !== last.fillSeq || prev.key !== last.key || prev.payloadHash !== last.payloadHash : prev !== null) return (await classify()) ?? { outcome: 'STALE' };
      if (i.cumulativeQty !== (last?.cumulativeQty ?? 0) + i.incrementQty || i.cumulativeNotionalCents !== (last?.cumulativeNotionalCents ?? 0) + i.incrementNotionalCents) contract();
      if (!Number.isSafeInteger((last?.fillSeq ?? 0) + 1)) contract();
      const fill: FillRecord = { ...i, execId: i.execId ?? null, fillId: fillIdOf(i), key: fillKeyOf(i), payloadHash: fillPayloadHashOf(i), ownerRef: s.ownerRef,
        fillSeq: (last?.fillSeq ?? 0) + 1, revision: 1, applied: false, createdAt: new Date().toISOString(), appliedAt: null };
      try {
        const inserted = await this.store.insert(fill); await this.store.afterWrite?.();
        if (inserted) return { outcome: 'NEW', fill };
      } catch (e) {
        if (!isJournalError(e) || !['JOURNAL_UNAVAILABLE', 'JOURNAL_CONFLICT'].includes(e.code)) throw e;
        await this.store.afterWrite?.();
        const verified = await classify(); if (verified) return verified;
        throw new JournalError('JOURNAL_UNAVAILABLE');
      }
      const verified = await classify(); if (verified) return verified;
      const current = await this.store.last(i.accountId, i.broker, i.brokerOrderId);
      if (current && current.fillSeq >= fill.fillSeq) return { outcome: 'STALE' };
      throw new JournalError('JOURNAL_UNAVAILABLE');
    });
  }
  async readLastFill(s: JournalScope, accountId: string, broker: string, order: string): Promise<FillRecord | null> {
    assertScope(this, s); if (!isUuid(accountId) || !text(broker) || !text(order)) contract();
    return this.run(async () => { const f = await this.store.last(accountId.toLowerCase(), broker, order); return f && f.ownerRef === s.ownerRef ? validateFillRecord(f) : null; });
  }
  async getById(s: JournalScope, id: string): Promise<FillRecord | null> {
    assertScope(this, s); if (!isUuid(id)) contract();
    return this.run(async () => { const f = await this.store.get(id.toLowerCase()); return f && f.ownerRef === s.ownerRef ? validateFillRecord(f) : null; });
  }
  async markApplied(s: JournalScope, id: string, revision: number): Promise<MarkOutcome> {
    assertScope(this, s); if (!isUuid(id) || !Number.isSafeInteger(revision) || revision < 1) contract();
    return this.run(async () => {
      const f = await this.getById(s, id); if (!f) return { outcome: 'NOT_FOUND' };
      if (f.applied) return { outcome: 'DUPLICATE', fill: f };
      if (f.revision !== revision) return { outcome: 'STALE' };
      await this.store.beforeWrite?.(); let changed = false;
      try { changed = await this.store.mark(f, new Date().toISOString()); } catch (e) { if (!isJournalError(e) || e.code !== 'JOURNAL_UNAVAILABLE') throw e; }
      await this.store.afterWrite?.();
      const stored = await this.getById(s, id);
      if (stored?.applied) return { outcome: changed ? 'APPLIED' : 'DUPLICATE', fill: stored };
      throw new JournalError('JOURNAL_UNAVAILABLE');
    });
  }
  async listUnapplied(s: JournalScope, accountId: string, options?: FillListOptions): Promise<FillPage> {
    assertScope(this, s); const limit = options?.limit ?? 100; const after = options?.after;
    if (!isUuid(accountId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 500 || (after !== undefined && !isUuid(after))) contract();
    return this.run(async () => {
      const rows = await this.store.pending(accountId.toLowerCase(), s.ownerRef, after?.toLowerCase(), limit + 1);
      const items = rows.slice(0, limit).map(validateFillRecord);
      return rows.length > limit ? { items, next: items.at(-1)!.fillId } : { items };
    });
  }
}
