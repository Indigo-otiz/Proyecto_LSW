// Reglas compartidas por las tres implementaciones del libro: validación, procedencia, hash del movimiento y decisión de anexado.
import { createHash } from 'node:crypto';
import { JournalError } from '../journal/errors.js';
import { assertScope } from '../journal/common.js';
import {
  DEFAULT_LIST_LIMIT, LEDGER_MOVEMENT_TYPES, LEDGER_REFERENCE_TYPES, MAX_LIST_LIMIT, SUPPORTED_REFERENCE_TYPES,
} from './types.js';
import type { OrderJournalPort } from '../journal/types.js';
import type { FillLookup, IntentLookup, JournalScope, LedgerEntry, LedgerEntryInput, LedgerNaturalKey, LedgerPort } from './types.js';
import type { FillPort } from '../fills/types.js';

export { assertScope };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const RELEASE_SUFFIX = ':release';
const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** Huella del movimiento: (cuenta, tipo, importe, referencia, `relatedReference`). Excluye `seq`, saldos, descripción y fechas. */
export function payloadHashOf(i: Pick<LedgerEntryInput, 'accountId' | 'movementType' | 'amountCents' | 'referenceType' | 'referenceId' | 'relatedReference'>): string {
  const canonical = [i.accountId, i.movementType, i.amountCents, i.referenceType, i.referenceId, i.relatedReference ?? null];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** Validación estructural y de procedencia SIN consultar el almacén (la verificación de la intención va aparte). */
export function validateInput(input: LedgerEntryInput): LedgerEntryInput {
  const bad = (detail: string): never => { throw new JournalError('JOURNAL_CONTRACT', detail); };
  if (!input || typeof input !== 'object') return bad('movimiento ausente');
  if (!isUuid(input.accountId)) bad('cuenta inválida');
  if (!isSafeInt(input.seq) || input.seq < 1) bad('secuencia inválida');
  if (!LEDGER_MOVEMENT_TYPES.includes(input.movementType)) bad('tipo de movimiento fuera de la constante');
  if (!isSafeInt(input.amountCents) || input.amountCents === 0) bad('importe inválido');
  if (!isSafeInt(input.balanceAfterCents) || input.balanceAfterCents < 0) bad('saldo posterior inválido');
  if (!isSafeInt(input.reservedAfterCents) || input.reservedAfterCents < 0) bad('reservado posterior inválido');
  if (!LEDGER_REFERENCE_TYPES.includes(input.referenceType)) bad('tipo de referencia fuera del contrato');
  if (!(SUPPORTED_REFERENCE_TYPES as readonly string[]).includes(input.referenceType)) bad('procedencia no soportada por esta fase');
  if (typeof input.referenceId !== 'string' || input.referenceId.length < 1 || input.referenceId.length > 100) bad('referencia inválida');
  if (input.relatedReference != null && (typeof input.relatedReference !== 'string' || input.relatedReference.length < 1 || input.relatedReference.length > 100)) bad('referencia relacionada inválida');
  if (typeof input.description !== 'string' || input.description.length > 255) bad('descripción inválida');

  if (input.referenceType === 'MANUAL_DEPOSIT') {
    if (input.movementType !== 'DEPOSIT_CASH' || input.amountCents <= 0) bad('procedencia no soportada por esta fase');
    if (typeof input.actor !== 'string' || input.actor.length < 1 || input.actor.length > 255) bad('falta el actor del movimiento manual');
  } else if (input.referenceType === 'ORDER_INTENT') {
    const isRelease = input.referenceId.endsWith(RELEASE_SUFFIX);
    const id = isRelease ? input.referenceId.slice(0, -RELEASE_SUFFIX.length) : input.referenceId;
    if (!isUuid(id)) bad('referencia de intención inválida');
    if (isRelease ? input.movementType !== 'RELEASE_COLLATERAL' : input.movementType !== 'RESERVE_COLLATERAL') bad('movimiento incompatible con la referencia de intención');
  } else if (input.referenceType === 'BROKER_FILL') {
    if (!isUuid(input.referenceId) || !['CREDIT_PREMIUM', 'DEBIT_PREMIUM', 'RELEASE_COLLATERAL'].includes(input.movementType)) bad('referencia de fill incompatible');
    if (input.relatedReference != null && !isUuid(input.relatedReference)) bad('apertura relacionada invalida');
  }
  return input;
}

/** Verifica `ORDER_INTENT` en el journal del MISMO almacén: la intención existe y es de la misma cuenta (el journal filtra por dueño). */
export async function verifyProvenance(scope: JournalScope, input: LedgerEntryInput, lookup: IntentLookup | undefined, fillLookup?: FillLookup): Promise<void> {
  if (input.referenceType === 'BROKER_FILL') {
    const fill = await fillLookup?.(scope, input.referenceId);
    if (!fill || fill.accountId !== input.accountId) throw new JournalError('JOURNAL_CONTRACT', 'fill sin procedencia verificable');
    if (input.relatedReference) {
      const opening = await lookup?.(scope, input.relatedReference);
      if (!opening || opening.accountId !== input.accountId) throw new JournalError('JOURNAL_CONTRACT', 'apertura sin procedencia verificable');
    }
    return;
  }
  if (input.referenceType !== 'ORDER_INTENT') return;
  if (!lookup) throw new JournalError('JOURNAL_CONTRACT', 'procedencia no soportada por esta fase');
  const id = input.referenceId.endsWith(RELEASE_SUFFIX) ? input.referenceId.slice(0, -RELEASE_SUFFIX.length) : input.referenceId;
  const found = await lookup(scope, id);
  if (!found || found.accountId !== input.accountId) throw new JournalError('JOURNAL_CONTRACT', 'la intención no existe en este almacén para la cuenta');
}

export const keyOf = (i: Pick<LedgerEntryInput, 'movementType' | 'referenceType' | 'referenceId'>): LedgerNaturalKey =>
  ({ movementType: i.movementType, referenceType: i.referenceType, referenceId: i.referenceId });

export function validateKey(accountId: string, key: LedgerNaturalKey): void {
  if (!isUuid(accountId)) throw new JournalError('JOURNAL_CONTRACT', 'cuenta inválida');
  if (!key || typeof key.movementType !== 'string' || typeof key.referenceType !== 'string' || typeof key.referenceId !== 'string') throw new JournalError('JOURNAL_CONTRACT', 'clave inválida');
}

export function validateList(accountId: string, opts?: { afterSeq?: number; limit?: number }): { afterSeq: number; limit: number } {
  if (!isUuid(accountId)) throw new JournalError('JOURNAL_CONTRACT', 'cuenta inválida');
  const afterSeq = opts?.afterSeq ?? 0;
  const limit = opts?.limit ?? DEFAULT_LIST_LIMIT;
  if (!isSafeInt(afterSeq) || afterSeq < 0) throw new JournalError('JOURNAL_CONTRACT', 'cursor inválido');
  if (!isSafeInt(limit) || limit < 1 || limit > MAX_LIST_LIMIT) throw new JournalError('JOURNAL_CONTRACT', 'límite inválido');
  return { afterSeq, limit };
}

export function validateRelated(related: string): void {
  if (typeof related !== 'string' || related.length < 1 || related.length > 100) throw new JournalError('JOURNAL_CONTRACT', 'referencia relacionada invalida');
}

export function createLedgerFillLookup(fills: Pick<FillPort, 'datastore' | 'getById'>): FillLookup {
  return async (scope, id) => {
    if (fills.datastore !== scope.datastore) throw new JournalError('JOURNAL_CONTRACT', 'fill de otro almacen');
    const found = await fills.getById(scope, id);
    return found ? { accountId: found.accountId } : null;
  };
}

/**
 * Decisión de anexado sobre lo que el almacén ya contiene. Devuelve el resultado esperado, o `'WRITE'` si hay que escribir.
 * La clave natural se evalúa ANTES que la secuencia: el reintento de un movimiento que sí se escribió trae otra `seq` y otros saldos.
 */
export function decideAppend(input: LedgerEntryInput, hash: string, scope: JournalScope, last: LedgerEntry | null, existing: LedgerEntry | null):
  { kind: 'DUPLICATE'; entry: LedgerEntry } | { kind: 'KEY_CONFLICT' } | { kind: 'SEQ_CONFLICT' } | { kind: 'WRITE' } {
  if (last && last.ownerRef !== scope.ownerRef) throw new JournalError('JOURNAL_CONFLICT'); // otro dueño: conflicto opaco
  if (existing) return existing.payloadHash === hash ? { kind: 'DUPLICATE', entry: existing } : { kind: 'KEY_CONFLICT' };
  const expected = (last?.seq ?? 0) + 1;
  if (input.seq < expected) return { kind: 'SEQ_CONFLICT' };
  if (input.seq > expected) throw new JournalError('JOURNAL_CONTRACT', 'hueco de secuencia');
  return { kind: 'WRITE' };
}

/** Tras un choque de escritura o un resultado ambiguo: ¿qué hay realmente en el almacén? */
export function classifyAfterWrite(input: LedgerEntryInput, hash: string, last: LedgerEntry | null, existing: LedgerEntry | null, ambiguous: boolean):
  { kind: 'DUPLICATE'; entry: LedgerEntry } | { kind: 'KEY_CONFLICT' } | { kind: 'SEQ_CONFLICT' } {
  if (existing) return existing.payloadHash === hash ? { kind: 'DUPLICATE', entry: existing } : { kind: 'KEY_CONFLICT' };
  if (last && last.seq >= input.seq) return { kind: 'SEQ_CONFLICT' }; // la secuencia la ocupó otro movimiento: el nuestro no está
  if (ambiguous) throw new JournalError('JOURNAL_UNAVAILABLE', 'escritura no verificable'); // no se sabe si se escribió: no se da por hecha
  return { kind: 'SEQ_CONFLICT' };
}

export function toEntry(input: LedgerEntryInput, id: string, ownerRef: string, hash: string, createdAt: string): LedgerEntry {
  return {
    id, accountId: input.accountId, ownerRef, seq: input.seq, movementType: input.movementType, amountCents: input.amountCents,
    balanceAfterCents: input.balanceAfterCents, reservedAfterCents: input.reservedAfterCents, referenceType: input.referenceType,
    referenceId: input.referenceId, relatedReference: input.relatedReference ?? null, description: input.description,
    actor: input.actor ?? null, payloadHash: hash, createdAt,
  };
}

export function assertDurableLedger(port: Pick<LedgerPort, 'durable'>): void {
  if (!port || port.durable !== true) throw new JournalError('JOURNAL_CONTRACT', 'libro no durable');
}

/** Verificación de `ORDER_INTENT` contra el journal del MISMO almacén: se construye con el puerto de ese almacén y nada más. */
export function createJournalIntentLookup(journal: Pick<OrderJournalPort, 'datastore' | 'getById'>): IntentLookup {
  return async (scope, intentId) => {
    if (scope.datastore !== journal.datastore) throw new JournalError('JOURNAL_CONTRACT', 'el journal no corresponde al almacén del alcance');
    const r = await journal.getById(scope, intentId);
    return r ? { accountId: r.intent.accountId } : null;
  };
}
