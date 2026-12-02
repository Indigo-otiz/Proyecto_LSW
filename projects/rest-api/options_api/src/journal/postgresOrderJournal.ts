// Journal de PostgreSQL/Supabase por PostgREST. Habla solo con su almacén (OJP-01) y no crea ningún objeto (OJP-12).
// Usa `f2a_order_intents` de la contribución `diario-ordenes`; unicidad global de `client_order_id` (OJP-05).
import type { BrokerOrderIntent, OrderIntentStatus } from '@sixseven/contracts';
import { BrokerOrderIntentSchema } from '@sixseven/contracts';
import { JournalError, isJournalError } from './errors.js';
import { MAX_UNRESOLVED, TERMINAL_STATUSES, assertScope, encodeCursor, isoOf, requestHashOf, validateIntent, validatePage, validateTransition, withDeadline } from './common.js';
import type { Datastore, JournalPage, JournalPageRequest, JournalReadiness, JournalRecord, JournalScope, OrderJournalPort, TransitionPatch, TransitionPrecondition } from './types.js';

const TABLE = 'f2a_order_intents';
const ACCOUNTS_TABLE = 'f2a_broker_accounts';
const COLUMNS = [
  'id', 'client_order_id', 'account_id', 'owner_ref', 'broker', 'strategy_type', 'symbol', 'option_symbol', 'order_action',
  'contracts_count', 'strike_cents', 'limit_price_cents', 'order_type', 'required_collateral_cents', 'required_shares', 'status',
  'broker_order_id', 'filled_quantity', 'filled_avg_price_cents', 'last_error_message', 'request_hash', 'revision', 'created_at', 'updated_at',
] as const;
const SELECT = COLUMNS.join(',');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMN_MISSING = new Set(['42703', 'PGRST204']);
const TABLE_MISSING = new Set(['42P01', 'PGRST205']);
const PATCH_COLUMNS: Record<keyof TransitionPatch, string> = {
  brokerOrderId: 'broker_order_id', filledQuantity: 'filled_quantity', filledAvgPriceCents: 'filled_avg_price_cents', lastErrorMessage: 'last_error_message',
};

export interface PostgresOrderJournalOptions {
  /** Base de PostgREST, p. ej. `https://<proyecto>.supabase.co/rest/v1` o `http://127.0.0.1:3000`. Nunca aparece en errores. */
  restBaseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  http?: typeof fetch;
}

type Row = Record<string, unknown>;
interface HttpResult { status: number; body: unknown }

export class PostgresOrderJournal implements OrderJournalPort {
  readonly datastore: Datastore = 'POSTGRES_SUPABASE';
  readonly durable = true;
  private readonly base: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly http: typeof fetch;

