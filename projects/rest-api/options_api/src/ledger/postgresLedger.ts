// Libro de PostgreSQL/Supabase por PostgREST. Habla solo con su almacén y no crea ningún objeto (el esquema lo instala quien corresponda).
// Tabla `f2a_cash_ledger`: UNIQUE(account_id, seq) y UNIQUE(account_id, movement_type, reference_type, reference_id).
// El transporte duplica de forma acotada el de `journal/postgresOrderJournal.ts` (sin refactor cruzado, por decisión del responsable).
import { randomUUID } from 'node:crypto';
import { JournalError, isJournalError } from '../journal/errors.js';
import { withDeadline, isoOf } from '../journal/common.js';
import { assertScope, classifyAfterWrite, decideAppend, isUuid, keyOf, payloadHashOf, toEntry, validateInput, validateKey, validateList, validateRelated, verifyProvenance } from './common.js';
import type { AppendOutcome, Datastore, FillLookup, IntentLookup, JournalReadiness, JournalScope, LedgerEntry, LedgerEntryInput, LedgerNaturalKey, LedgerPage, LedgerPort } from './types.js';

const TABLE = 'f2a_cash_ledger';
const ACCOUNTS_TABLE = 'f2a_broker_accounts';
const COLUMNS = ['id', 'account_id', 'owner_ref', 'seq', 'movement_type', 'amount_cents', 'balance_after_cents', 'reserved_after_cents', 'reference_type', 'reference_id', 'related_reference', 'actor', 'payload_hash', 'description', 'created_at'] as const;
const SELECT = COLUMNS.join(',');
const COLUMN_MISSING = new Set(['42703', 'PGRST204']);
const TABLE_MISSING = new Set(['42P01', 'PGRST205']);

export interface PostgresLedgerOptions {
  /** Base de PostgREST. Nunca aparece en errores. */
  restBaseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  http?: typeof fetch;
  /** Verificación de intenciones en el journal del MISMO almacén. */
  fillLookup?: FillLookup; intentLookup?: IntentLookup;
}

type Row = Record<string, unknown>;
interface HttpResult { status: number; body: unknown }

export class PostgresLedger implements LedgerPort {
  readonly datastore: Datastore = 'POSTGRES_SUPABASE';
  readonly durable = true;
  private readonly base: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly http: typeof fetch;
  private readonly lookup: IntentLookup | undefined;
  private readonly fillLookup: FillLookup | undefined;

  constructor(opts: PostgresLedgerOptions) {
    if (!opts?.restBaseUrl) throw new JournalError('JOURNAL_CONTRACT', 'falta la dirección del almacén');
    this.base = opts.restBaseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.http = opts.http ?? fetch;
    this.lookup = opts.intentLookup;
    this.fillLookup = opts.fillLookup;
  }

