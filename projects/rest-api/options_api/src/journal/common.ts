// Reglas compartidas por las tres implementaciones: clasificación de estados, validación de entradas y huella de la solicitud.
import { createHash } from 'node:crypto';
import { BrokerOrderIntentSchema, OrderIntentStatusSchema } from '@sixseven/contracts';
import type { BrokerOrderIntent, OrderIntentStatus } from '@sixseven/contracts';
import { JournalError } from './errors.js';
import { DATASTORES } from './types.js';
import type { Datastore, JournalPageRequest, JournalScope, OrderJournalPort, TransitionPatch, TransitionPrecondition } from './types.js';

/** Terminales: ya no hay nada que recuperar. Todo lo demás (incluido un estado sin clasificar) es no terminal. */
export const TERMINAL_STATUSES = ['FILLED', 'REJECTED', 'CANCELLED'] as const;
export const NON_TERMINAL_STATUSES = ['CREATED', 'SUBMITTED', 'ACCEPTED', 'UNKNOWN'] as const;
export const isTerminalStatus = (status: string): boolean => (TERMINAL_STATUSES as readonly string[]).includes(status);
export const isUnresolvedStatus = (status: string): boolean => !isTerminalStatus(status);

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;
/** Cota dura de `listUnresolved`: superarla es un fallo del contrato, no un recorte silencioso. */
export const MAX_UNRESOLVED = 1000;

const PATCH_KEYS = ['brokerOrderId', 'filledQuantity', 'filledAvgPriceCents', 'lastErrorMessage'] as const;

export function assertScope(port: Pick<OrderJournalPort, 'datastore'>, scope: JournalScope): void {
  if (!scope || typeof scope !== 'object') throw new JournalError('JOURNAL_CONTRACT', 'alcance ausente');
  if (!DATASTORES.includes(scope.datastore as Datastore)) throw new JournalError('JOURNAL_CONTRACT', 'almacén del alcance inválido');
  if (scope.datastore !== port.datastore) throw new JournalError('JOURNAL_CONTRACT', 'el alcance no corresponde al almacén del puerto');
  if (typeof scope.ownerRef !== 'string' || scope.ownerRef.length === 0) throw new JournalError('JOURNAL_CONTRACT', 'dueño ausente');
  if (typeof scope.sid !== 'string' || scope.sid.length === 0) throw new JournalError('JOURNAL_CONTRACT', 'sesión ausente');
}

export function validateIntent(scope: JournalScope, intent: BrokerOrderIntent): BrokerOrderIntent {
  const parsed = BrokerOrderIntentSchema.safeParse(intent);
  if (!parsed.success) throw new JournalError('JOURNAL_CONTRACT', 'intención inválida');
  if (parsed.data.ownerRef !== scope.ownerRef) throw new JournalError('JOURNAL_CONTRACT', 'el dueño de la intención no es el de la sesión');
  return parsed.data;
}

export function validateTransition(
  precondition: TransitionPrecondition,
  next: { status: OrderIntentStatus; patch?: TransitionPatch },
): { status: OrderIntentStatus; patch: TransitionPatch } {
  const rev = precondition?.expectedRevision;
  if (!Number.isSafeInteger(rev) || rev < 1) throw new JournalError('JOURNAL_CONTRACT', 'revisión esperada inválida');
  if (!OrderIntentStatusSchema.safeParse(precondition.expectedStatus).success) throw new JournalError('JOURNAL_CONTRACT', 'estado previo esperado inválido');
  if (!OrderIntentStatusSchema.safeParse(next?.status).success) throw new JournalError('JOURNAL_CONTRACT', 'estado ajeno al contrato');
  const patch = next.patch ?? {};
  for (const k of Object.keys(patch)) {
    if (!(PATCH_KEYS as readonly string[]).includes(k)) throw new JournalError('JOURNAL_CONTRACT', 'campo no modificable en una transición');
  }
  const p = patch as Record<string, unknown>;
  if ('brokerOrderId' in p && p.brokerOrderId != null && (typeof p.brokerOrderId !== 'string' || p.brokerOrderId.length === 0 || p.brokerOrderId.length > 100)) throw new JournalError('JOURNAL_CONTRACT', 'brokerOrderId inválido');
  if ('filledQuantity' in p && !(Number.isSafeInteger(p.filledQuantity) && (p.filledQuantity as number) >= 0)) throw new JournalError('JOURNAL_CONTRACT', 'filledQuantity inválido');
  if ('filledAvgPriceCents' in p && p.filledAvgPriceCents != null && !(Number.isSafeInteger(p.filledAvgPriceCents) && (p.filledAvgPriceCents as number) >= 0)) throw new JournalError('JOURNAL_CONTRACT', 'filledAvgPriceCents inválido');
  if ('lastErrorMessage' in p && p.lastErrorMessage != null && typeof p.lastErrorMessage !== 'string') throw new JournalError('JOURNAL_CONTRACT', 'lastErrorMessage inválido');
  return { status: next.status, patch };
}

export function validatePage(page: JournalPageRequest | undefined): { limit: number; offset: number } {
  const limit = page?.limit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) throw new JournalError('JOURNAL_CONTRACT', 'límite de página inválido');
  return { limit, offset: decodeCursor(page?.cursor) };
}

export const encodeCursor = (offset: number): string => Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
export function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor === '') return 0;
  const m = /^o:(\d{1,9})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!m || encodeCursor(Number(m[1])) !== cursor) throw new JournalError('JOURNAL_CONTRACT', 'cursor inválido');
  return Number(m[1]);
}

/** Huella SHA-256 de los parámetros canónicos de negocio (sin identificadores generados ni marcas de tiempo). */
export function requestHashOf(intent: BrokerOrderIntent): string {
  const canonical = [
    ['accountId', intent.accountId], ['broker', intent.broker], ['clientOrderId', intent.clientOrderId],
    ['contractsCount', intent.contractsCount], ['limitPriceCents', intent.limitPriceCents ?? null],
    ['optionSymbol', intent.optionSymbol], ['orderAction', intent.orderAction], ['orderType', intent.orderType ?? 'LIMIT'],
    ['ownerRef', intent.ownerRef], ['requiredCollateralCents', intent.requiredCollateralCents],
    ['requiredShares', intent.requiredShares], ['strategyType', intent.strategyType], ['strikeCents', intent.strikeCents],
    ['symbol', intent.symbol],
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** OJP-09: una operación que exige durabilidad rechaza un puerto que no lo es. */
export function assertDurablePort(port: Pick<OrderJournalPort, 'durable'>): void {
  if (!port || port.durable !== true) throw new JournalError('JOURNAL_CONTRACT', 'journal no durable');
}

export const isoOf = (value: unknown): string => {
  const t = new Date(value as string).getTime();
  if (!Number.isFinite(t)) throw new JournalError('JOURNAL_CONTRACT', 'fecha inválida en el almacén');
  return new Date(t).toISOString();
};

/**
 * Cota de tiempo del camino COMPLETO de una operación (selección de servidor, conexión y consulta). Al vencer rechaza con
 * `JOURNAL_UNAVAILABLE`; la operación pendiente no se cancela (el controlador no lo permite) pero su resultado se descarta.
 */
export function withDeadline<T>(ms: number, run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new JournalError('JOURNAL_UNAVAILABLE', 'tiempo de espera agotado')), ms);
    Promise.resolve().then(run).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}
