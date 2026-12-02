// Primitivas durables del libro contable por almacén (change v2-migracion-integral-bases, M2a; MIG-05/06/13).
// Un puerto sirve exactamente un almacén; sin réplica, respaldo ni lectura cruzada. NO deriva saldos ni importes (es de D) y NO
// aplica fills, posiciones ni conciliación (M2b/M2c). Reutiliza los errores, el alcance y el plazo de `journal/`.
import { LedgerMovementTypeSchema, LedgerReferenceTypeSchema } from '@sixseven/contracts';
import type { Datastore, JournalReadiness, JournalScope } from '../journal/types.js';

export type { Datastore, JournalReadiness, JournalScope };

/** Tipos adicionales PROVISIONALES: los nombres definitivos los fija `v2-backend-cash-provenance`. */
export const PROVISIONAL_MOVEMENT_TYPES = ['DEBIT_PREMIUM'] as const;
/** Constante ÚNICA contra la que se valida `movement_type` (sin `CHECK` en la base: cambiarla no exige DDL). */
export const LEDGER_MOVEMENT_TYPES: readonly string[] = [...LedgerMovementTypeSchema.options, ...PROVISIONAL_MOVEMENT_TYPES];
export const LEDGER_REFERENCE_TYPES: readonly string[] = LedgerReferenceTypeSchema.options;
/** Procedencias que M2a puede verificar; el resto se rechaza hasta M2b (fills) y M2c (asignaciones y expiraciones). */
export const SUPPORTED_REFERENCE_TYPES = ['ORDER_INTENT', 'MANUAL_DEPOSIT', 'BROKER_FILL'] as const;

export const MAX_LIST_LIMIT = 500;
export const DEFAULT_LIST_LIMIT = 100;

/** Entrada que aporta el llamador (D calcula `seq`, importes y saldos; el puerto no los deriva). */
export interface LedgerEntryInput {
  accountId: string;
  /** Secuencia por cuenta: solo se acepta `última + 1` (la primera es 1). */
  seq: number;
  movementType: string;
  /** Importe con signo, en centavos. */
  amountCents: number;
  balanceAfterCents: number;
  reservedAfterCents: number;
  referenceType: string;
  referenceId: string;
  /** Opcional: p. ej. la intención de apertura que un cierre libera. Forma parte del hash. */
  relatedReference?: string | null;
  description: string;
  /** Quién aporta el movimiento manual (obligatorio con `MANUAL_DEPOSIT`). */
  actor?: string | null;
}

export interface LedgerEntry {
  id: string;
  accountId: string;
  ownerRef: string;
  seq: number;
  movementType: string;
  amountCents: number;
  balanceAfterCents: number;
  reservedAfterCents: number;
  referenceType: string;
  referenceId: string;
  relatedReference: string | null;
  description: string;
  actor: string | null;
  /** Lo calcula el puerto sobre (cuenta, tipo, importe, referencia, `relatedReference`); excluye `seq`, saldos y fechas. */
  payloadHash: string;
  createdAt: string;
}

export interface LedgerNaturalKey {
  movementType: string;
  referenceType: string;
  referenceId: string;
}

/** Resultados esperados: no son errores. El puerto no reintenta; el llamador relee la última entrada y recalcula. */
export type AppendOutcome =
  | { outcome: 'NEW'; entry: LedgerEntry }
  | { outcome: 'DUPLICATE'; entry: LedgerEntry }
  | { outcome: 'SEQ_CONFLICT' }
  | { outcome: 'KEY_CONFLICT' };

export interface LedgerPage {
  items: LedgerEntry[];
  /** `afterSeq` para la página siguiente; ausente si no hay más. */
  next?: string;
}

/** Verifica una intención en el journal del MISMO almacén (inyectado; nunca el del otro). */
export type IntentLookup = (scope: JournalScope, intentId: string) => Promise<{ accountId: string } | null>;
export type FillLookup = (scope: JournalScope, fillId: string) => Promise<{ accountId: string } | null>;

export interface LedgerPort {
  readonly datastore: Datastore;
  /** `false` solo en la implementación de memoria. */
  readonly durable: boolean;
  /** Solo lee y su tiempo total está acotado; estructural: no certifica permisos de escritura ni `CHECK`. */
  ready(): Promise<JournalReadiness>;
  appendLedger(scope: JournalScope, input: LedgerEntryInput): Promise<AppendOutcome>;
  /** Última entrada de la cuenta (la de mayor `seq`) del dueño del alcance, o `null`. */
  readLast(scope: JournalScope, accountId: string): Promise<LedgerEntry | null>;
  readByKey(scope: JournalScope, accountId: string, key: LedgerNaturalKey): Promise<LedgerEntry | null>;
  readByRelated(scope: JournalScope, accountId: string, relatedRef: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage>;
  /** Entradas con `seq > afterSeq`, ordenadas por `seq`. */
  list(scope: JournalScope, accountId: string, opts?: { afterSeq?: number; limit?: number }): Promise<LedgerPage>;
}