  // ---------- transporte ----------
  private async request(method: string, path: string, init?: { body?: unknown; prefer?: string }): Promise<HttpResult> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.apiKey) { headers.apikey = this.apiKey; headers.Authorization = `Bearer ${this.apiKey}`; }
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init?.prefer) headers.Prefer = init.prefer;
    let res: Response;
    try {
      res = await this.http(`${this.base}/${path}`, { method, headers, body: init?.body === undefined ? null : JSON.stringify(init.body), signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      throw new JournalError('JOURNAL_UNAVAILABLE');
    }
    let body: unknown = null;
    try { const text = await res.text(); body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: res.status, body };
  }
  private codeOf(r: HttpResult): string { return String((r.body as { code?: unknown } | null)?.code ?? ''); }
  private fail(r: HttpResult): never {
    const code = this.codeOf(r);
    if (r.status === 404 || TABLE_MISSING.has(code) || COLUMN_MISSING.has(code)) throw new JournalError('JOURNAL_NOT_READY');
    if (r.status === 409 || code === '23505') throw new JournalError('JOURNAL_CONFLICT');
    if (r.status === 400 || r.status === 422) throw new JournalError('JOURNAL_CONTRACT');
    throw new JournalError('JOURNAL_UNAVAILABLE');
  }
  private async send(method: string, path: string, init?: { body?: unknown; prefer?: string }): Promise<unknown> {
    const r = await this.request(method, path, init);
    if (r.status < 200 || r.status >= 300) this.fail(r);
    return r.body;
  }
  private rows(body: unknown): Row[] {
    if (!Array.isArray(body)) throw new JournalError('JOURNAL_CONTRACT', 'respuesta inesperada del almacén');
    return body as Row[];
  }

  // ---------- mapeo ----------
  private rowToEntry(r: Row): LedgerEntry {
    const num = (v: unknown): number => { const n = Number(v); if (!Number.isSafeInteger(n)) throw new JournalError('JOURNAL_CONTRACT', 'valor fuera del contrato'); return n; };
    if (typeof r.payload_hash !== 'string' || r.payload_hash.length === 0) throw new JournalError('JOURNAL_CONTRACT', 'movimiento sin huella');
    return {
      id: String(r.id), accountId: String(r.account_id), ownerRef: String(r.owner_ref), seq: num(r.seq), movementType: String(r.movement_type),
      amountCents: num(r.amount_cents), balanceAfterCents: num(r.balance_after_cents), reservedAfterCents: num(r.reserved_after_cents),
      referenceType: String(r.reference_type), referenceId: String(r.reference_id), relatedReference: r.related_reference == null ? null : String(r.related_reference),
      description: String(r.description ?? ''), actor: r.actor == null ? null : String(r.actor), payloadHash: r.payload_hash, createdAt: isoOf(r.created_at),
    };
  }
  private toRow(e: LedgerEntry): Row {
    return {
      id: e.id, account_id: e.accountId, owner_ref: e.ownerRef, seq: e.seq, movement_type: e.movementType, amount_cents: e.amountCents,
      balance_after_cents: e.balanceAfterCents, reserved_after_cents: e.reservedAfterCents, reference_type: e.referenceType, reference_id: e.referenceId,
      related_reference: e.relatedReference, actor: e.actor, payload_hash: e.payloadHash, description: e.description, created_at: e.createdAt,
    };
  }

  // ---------- lecturas internas (sin filtrar por dueño: solo para decidir el anexado) ----------
  private async lastOf(accountId: string): Promise<LedgerEntry | null> {
    const rows = this.rows(await this.send('GET', `${TABLE}?account_id=eq.${accountId}&select=${SELECT}&order=seq.desc&limit=1`));
    return rows[0] ? this.rowToEntry(rows[0]) : null;
  }
  private async byKeyOf(accountId: string, k: LedgerNaturalKey): Promise<LedgerEntry | null> {
    const q = `account_id=eq.${accountId}&movement_type=eq.${encodeURIComponent(k.movementType)}&reference_type=eq.${encodeURIComponent(k.referenceType)}&reference_id=eq.${encodeURIComponent(k.referenceId)}`;
    const rows = this.rows(await this.send('GET', `${TABLE}?${q}&select=${SELECT}&limit=1`));
    return rows[0] ? this.rowToEntry(rows[0]) : null;
  }

  // ---------- disponibilidad (solo lectura, acotada) ----------
  async ready(): Promise<JournalReadiness> {
    try {
      const missing = await withDeadline(this.timeoutMs, async () => [...(await this.probe(TABLE, [...COLUMNS])), ...(await this.probe(ACCOUNTS_TABLE, ['id']))]);
      return missing.length === 0 ? { ok: true, missing: [] } : { ok: false, missing, reason: 'SCHEMA' };
    } catch (e) {
      if (isJournalError(e) && e.code === 'JOURNAL_NOT_READY') return { ok: false, missing: [TABLE], reason: 'SCHEMA' };
      return { ok: false, missing: [], reason: 'UNAVAILABLE' };
    }
  }
  private async probe(table: string, columns: string[]): Promise<string[]> {
    const r = await this.request('GET', `${table}?select=${columns.join(',')}&limit=0`);
    if (r.status >= 200 && r.status < 300) return [];
    const code = this.codeOf(r);
    if (r.status === 404 || TABLE_MISSING.has(code)) return [table];
    if (COLUMN_MISSING.has(code)) {
      const absent: string[] = [];
      for (const c of columns) {
        const one = await this.request('GET', `${table}?select=${c}&limit=0`);
        if (one.status >= 400 && COLUMN_MISSING.has(this.codeOf(one))) absent.push(`${table}.${c}`);
      }
      return absent.length > 0 ? absent : [table];
    }
    throw new JournalError('JOURNAL_UNAVAILABLE');
  }

  // ---------- operaciones ----------
  async appendLedger(scope: JournalScope, input: LedgerEntryInput): Promise<AppendOutcome> {
    assertScope(this, scope);
    const valid = validateInput(input);
    await verifyProvenance(scope, valid, this.lookup, this.fillLookup);
    const hash = payloadHashOf(valid);
    const d = decideAppend(valid, hash, scope, await this.lastOf(valid.accountId), await this.byKeyOf(valid.accountId, keyOf(valid)));
    if (d.kind === 'DUPLICATE') return { outcome: 'DUPLICATE', entry: d.entry };
    if (d.kind === 'KEY_CONFLICT') return { outcome: 'KEY_CONFLICT' };
    if (d.kind === 'SEQ_CONFLICT') return { outcome: 'SEQ_CONFLICT' };

    const entry = toEntry(valid, randomUUID(), scope.ownerRef, hash, new Date().toISOString());
    let ambiguous = false;
    try {
      const body = await this.send('POST', TABLE, { body: this.toRow(entry), prefer: 'resolution=ignore-duplicates,return=representation' });
      if (Array.isArray(body) && body.length === 1) {
        const stored = this.rowToEntry(body[0] as Row);
        if (stored.accountId !== entry.accountId || stored.seq !== entry.seq) throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable');
        return { outcome: 'NEW', entry: stored };
      }
      ambiguous = !Array.isArray(body); // `[]`: choque de unicidad; cuerpo inesperado: ambiguo
    } catch (e) {
      if (!(isJournalError(e) && (e.code === 'JOURNAL_UNAVAILABLE' || e.code === 'JOURNAL_CONFLICT'))) throw e;
      ambiguous = isJournalError(e) && e.code === 'JOURNAL_UNAVAILABLE';
    }
    const c = classifyAfterWrite(valid, hash, await this.lastOf(valid.accountId), await this.byKeyOf(valid.accountId, keyOf(valid)), ambiguous);
    return c.kind === 'DUPLICATE' ? { outcome: 'DUPLICATE', entry: c.entry } : { outcome: c.kind };
  }

  async readLast(scope: JournalScope, accountId: string): Promise<LedgerEntry | null> {
    assertScope(this, scope); validateList(accountId);
    const rows = this.rows(await this.send('GET', `${TABLE}?account_id=eq.${accountId}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}&select=${SELECT}&order=seq.desc&limit=1`));
    return rows[0] ? this.rowToEntry(rows[0]) : null;
  }

  async readByKey(scope: JournalScope, accountId: string, key: LedgerNaturalKey): Promise<LedgerEntry | null> {
    assertScope(this, scope); validateKey(accountId, key);
    if (!isUuid(accountId)) return null;
    const e = await this.byKeyOf(accountId, key);
    return e && e.ownerRef === scope.ownerRef ? e : null;
  }

  async list(scope: JournalScope, accountId: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage> {
    assertScope(this, scope);
    const { afterSeq, limit } = validateList(accountId, opts);
    const rows = this.rows(await this.send('GET', `${TABLE}?account_id=eq.${accountId}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}&seq=gt.${afterSeq}&select=${SELECT}&order=seq.asc&limit=${limit + 1}`));
    const items = rows.slice(0, limit).map((r) => this.rowToEntry(r));
    return rows.length > limit ? { items, next: String(items[items.length - 1]!.seq) } : { items };
  }

  async readByRelated(scope: JournalScope, accountId: string, relatedRef: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage> {
    assertScope(this, scope); validateRelated(relatedRef);
    const { afterSeq, limit } = validateList(accountId, opts);
    const rows = this.rows(await this.send('GET', `${TABLE}?account_id=eq.${accountId}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}&related_reference=eq.${encodeURIComponent(relatedRef)}&seq=gt.${afterSeq}&select=${SELECT}&order=seq.asc&limit=${limit+1}`));
    const items = rows.slice(0, limit).map(r => this.rowToEntry(r));
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }
}