  constructor(opts: PostgresOrderJournalOptions) {
    if (!opts?.restBaseUrl) throw new JournalError('JOURNAL_CONTRACT', 'falta la dirección del almacén');
    this.base = opts.restBaseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.http = opts.http ?? fetch;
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

  /** Traduce una respuesta no correcta a un error clasificado y saneado. */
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

  // ---------- mapeo ----------
  private rowToRecord(row: Row): JournalRecord {
    const revision = Number(row.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new JournalError('JOURNAL_CONTRACT', 'registro sin revisión');
    const candidate = {
      id: row.id, clientOrderId: row.client_order_id, accountId: row.account_id, ownerRef: row.owner_ref, broker: row.broker,
      strategyType: row.strategy_type, symbol: row.symbol, optionSymbol: row.option_symbol, orderAction: row.order_action,
      contractsCount: Number(row.contracts_count), strikeCents: Number(row.strike_cents),
      limitPriceCents: row.limit_price_cents == null ? null : Number(row.limit_price_cents), orderType: row.order_type,
      requiredCollateralCents: Number(row.required_collateral_cents), requiredShares: Number(row.required_shares), status: row.status,
      brokerOrderId: row.broker_order_id ?? null, filledQuantity: Number(row.filled_quantity ?? 0),
      filledAvgPriceCents: row.filled_avg_price_cents == null ? null : Number(row.filled_avg_price_cents),
      lastErrorMessage: row.last_error_message ?? null, createdAt: isoOf(row.created_at), updatedAt: isoOf(row.updated_at),
    };
    const parsed = BrokerOrderIntentSchema.safeParse(candidate);
    if (!parsed.success) throw new JournalError('JOURNAL_CONTRACT', 'registro fuera del contrato');
    return { intent: parsed.data, revision, requestHash: typeof row.request_hash === 'string' ? row.request_hash : '' };
  }

  private toRow(intent: BrokerOrderIntent, requestHash: string): Row {
    return {
      id: intent.id, client_order_id: intent.clientOrderId, account_id: intent.accountId, owner_ref: intent.ownerRef, broker: intent.broker,
      strategy_type: intent.strategyType, symbol: intent.symbol, option_symbol: intent.optionSymbol, order_action: intent.orderAction,
      contracts_count: intent.contractsCount, strike_cents: intent.strikeCents, limit_price_cents: intent.limitPriceCents ?? null,
      order_type: intent.orderType ?? 'LIMIT', required_collateral_cents: intent.requiredCollateralCents, required_shares: intent.requiredShares,
      status: intent.status, broker_order_id: intent.brokerOrderId ?? null, filled_quantity: intent.filledQuantity ?? 0,
      filled_avg_price_cents: intent.filledAvgPriceCents ?? null, last_error_message: intent.lastErrorMessage ?? null,
      request_hash: requestHash, revision: 1, created_at: intent.createdAt, updated_at: intent.updatedAt,
    };
  }

  private rows(body: unknown): Row[] {
    if (!Array.isArray(body)) throw new JournalError('JOURNAL_CONTRACT', 'respuesta inesperada del almacén');
    return body as Row[];
  }

  private async readOne(filter: string): Promise<Row | null> {
    const rows = this.rows(await this.send('GET', `${TABLE}?${filter}&select=${SELECT}&limit=1`));
    return rows[0] ?? null;
  }

  // ---------- disponibilidad (solo lectura) ----------
  /** Solo lee y el conjunto de sondeos está acotado por `timeoutMs`; si vence, `UNAVAILABLE`. */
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
  async append(scope: JournalScope, intent: BrokerOrderIntent): Promise<{ record: JournalRecord; existing: boolean }> {
    assertScope(this, scope);
    const valid = validateIntent(scope, intent);
    const hash = requestHashOf(valid);
    let outcome: 'created' | 'verify' = 'verify';
    let created: JournalRecord | undefined;
    try {
      const body = await this.send('POST', TABLE, { body: this.toRow(valid, hash), prefer: 'resolution=ignore-duplicates,return=representation' });
      if (Array.isArray(body) && body.length === 1) { created = this.rowToRecord(body[0] as Row); outcome = 'created'; }
    } catch (e) {
      // Duplicado o resultado ambiguo: se verifica leyendo; cualquier otro fallo es definitivo.
      if (!(isJournalError(e) && (e.code === 'JOURNAL_UNAVAILABLE' || e.code === 'JOURNAL_CONFLICT'))) throw e;
    }
    if (outcome === 'created' && created) {
      if (created.intent.id !== valid.id || created.intent.clientOrderId !== valid.clientOrderId) throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable');
      return { record: created, existing: false };
    }
    const row = await this.readOne(`client_order_id=eq.${encodeURIComponent(valid.clientOrderId)}`);
    if (!row) throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable');
    if (row.owner_ref !== scope.ownerRef) throw new JournalError('JOURNAL_CONFLICT');
    const record = this.rowToRecord(row);
    if (record.requestHash !== hash) throw new JournalError('JOURNAL_CONFLICT');
    return { record, existing: true };
  }

  async transition(scope: JournalScope, id: string, precondition: TransitionPrecondition, next: { status: OrderIntentStatus; patch?: TransitionPatch }): Promise<JournalRecord> {
    assertScope(this, scope);
    const t = validateTransition(precondition, next);
    if (!UUID_RE.test(id)) throw new JournalError('JOURNAL_CONFLICT');
    const set: Row = { status: t.status, revision: precondition.expectedRevision + 1, updated_at: new Date().toISOString() };
    for (const [k, v] of Object.entries(t.patch)) set[PATCH_COLUMNS[k as keyof TransitionPatch]] = v ?? null;
    const filter = `id=eq.${id}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}&revision=eq.${precondition.expectedRevision}&status=eq.${precondition.expectedStatus}`;
    const rows = this.rows(await this.send('PATCH', `${TABLE}?${filter}&select=${SELECT}`, { body: set, prefer: 'return=representation' }));
    if (rows.length !== 1) throw new JournalError('JOURNAL_CONFLICT');
    return this.rowToRecord(rows[0]!);
  }

  async getById(scope: JournalScope, id: string): Promise<JournalRecord | null> {
    assertScope(this, scope);
    if (!UUID_RE.test(id)) return null;
    const row = await this.readOne(`id=eq.${id}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}`);
    return row ? this.rowToRecord(row) : null;
  }

  async getByClientOrderId(scope: JournalScope, clientOrderId: string): Promise<JournalRecord | null> {
    assertScope(this, scope);
    const row = await this.readOne(`client_order_id=eq.${encodeURIComponent(clientOrderId)}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}`);
    return row ? this.rowToRecord(row) : null;
  }

  async listByAccount(scope: JournalScope, accountId: string, page?: JournalPageRequest): Promise<JournalPage> {
    assertScope(this, scope);
    const { limit, offset } = validatePage(page);
    if (!UUID_RE.test(accountId)) throw new JournalError('JOURNAL_CONTRACT', 'cuenta inválida');
    const rows = this.rows(await this.send('GET', `${TABLE}?account_id=eq.${accountId}&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}&select=${SELECT}&order=created_at.asc,id.asc&limit=${limit + 1}&offset=${offset}`));
    const items = rows.slice(0, limit).map((r) => this.rowToRecord(r));
    return rows.length > limit ? { items, next: encodeCursor(offset + limit) } : { items };
  }

  async listUnresolved(scope: JournalScope, accountId?: string): Promise<JournalRecord[]> {
    assertScope(this, scope);
    if (accountId !== undefined && !UUID_RE.test(accountId)) throw new JournalError('JOURNAL_CONTRACT', 'cuenta inválida');
    const account = accountId === undefined ? '' : `&account_id=eq.${accountId}`;
    const rows = this.rows(await this.send('GET', `${TABLE}?owner_ref=eq.${encodeURIComponent(scope.ownerRef)}${account}&status=not.in.(${TERMINAL_STATUSES.join(',')})&select=${SELECT}&order=created_at.asc,id.asc&limit=${MAX_UNRESOLVED + 1}`));
    if (rows.length > MAX_UNRESOLVED) throw new JournalError('JOURNAL_CONTRACT', 'demasiadas intenciones no resueltas');
    return rows.map((r) => this.rowToRecord(r));
  }
}
