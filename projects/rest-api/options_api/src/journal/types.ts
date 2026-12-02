// Contrato `OrderJournalPort` (change v2-aislamiento-journal-por-almacen, OJP-01…14).
// Un puerto sirve exactamente un almacén; no existe un puerto compuesto, ni respaldo en otro almacén o en memoria.
import type { BrokerOrderIntent, OrderIntentStatus } from '@sixseven/contracts';

export type Datastore = 'POSTGRES_SUPABASE' | 'MONGODB';
export const DATASTORES: readonly Datastore[] = ['POSTGRES_SUPABASE', 'MONGODB'];

/** Lo construye la sesión autenticada (token verificado por D); nunca un encabezado. */
export interface JournalScope {
  datastore: Datastore;
  ownerRef: string;
  sid: string;
}

export interface JournalRecord {
  intent: BrokerOrderIntent;
  /** Revisión persistida; la fija el almacén y la incrementa cada transición confirmada. */
  revision: number;
  requestHash: string;
}

/**
 * Precondición de una transición: la revisión y el estado que el llamador observó en una lectura previa.
 * El puerto no relee una revisión propia ni la conserva en memoria.
 */
export interface TransitionPrecondition {
  expectedRevision: number;
  expectedStatus: OrderIntentStatus;
}

/** Único conjunto de campos mutables tras el registro; los parámetros de negocio no cambian. */
export type TransitionPatch = Partial<Pick<BrokerOrderIntent, 'brokerOrderId' | 'filledQuantity' | 'filledAvgPriceCents' | 'lastErrorMessage'>>;

export interface JournalPageRequest {
  limit?: number;
  cursor?: string | undefined;
}

export interface JournalPage {
  items: JournalRecord[];
  next?: string;
}

export interface JournalReadiness {
  ok: boolean;
  /** Nombres de objetos del esquema que faltan (sin direcciones, usuarios ni claves). */
  missing: string[];
  /** SCHEMA: el almacén responde pero le falta algo; UNAVAILABLE: no se pudo comprobar. */
  reason?: 'SCHEMA' | 'UNAVAILABLE';
}

export interface OrderJournalPort {
  /** Exactamente un almacén. */
  readonly datastore: Datastore;
  /** `false` solo en la implementación de memoria (OJP-09). */
  readonly durable: boolean;
  /**
   * Solo lee; nunca crea objetos ni escribe (OJP-14), y su tiempo total está acotado. Es una comprobación ESTRUCTURAL:
   * no certifica permisos de escritura, `CHECK` de SQL ni la caché de esquema actual de PostgREST.
   */
  ready(): Promise<JournalReadiness>;
  /** Crea si no existe. Unicidad global de `clientOrderId` con comprobación de dueño y `requestHash` (OJP-05). */
  append(scope: JournalScope, intent: BrokerOrderIntent): Promise<{ record: JournalRecord; existing: boolean }>;
  /** Compare-and-set sobre la revisión y el estado previo observados (OJP-06). */
  transition(
    scope: JournalScope,
    id: string,
    precondition: TransitionPrecondition,
    next: { status: OrderIntentStatus; patch?: TransitionPatch },
  ): Promise<JournalRecord>;
  getById(scope: JournalScope, id: string): Promise<JournalRecord | null>;
  getByClientOrderId(scope: JournalScope, clientOrderId: string): Promise<JournalRecord | null>;
  listByAccount(scope: JournalScope, accountId: string, page?: JournalPageRequest): Promise<JournalPage>;
  /** Complemento del conjunto terminal; no modifica nada y no decide bloqueos (OJP-08). */
  listUnresolved(scope: JournalScope, accountId?: string): Promise<JournalRecord[]>;
}
