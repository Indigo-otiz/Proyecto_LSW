import type { Datastore, JournalReadiness, JournalScope, OrderJournalPort } from '../journal/types.js';
export type { Datastore, JournalReadiness, JournalScope };

export interface FillObservation {
  accountId: string;
  intentId: string;
  instrument: 'OPTION';
  broker: string;
  brokerOrderId: string;
  execId?: string | null;
  cumulativeQty: number;
  cumulativeNotionalCents: number;
  incrementQty: number;
  incrementNotionalCents: number;
}
export interface FillRecord extends Omit<FillObservation, 'execId'> {
  execId: string | null;
  fillId: string;
  ownerRef: string;
  fillSeq: number;
  key: string;
  payloadHash: string;
  revision: number;
  applied: boolean;
  createdAt: string;
  appliedAt: string | null;
}
export type ExpectedPrev = { fillSeq: number; key: string; payloadHash: string } | null;
export type RecordOutcome = { outcome: 'NEW' | 'DUPLICATE'; fill: FillRecord } | { outcome: 'CONFLICT' | 'STALE' };
export type MarkOutcome = { outcome: 'APPLIED' | 'DUPLICATE'; fill: FillRecord } | { outcome: 'STALE' | 'NOT_FOUND' };
export interface FillPage { items: FillRecord[]; next?: string }
export interface FillListOptions { after?: string | undefined; limit?: number }
/** Un lookup construido contra el journal del MISMO almacen; el journal verifica al titular. */
export type FillIntentLookup = (scope: JournalScope, id: string) => Promise<{
  accountId: string; broker: string; brokerOrderId: string | null; optionSymbol: string;
} | null>;
export type JournalForFills = Pick<OrderJournalPort, 'datastore' | 'getById'>;
export interface FillPort {
  readonly datastore: Datastore;
  readonly durable: boolean;
  ready(): Promise<JournalReadiness>;
  recordFill(scope: JournalScope, observation: FillObservation, expectedPrev: ExpectedPrev): Promise<RecordOutcome>;
  readLastFill(scope: JournalScope, accountId: string, broker: string, brokerOrderId: string): Promise<FillRecord | null>;
  /** Lectura necesaria para verificar BROKER_FILL en el libro; nunca busca otro almacen. */
  getById(scope: JournalScope, fillId: string): Promise<FillRecord | null>;
  markApplied(scope: JournalScope, fillId: string, expectedRevision: number): Promise<MarkOutcome>;
  /** Pagina por fillId, no por secuencia (la secuencia pertenece a una orden). */
  listUnapplied(scope: JournalScope, accountId: string, options?: FillListOptions): Promise<FillPage>;
}
