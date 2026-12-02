// Implementación en memoria: SOLO para pruebas. Se declara no durable y ningún modo la selecciona (OJP-09).
import type { BrokerOrderIntent, OrderIntentStatus } from '@sixseven/contracts';
import { JournalError } from './errors.js';
import { MAX_UNRESOLVED, assertScope, encodeCursor, isUnresolvedStatus, requestHashOf, validateIntent, validatePage, validateTransition } from './common.js';
import type { Datastore, JournalPage, JournalPageRequest, JournalReadiness, JournalRecord, JournalScope, OrderJournalPort, TransitionPatch, TransitionPrecondition } from './types.js';

interface Row { intent: BrokerOrderIntent; revision: number; requestHash: string; seq: number }
export interface InMemoryStore { rows: Map<string, Row>; byClientOrderId: Map<string, string>; seq: number }
export const createInMemoryStore = (): InMemoryStore => ({ rows: new Map(), byClientOrderId: new Map(), seq: 0 });

const view = (r: Row): JournalRecord => ({ intent: { ...r.intent }, revision: r.revision, requestHash: r.requestHash });

export class InMemoryOrderJournal implements OrderJournalPort {
  readonly datastore: Datastore;
  readonly durable = false;
  private readonly store: InMemoryStore;

  constructor(opts: { datastore: Datastore; store?: InMemoryStore }) {
    this.datastore = opts.datastore;
    this.store = opts.store ?? createInMemoryStore();
  }

  async ready(): Promise<JournalReadiness> { return { ok: true, missing: [] }; }

  async append(scope: JournalScope, intent: BrokerOrderIntent): Promise<{ record: JournalRecord; existing: boolean }> {
    assertScope(this, scope);
    const valid = validateIntent(scope, intent);
    const hash = requestHashOf(valid);
    const existingId = this.store.byClientOrderId.get(valid.clientOrderId);
    if (existingId !== undefined) {
      const row = this.store.rows.get(existingId)!;
      if (row.intent.ownerRef !== scope.ownerRef || row.requestHash !== hash) throw new JournalError('JOURNAL_CONFLICT');
      return { record: view(row), existing: true };
    }
    if (this.store.rows.has(valid.id)) throw new JournalError('JOURNAL_CONFLICT');
    const row: Row = { intent: { ...valid }, revision: 1, requestHash: hash, seq: ++this.store.seq };
    this.store.rows.set(valid.id, row);
    this.store.byClientOrderId.set(valid.clientOrderId, valid.id);
    return { record: view(row), existing: false };
  }

  async transition(scope: JournalScope, id: string, precondition: TransitionPrecondition, next: { status: OrderIntentStatus; patch?: TransitionPatch }): Promise<JournalRecord> {
    assertScope(this, scope);
    const t = validateTransition(precondition, next);
    const row = this.store.rows.get(id);
    if (!row || row.intent.ownerRef !== scope.ownerRef || row.revision !== precondition.expectedRevision || row.intent.status !== precondition.expectedStatus) {
      throw new JournalError('JOURNAL_CONFLICT');
    }
    row.intent = { ...row.intent, ...t.patch, status: t.status, updatedAt: new Date().toISOString() };
    row.revision += 1;
    return view(row);
  }

  async getById(scope: JournalScope, id: string): Promise<JournalRecord | null> {
    assertScope(this, scope);
    const row = this.store.rows.get(id);
    return row && row.intent.ownerRef === scope.ownerRef ? view(row) : null;
  }

  async getByClientOrderId(scope: JournalScope, clientOrderId: string): Promise<JournalRecord | null> {
    assertScope(this, scope);
    const id = this.store.byClientOrderId.get(clientOrderId);
    const row = id === undefined ? undefined : this.store.rows.get(id);
    return row && row.intent.ownerRef === scope.ownerRef ? view(row) : null;
  }

  private owned(scope: JournalScope, accountId?: string): Row[] {
    return [...this.store.rows.values()]
      .filter((r) => r.intent.ownerRef === scope.ownerRef && (accountId === undefined || r.intent.accountId === accountId))
      .sort((a, b) => a.seq - b.seq);
  }

  async listByAccount(scope: JournalScope, accountId: string, page?: JournalPageRequest): Promise<JournalPage> {
    assertScope(this, scope);
    const { limit, offset } = validatePage(page);
    const all = this.owned(scope, accountId);
    const items = all.slice(offset, offset + limit).map(view);
    return offset + limit < all.length ? { items, next: encodeCursor(offset + limit) } : { items };
  }

  async listUnresolved(scope: JournalScope, accountId?: string): Promise<JournalRecord[]> {
    assertScope(this, scope);
    const rows = this.owned(scope, accountId).filter((r) => isUnresolvedStatus(r.intent.status));
    if (rows.length > MAX_UNRESOLVED) throw new JournalError('JOURNAL_CONTRACT', 'demasiadas intenciones no resueltas');
    return rows.map(view);
  }
}
