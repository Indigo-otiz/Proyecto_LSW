import { randomUUID } from 'node:crypto';
import type {
  BrokerOrderIntent,
  BrokerCredentials,
  BrokerAdapterPort,
  BrokerPreflightResult,
  BrokerOrderSubmissionResult,
  BrokerOrderStatusResult,
  SupportedBroker,
} from '@sixseven/contracts';
import { calculateOptionPremiumGrossCents } from '@sixseven/quant-core/f2a';
import type {
  F2AOrderIntentRepositoryPort,
  F2ACashRepositoryPort,
  F2AAccountRepositoryPort,
} from '../../repositories/f2a/ports.js';
import { isCollateralApprovedForTransmission } from './cashRules.js';
import type { WebullAccountDetectionResult } from '../../adapters/brokers/webull/webullSandboxService.js';
import { WebullSandboxService } from '../../adapters/brokers/webull/webullSandboxService.js';

export class OrderIntentNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderIntentNotFoundError';
  }
}

export class AccountLockedUnknownOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountLockedUnknownOrderError';
  }
}

/** No se pudo dejar constancia durable de la intención antes de transmitir: nada se envió. */
export class JournalUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalUnavailableError';
  }
}

/** El saldo de la cuenta no fue consultado al broker (DEFAULT/libro interno): no aprueba colateral para transmitir. */
export class CollateralNotVerifiedError extends AccountLockedUnknownOrderError {
  constructor(message: string) {
    super(message);
    this.name = 'CollateralNotVerifiedError';
  }
}

/** Covered Call: las acciones no se pudieron verificar en el broker o no alcanzan; no se aprueba (D0-05). */
export class CoveredSharesNotVerifiedError extends AccountLockedUnknownOrderError {
  constructor(message: string) {
    super(message);
    this.name = 'CoveredSharesNotVerifiedError';
  }
}

/** Lector de acciones del broker (lo implementa `BrokerReadService`); `null` = sin lectura confiable. */
export interface CoveredShareReader {
  getShares(broker: SupportedBroker, symbol: string, credentials: BrokerCredentials): Promise<number | null>;
}

export class BrokerAdapterNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrokerAdapterNotFoundError';
  }
}

export class InvalidOrderStateTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidOrderStateTransitionError';
  }
}

export interface SubmitOrderResult {
  /** `false` si el desenlace no pudo registrarse en ningún almacén durable (la memoria sigue bloqueando reenvíos). */
  journalDurable?: boolean;
  intent: BrokerOrderIntent;
  submission: BrokerOrderSubmissionResult;
  preflight: BrokerPreflightResult;
}

export interface ReconcileOrderResult {
  journalDurable?: boolean;
  intent: BrokerOrderIntent;
  reconciliation: BrokerOrderStatusResult;
}

export interface CancelOrderResult {
  journalDurable?: boolean;
  intent: BrokerOrderIntent;
  /** `true` solo si el broker confirmó la cancelación (consulta posterior con procedencia de respuesta del broker). */
  cancelled: boolean;
  /** Colateral liberado por esta cancelación (0 si no se confirmó o si la acción no reserva colateral). */
  releasedCollateralCents: number;
  /** `true` si el broker informa una cancelación pero la identidad o la cantidad no bastan para liberar: nada se libera. */
  pendingReconciliation?: boolean;
  reason?: string;
}

/** Intención con la revisión que persistió el almacén aislado (INTERNA: nunca sale al cliente). Sin revisión en el camino heredado. */
type Versioned = BrokerOrderIntent & { revision?: number };

/** Repositorio con compare-and-set (capacidad del adaptador del journal aislado). Su presencia activa el camino CAS. */
interface VersionedRepositoryPort extends F2AOrderIntentRepositoryPort {
  updateStatusIf(
    id: string,
    status: BrokerOrderIntent['status'],
    updates: Partial<BrokerOrderIntent>,
    precondition: { expectedRevision: number; expectedStatus: BrokerOrderIntent['status'] }
  ): Promise<Versioned>;
  listUnresolved(accountId?: string): Promise<Versioned[]>;
}

/** Cierre de la transmisión del almacén dentro del proceso (defensa adicional; se pierde al reiniciar y el estado se relee del almacén). */
export interface TransmissionGuard { isClosed(): boolean; close(): void }

export class TransmissionClosedError extends Error {
  constructor() { super('La transmisión del almacén está cerrada tras un resultado ambiguo; concilie antes de continuar.'); this.name = 'TransmissionClosedError'; }
}

/** El broker pudo recibir la orden pero no se pudo afirmar su desenlace: sin reenvío; queda para conciliación. */
export class OrderOutcomeUncertainError extends Error {
  constructor() { super('La orden pudo enviarse pero su desenlace no se registró; quedó pendiente de conciliación.'); this.name = 'OrderOutcomeUncertainError'; }
}

const isJournalConflict = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'JOURNAL_CONFLICT';

/**
 * C-RECONCILE-IDENTIDAD (fail-closed): una respuesta del broker solo se liga a la intención si el identificador de
 * broker YA almacenado en ella existe y coincide, y el `clientOrderId` devuelto coincide con el de la intención.
 * Sin `brokerOrderId` almacenado no hay identidad comprobable (el `clientOrderId` puede ser eco del input), así que
 * no se acredita caja ni se libera colateral. Devuelve el motivo del fallo o null si la identidad está ligada.
 */
function unboundIdentity(
  intent: { clientOrderId: string; brokerOrderId?: string | null | undefined },
  status: { clientOrderId?: string | null | undefined; brokerOrderId?: string | null | undefined }
): string | null {
  if (!intent.brokerOrderId) return 'la intención no tiene identificador de broker almacenado: identidad no comprobable';
  if (status.brokerOrderId !== intent.brokerOrderId) return 'identificador de orden ausente o distinto del almacenado';
  if (status.clientOrderId !== intent.clientOrderId) return 'clientOrderId ausente o distinto del de la intención';
  return null;
}

/**
 * DS1-1 / OD-09: una respuesta del broker LIGA una orden huérfana (SUBMITTED sin `brokerOrderId`) solo si tiene
 * procedencia `BROKER_RESPONSE`, un `brokerOrderId` no vacío, el `clientOrderId` de la intención y un estado distinto de
 * `UNKNOWN`. Devuelve el motivo por el que NO la liga, o null si la liga.
 */
function orphanNotBound(
  intent: { clientOrderId: string },
  status: { provenance?: string | undefined; brokerOrderId?: string | null | undefined; clientOrderId?: string | null | undefined; status: string }
): string | null {
  if (status.provenance !== 'BROKER_RESPONSE') return 'sin procedencia de respuesta del broker';
  if (!status.brokerOrderId?.trim()) return 'sin identificador de orden del broker';
  if (status.clientOrderId !== intent.clientOrderId) return 'clientOrderId ausente o distinto del de la intención';
  if (status.status === 'UNKNOWN') return 'estado desconocido en el broker';
  return null;
}

export class OrderExecutionService {
  constructor(
    private readonly orderRepo: F2AOrderIntentRepositoryPort,
    private readonly cashRepo: F2ACashRepositoryPort,
    private readonly accountRepo: F2AAccountRepositoryPort,
    private readonly adapters: Map<SupportedBroker, BrokerAdapterPort>,
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly idGenerator: () => string = () => randomUUID(),
    /** Registro durable de la intención (write-ahead). Sin él (pruebas/memoria) no hay garantía de durabilidad. */
    private readonly journal?: (intent: BrokerOrderIntent) => Promise<boolean>,
    /** Lectura de posiciones del broker; sin ella un Covered Call de apertura no se aprueba. */
    private readonly shareReader?: CoveredShareReader,
    /** Solo el camino aislado: cierra la transmisión del almacén ante un resultado ambiguo posterior al envío. */
    private readonly guard?: TransmissionGuard,
    /** Búsqueda desacoplada de cuenta para hidratación de saldo verificado sin importar persistencia directamente. */
    private readonly accountLookup?: (
      accountId: string,
      options?: { datastore?: any; ownerId?: string | undefined } | undefined
    ) => Promise<{
      id: string;
      cashSource?: string | undefined;
      totalCashUSD?: number | undefined;
      broker: string;
      accountNumber: string;
      userId?: string | undefined;
      ownerEmail?: string | undefined;
      environment?: string | undefined;
      isActive?: boolean | undefined;
      reservedCollateralUSD?: number | undefined;
    } | null> | undefined
  ) {
    this.cas = typeof (orderRepo as Partial<VersionedRepositoryPort>).updateStatusIf === 'function';
    // Con CAS cada escritura ya es la confirmada por el almacén: el registro write-ahead heredado y su compensación no aplican.
    if (this.cas && journal) throw new Error('El camino con compare-and-set no admite el registro durable heredado.');
  }

  private readonly cas: boolean;

  /**
   * Una transición. Heredado: `updateStatus` sin cambios. Aislado: `updateStatusIf` con la revisión y el estado de la
   * vista que ESTE método leyó (o de la que devolvió la escritura anterior); sin caché ni relectura.
   */
  private async advance(view: Versioned, status: BrokerOrderIntent['status'], patch?: Partial<BrokerOrderIntent>): Promise<Versioned> {
    if (!this.cas) return patch === undefined ? this.orderRepo.updateStatus(view.id, status) : this.orderRepo.updateStatus(view.id, status, patch);
    if (typeof view.revision !== 'number') throw new Error('Vista sin revisión: contrato del journal incumplido.');
    return (this.orderRepo as VersionedRepositoryPort).updateStatusIf(view.id, status, patch ?? {}, { expectedRevision: view.revision, expectedStatus: view.status });
  }

  /** Circuit breaker por cuenta. Aislado: lee el almacén en cada consulta; bloquean UNKNOWN y SUBMITTED huérfano. */
  private async accountLocked(intent: BrokerOrderIntent): Promise<boolean> {
    if (this.cas) {
      const open = await (this.orderRepo as VersionedRepositoryPort).listUnresolved(intent.accountId);
      return open.some((i) => i.id !== intent.id && (i.status === 'UNKNOWN' || i.status === 'SUBMITTED'));
    }
    const accountIntents = await this.orderRepo.listByAccount(intent.accountId);
    return accountIntents.some((i) => i.status === 'UNKNOWN' && i.id !== intent.id);
  }

  /** Mejor esfuerzo para desenlaces ya ocurridos: nunca oculta el resultado del broker, informa si fue durable. */
  private async record(intent: BrokerOrderIntent): Promise<boolean | undefined> {
    if (!this.journal) return undefined;
    try { return await this.journal(intent); } catch { return false; }
  }

  async submitOrder(
    intentId: string,
    credentials: BrokerCredentials,
    options?: { datastore?: 'POSTGRES_SUPABASE' | 'MONGODB' | undefined } | undefined
  ): Promise<SubmitOrderResult> {
    const intent = await this.orderRepo.findIntentById(intentId);
    if (!intent) {
      throw new OrderIntentNotFoundError(
        `Order intent con ID '${intentId}' no encontrada`
      );
    }

    if (intent.status !== 'CREATED') {
      throw new InvalidOrderStateTransitionError(
        `La orden está en estado '${intent.status}' y no puede enviarse. Solo se permite enviar órdenes en estado 'CREATED'.`
      );
    }

    // El colateral reservado debe respaldarse en un saldo verificado en el broker (no DEFAULT ni libro interno).
    if (intent.requiredCollateralCents > 0) {
      let account = await this.accountRepo.findAccountById(intent.accountId);

      // Comprobar procedencia: la cuenta en memoria solo se reutiliza si pertenece al mismo almacén y al mismo titular
      // CRITICAL 01 (R4): La ausencia de procedencia en sesión autenticada con persistencia exige revalidación.
      // Se conservan las compatibilidades del flujo legacy sin trasladar esas excepciones al flujo autenticado y aislado.
      const isDatastoreMatch = !options?.datastore
        || (account as any)?.datastore === options.datastore
        || (!this.accountLookup && !(account as any)?.datastore);
      
      const isPlaceholderOwner = !intent.ownerRef || intent.ownerRef === 'default-user' || intent.ownerRef === 'user-alpaca';
      const isEmailOwner = Boolean(intent.ownerRef && intent.ownerRef.includes('@'));
      
      let isOwnerMatch = true;
      if (!isPlaceholderOwner) {
        if (!account) {
          isOwnerMatch = false;
        } else {
          isOwnerMatch = Boolean(
            (account as any).ownerEmail === intent.ownerRef ||
            (account as any).email === intent.ownerRef ||
            account.userId === intent.ownerRef
          );
        }
      }

      const isAccountActive = account?.isActive !== false;
      const isAccountApproved = isCollateralApprovedForTransmission(account?.cashSource);

      const canReuseAccount = Boolean(account && isAccountApproved && isDatastoreMatch && isOwnerMatch && isAccountActive);

      if (!canReuseAccount && this.accountLookup) {
        try {
          const dbAcc = await this.accountLookup(intent.accountId, { datastore: options?.datastore, ownerId: intent.ownerRef });
          if (dbAcc && dbAcc.cashSource === 'BROKER') {
            if (dbAcc.isActive === false) {
              throw new CollateralNotVerifiedError('La cuenta de broker no está activa para operaciones.');
            }
            if (dbAcc.userId && intent.ownerRef) {
              const matches = dbAcc.userId === intent.ownerRef ||
                              (dbAcc as any).ownerEmail === intent.ownerRef ||
                              (dbAcc as any).email === intent.ownerRef;
              if (!matches) {
                throw new CollateralNotVerifiedError('La cuenta de broker no pertenece al titular de la orden.');
              }
            }
            const cashCents = Math.round((dbAcc.totalCashUSD || 0) * 100);

            // Calcular colateral existente comprometido por órdenes activas/pendientes de esta cuenta
            let activePriorCollateral = 0;
            try {
              const accountIntents = await this.orderRepo.listByAccount(intent.accountId);
              activePriorCollateral = accountIntents
                .filter((i) => i.id !== intent.id && (i.status === 'CREATED' || i.status === 'SUBMITTED'))
                .reduce((sum, i) => sum + (i.requiredCollateralCents || 0), 0);
            } catch (err: any) {
              throw new CollateralNotVerifiedError(`No se pudo verificar el colateral de órdenes previas de la cuenta: ${err?.message || 'error'}`);
            }

            const persistedReservedCents = (dbAcc as any).reservedCollateralUSD
              ? Math.round((dbAcc as any).reservedCollateralUSD * 100)
              : (account?.reservedCollateralCents || 0);

            // Reconciliación sin doble contabilización:
            // Si el saldo reservado persistido ya cubre los compromisos previos más la intención actual,
            // no sumamos nuevamente intent.requiredCollateralCents.
            // Si no estaba reservada, se garantiza cubrir activePriorCollateral + intent.requiredCollateralCents.
            const totalActiveOrdersCollateral = activePriorCollateral + intent.requiredCollateralCents;
            const totalReservedCents = Math.max(persistedReservedCents, totalActiveOrdersCollateral);

            if (cashCents < totalReservedCents) {
              throw new CollateralNotVerifiedError(
                `Saldo verificado insuficiente para cubrir el colateral requerido ($${(intent.requiredCollateralCents / 100).toFixed(2)}) más los compromisos activos ($${(activePriorCollateral / 100).toFixed(2)}). Total verificado: $${(cashCents / 100).toFixed(2)}.`
              );
            }
            const freeCashCents = cashCents - totalReservedCents;

            await this.accountRepo.save({
              id: dbAcc.id,
              userId: dbAcc.userId || account?.userId || intent.ownerRef || 'user-unknown',
              broker: (dbAcc.broker.includes('WEBULL') ? 'WEBULL' : dbAcc.broker.includes('IBKR') ? 'IBKR' : 'ALPACA') as any,
              accountNumber: dbAcc.accountNumber,
              environment: (dbAcc.environment === 'LIVE' ? 'LIVE' : 'PAPER') as any,
              totalCashCents: cashCents,
              reservedCollateralCents: totalReservedCents,
              availableFreeCashCents: freeCashCents,
              isActive: true,
              cashSource: 'BROKER',
              datastore: options?.datastore,
              ownerEmail: (dbAcc as any).ownerEmail || (isEmailOwner ? intent.ownerRef : undefined),
            });
            account = await this.accountRepo.findAccountById(intent.accountId);
          }
        } catch (err: any) {
          if (err instanceof CollateralNotVerifiedError) throw err;
          throw new CollateralNotVerifiedError(`Error al verificar reservas de la cuenta: ${err?.message || 'error desconocido'}`);
        }
      }

      // Validar procedencia final de la cuenta antes de autorizar la transmisión
      if (account) {
        if (account.isActive === false) {
          throw new CollateralNotVerifiedError('La cuenta de broker no está activa para operaciones.');
        }
        if (options?.datastore && (account as any).datastore !== options.datastore) {
          if (this.accountLookup || (account as any).datastore) {
            // Con procedencia de otro almacén sí es una pertenencia distinta. Sin procedencia (cuenta cargada al crear la intención
            // sin almacén) la revalidación contra la base activa no la acreditó: la causa es el saldo sin verificar con el broker.
            throw new CollateralNotVerifiedError((account as any).datastore
              ? 'La cuenta de broker no pertenece al almacén de la sesión actual.'
              : 'La cuenta de broker no pudo revalidarse contra el almacén de la sesión: su saldo no está verificado con el broker. Verifíquela con «Sincronizar Saldo en Vivo con Broker» en Cartera y vuelva a preparar la orden.');
          }
        }
        if (!isPlaceholderOwner) {
          const ownerMatches = Boolean(
            (account as any).ownerEmail === intent.ownerRef ||
            (account as any).email === intent.ownerRef ||
            account.userId === intent.ownerRef
          );
          if (!ownerMatches) {
            throw new CollateralNotVerifiedError('La cuenta de broker no pertenece al titular de la orden.');
          }
        }
      }

      if (!isCollateralApprovedForTransmission(account?.cashSource)) {
        throw new CollateralNotVerifiedError(
          'El saldo de la cuenta no está verificado con el broker; verifique la cuenta antes de transmitir una orden que requiere colateral.'
        );
      }
    }

    // Covered Call (3.6, D0-05): las acciones se leen del broker; el libro interno es solo consultivo.
    if (intent.strategyType === 'COVERED_CALL' && intent.orderAction === 'SELL_TO_OPEN') {
      const needed = intent.contractsCount * 100;
      const owned = this.shareReader ? await this.shareReader.getShares(intent.broker, intent.symbol, credentials) : null;
      if (owned === null) {
        throw new CoveredSharesNotVerifiedError('No se pudieron leer las posiciones del broker; un Covered Call no se aprueba sin acciones verificadas.');
      }
      if (owned < needed) {
        throw new CoveredSharesNotVerifiedError(`Acciones insuficientes en el broker para el Covered Call: requiere ${needed}, disponibles ${owned}.`);
      }
    }

    // Spot Stock Venta: las acciones requeridas son exactamente intent.contractsCount (sin multiplicar por 100).
    // Falla cerrado: si no se pueden verificar las tenencias (owned === null), la orden se rechaza sin transmitir.
    if (intent.strategyType === 'SPOT_STOCK' && (intent.orderAction === 'SELL' || intent.orderAction === 'SELL_TO_OPEN')) {
      const needed = intent.contractsCount;
      const owned = this.shareReader ? await this.shareReader.getShares(intent.broker, intent.symbol, credentials) : null;
      if (owned === null) {
        throw new CoveredSharesNotVerifiedError(
          'No se pudieron leer las posiciones del broker; la venta de acciones no se aprueba sin tenencias verificadas.'
        );
      }
      if (owned < needed) {
        throw new CoveredSharesNotVerifiedError(
          `Acciones insuficientes en el broker para la venta: requiere ${needed}, disponibles ${owned}.`
        );
      }
    }

    // Circuit Breaker por cuenta: Si existen órdenes en estado UNKNOWN, la cuenta se bloquea
    if (this.cas && this.guard?.isClosed()) throw new TransmissionClosedError();
    const hasUnknown = await this.accountLocked(intent);
    if (hasUnknown) {
      throw new AccountLockedUnknownOrderError(
        'La cuenta tiene órdenes en estado UNKNOWN pendientes de reconciliación. No se admiten nuevas órdenes por salvaguarda de capital.'
      );
    }

    const adapter = this.adapters.get(intent.broker);
    if (!adapter) {
      throw new BrokerAdapterNotFoundError(
        `No hay adaptador registrado para el broker '${intent.broker}'`
      );
    }

    // 1. Preflight en el broker
    const preflight = await adapter.preflightOrder(intent, credentials);
    if (!preflight.passed) {
      // Liberar colateral reservado localmente
      if (intent.requiredCollateralCents > 0) {
        await this.cashRepo.releaseCash(intent.accountId, intent.requiredCollateralCents);
        const cashAfter = await this.cashRepo.getAccountCash(intent.accountId);
        await this.cashRepo.recordLedgerEntry({
          id: this.idGenerator(),
          accountId: intent.accountId,
          ownerRef: intent.ownerRef,
          movementType: 'RELEASE_COLLATERAL',
          amountCents: intent.requiredCollateralCents,
          balanceAfterCents: cashAfter?.totalCashCents ?? 0,
          reservedAfterCents: cashAfter?.reservedCollateralCents ?? 0,
          referenceType: 'ORDER_INTENT',
          referenceId: intent.clientOrderId,
          description: `Liberación de colateral por rechazo en preflight: ${preflight.reasonCode}`,
          createdAt: this.clock(),
        });
      }

      const updated = await this.advance(intent, 'REJECTED', {
        lastErrorMessage: preflight.details,
      });

      return {
        intent: updated,
        submission: {
          status: 'REJECTED',
          clientOrderId: intent.clientOrderId,
          errorMessage: preflight.details,
        },
        preflight,
      };
    }

    // ISO-08: el cierre pudo activarse durante el preflight; revalidar antes del write-ahead evita dejar un SUBMITTED innecesario.
    if (this.cas && this.guard?.isClosed()) throw new TransmissionClosedError();

    // 2. Transición a SUBMITTED previa al POST, registrada de forma durable ANTES de transmitir (write-ahead):
    // si cae el proceso durante el POST, la base ya dice SUBMITTED y no se reenvía a ciegas.
    // Aislado (CAS): un conflicto aquí ocurre ANTES de cualquier envío y propaga sin llamar al broker.
    const submitted = await this.advance(intent, 'SUBMITTED');
    if (this.journal && !(await this.record(submitted))) {
      await this.advance(intent, 'CREATED'); // nada se envió: la intención sigue pendiente
      throw new JournalUnavailableError('No hay un almacén durable disponible para registrar la orden: no se transmite.');
    }

    // 3. Envío al broker
    // ISO-08 (DS-1): revalidación just-in-time. NO debe haber ningún `await` entre esta guarda y la llamada al broker. Si el
    // cierre llegó tras el write-ahead, SUBMITTED queda durable (sin compensar ni reenviar) y la cuenta sigue bloqueada.
    if (this.cas && this.guard?.isClosed()) throw new TransmissionClosedError();
    let submission: BrokerOrderSubmissionResult;
    try { submission = await adapter.submitOrder(intent, credentials); }
    catch (e) {
      if (!this.cas) throw e;
      this.guard?.close(); // el broker pudo recibirla: sin reenvío y a conciliar
      throw new OrderOutcomeUncertainError();
    }

    // Tras el envío todo fallo de persistencia es AMBIGUO (el broker pudo recibir la orden): sin segundo envío, sin
    // afirmar el estado, transmisión del almacén cerrada en el proceso y la orden queda para recuperación y conciliación.
    const finish = async (): Promise<SubmitOrderResult> => {
      if (submission.status === 'ACCEPTED') {
        const updated = await this.advance(submitted, 'ACCEPTED', {
          brokerOrderId: submission.brokerOrderId,
          lastErrorMessage: null,
        });
        const journalDurable = await this.record(updated);
        return { intent: updated, submission, preflight, ...(journalDurable === undefined ? {} : { journalDurable }) };
      }

      if (submission.status === 'REJECTED') {
        // Rechazo formal por parte del broker -> liberar colateral
        if (intent.requiredCollateralCents > 0) {
          await this.cashRepo.releaseCash(intent.accountId, intent.requiredCollateralCents);
          const cashAfter = await this.cashRepo.getAccountCash(intent.accountId);
          await this.cashRepo.recordLedgerEntry({
            id: this.idGenerator(),
            accountId: intent.accountId,
            ownerRef: intent.ownerRef,
            movementType: 'RELEASE_COLLATERAL',
            amountCents: intent.requiredCollateralCents,
            balanceAfterCents: cashAfter?.totalCashCents ?? 0,
            reservedAfterCents: cashAfter?.reservedCollateralCents ?? 0,
            referenceType: 'ORDER_INTENT',
            referenceId: intent.clientOrderId,
            description: `Liberación de colateral por rechazo del broker: ${submission.errorMessage}`,
            createdAt: this.clock(),
          });
        }

        const updated = await this.advance(submitted, 'REJECTED', {
          lastErrorMessage: submission.errorMessage,
        });
        const journalDurable = await this.record(updated);
        return { intent: updated, submission, preflight, ...(journalDurable === undefined ? {} : { journalDurable }) };
      }

      // submission.status === 'UNKNOWN'
      // Error de red/timeout/5xx: Colateral permanece reservado y la cuenta se bloquea
      const updated = await this.advance(submitted, 'UNKNOWN', {
        lastErrorMessage: submission.errorMessage,
      });
      const journalDurable = await this.record(updated);
      return { intent: updated, submission, preflight, ...(journalDurable === undefined ? {} : { journalDurable }) };
    };
    if (!this.cas) return finish();
    try { return await finish(); }
    catch { this.guard?.close(); throw new OrderOutcomeUncertainError(); }
  }

  /** Conciliar nunca transmite: ante un conflicto de revisión se recarga UNA vez y se decide con el estado fresco. */
  async reconcileOrder(intentId: string, credentials: BrokerCredentials): Promise<ReconcileOrderResult> {
    try { return await this.reconcileOnce(intentId, credentials); }
    catch (e) {
      if (this.cas && isJournalConflict(e)) return this.reconcileOnce(intentId, credentials);
      throw e;
    }
  }

  private async reconcileOnce(
    intentId: string,
    credentials: BrokerCredentials
  ): Promise<ReconcileOrderResult> {
    const intent = await this.orderRepo.findIntentById(intentId);
    if (!intent) {
      throw new OrderIntentNotFoundError(
        `Order intent con ID '${intentId}' no encontrada`
      );
    }

    // Idempotencia: Si ya está en FILLED, devolver de inmediato sin duplicar asientos contables
    if (intent.status === 'FILLED') {
      return {
        intent,
        reconciliation: {
          clientOrderId: intent.clientOrderId,
          brokerOrderId: intent.brokerOrderId,
          status: 'FILLED',
          filledQuantity: intent.filledQuantity,
          filledAvgPriceCents: intent.filledAvgPriceCents,
        },
      };
    }

    // ISO-10: en CAS un estado terminal ya cerrado no se reescribe (el adaptador lo rechazaría): se devuelve sin broker, escritura ni caja.
    if (this.cas && (intent.status === 'CANCELLED' || intent.status === 'REJECTED')) {
      return {
        intent,
        reconciliation: {
          clientOrderId: intent.clientOrderId,
          brokerOrderId: intent.brokerOrderId,
          status: intent.status,
          filledQuantity: intent.filledQuantity,
          filledAvgPriceCents: intent.filledAvgPriceCents,
        },
      };
    }

    const adapter = this.adapters.get(intent.broker);
    if (!adapter) {
      throw new BrokerAdapterNotFoundError(
        `No hay adaptador registrado para el broker '${intent.broker}'`
      );
    }

    const statusResult = await adapter.getOrderStatus(intent.clientOrderId, credentials, intent.brokerOrderId);

    // DS1-1 / OD-09 (P-6): guarda de una SUBMITTED huérfana (sin `brokerOrderId`), solo en CAS y solo por compare-and-set.
    // Una respuesta que no acredita la identidad NO escribe: la orden sigue `SUBMITTED` (bloqueando la cuenta y elegible) y se
    // devuelve `UNKNOWN` con diagnóstico; así ni un `ACCEPTED` espurio la libera ni un `UNKNOWN` la reescribe. Una respuesta
    // ligada adopta SOLO la identidad (`SUBMITTED → ACCEPTED`); el estado ejecutado o terminal se procesa en la SIGUIENTE
    // conciliación, ya con `brokerOrderId` y las guardas D3 existentes. Sin efecto de caja en esta rama.
    if (this.cas && intent.status === 'SUBMITTED' && !intent.brokerOrderId) {
      const notBound = orphanNotBound(intent, statusResult);
      if (notBound) {
        return {
          intent,
          reconciliation: { ...statusResult, status: 'UNKNOWN', errorMessage: `Respuesta no acreditada (${notBound}); la orden permanece sin cambios` },
        };
      }
      const adopted = await this.advance(intent, 'ACCEPTED', { brokerOrderId: statusResult.brokerOrderId as string });
      const journalDurable = await this.record(adopted);
      const deferred = statusResult.status !== 'ACCEPTED' && statusResult.status !== 'PENDING';
      return {
        intent: adopted,
        reconciliation: deferred
          ? { ...statusResult, status: 'ACCEPTED', filledQuantity: intent.filledQuantity, filledAvgPriceCents: null, errorMessage: `Identidad del broker adoptada; el estado ${statusResult.status} se procesa en la siguiente conciliación` }
          : statusResult,
        ...(journalDurable === undefined ? {} : { journalDurable }),
      };
    }

    if (statusResult.status === 'FILLED') {
      // Guarda D3 (H-10): solo un fill reportado por el broker, con su identificador, cantidad y precio,
      // genera efecto financiero. Un doble, un identificador distinto o datos ausentes no acreditan.
      const mismatch =
        statusResult.provenance !== 'BROKER_RESPONSE'
          ? 'sin procedencia de respuesta del broker'
          : unboundIdentity(intent, statusResult)
            ? unboundIdentity(intent, statusResult)
            : statusResult.filledAvgPriceCents == null || !statusResult.filledQuantity
              ? 'cantidad o precio ejecutados no informados por el broker'
              : statusResult.filledQuantity > intent.contractsCount
                ? 'cantidad ejecutada mayor que la de la intención'
                : null;
      if (mismatch) {
        return {
          intent,
          reconciliation: {
            ...statusResult,
            status: 'UNKNOWN',
            errorMessage: `Fill no acreditado (${mismatch}); la orden permanece sin cambios`,
          },
        };
      }
      const filledPrice = statusResult.filledAvgPriceCents as number;
      const filledQty = statusResult.filledQuantity;

      const grossPremiumCents = calculateOptionPremiumGrossCents(
        filledPrice,
        filledQty
      );

      // Acreditar prima en caja (Fills-only financial impact)
      await this.cashRepo.creditCash(intent.accountId, grossPremiumCents);
      const cashAfter = await this.cashRepo.getAccountCash(intent.accountId);
      await this.cashRepo.recordLedgerEntry({
        id: this.idGenerator(),
        accountId: intent.accountId,
        ownerRef: intent.ownerRef,
        movementType: 'CREDIT_PREMIUM',
        amountCents: grossPremiumCents,
        balanceAfterCents: cashAfter?.totalCashCents ?? 0,
        reservedAfterCents: cashAfter?.reservedCollateralCents ?? 0,
        referenceType: 'BROKER_FILL',
        referenceId: intent.clientOrderId,
        description: `Prima neta acreditada por ejecución de ${filledQty}x ${intent.optionSymbol} @ $${(
          filledPrice / 100
        ).toFixed(2)}`,
        createdAt: this.clock(),
      });

      const updated = await this.advance(intent, 'FILLED', {
        brokerOrderId: statusResult.brokerOrderId ?? intent.brokerOrderId,
        filledQuantity: filledQty,
        filledAvgPriceCents: filledPrice,
        lastErrorMessage: null,
      });

      const journalDurable = await this.record(updated);
      return { intent: updated, reconciliation: statusResult, ...(journalDurable === undefined ? {} : { journalDurable }) };
    }

    // Guarda de cancelación/rechazo reconciliado (C-RECONCILE-PARCIAL, extiende D3 a la liberación de colateral):
    // antes de cerrar la intención y liberar el colateral se valida la procedencia, la identidad de la orden y la
    // consistencia de la cantidad acumulada del broker con la registrada. Con una ejecución parcial (del broker o
    // ya registrada), una cantidad ausente/inválida o discrepante, se conserva TODO el colateral, no se escribe
    // `RELEASE_COLLATERAL` y la intención queda `UNKNOWN` (pendiente de conciliación; 4.7/4.8 definirán el
    // crédito/débito y la liberación proporcional). Una respuesta sin procedencia o de otra orden no cambia nada.
    if ((statusResult.status === 'CANCELLED' || statusResult.status === 'REJECTED') && intent.status !== 'CANCELLED' && intent.status !== 'REJECTED') {
      const untrusted =
        statusResult.provenance !== 'BROKER_RESPONSE'
          ? 'sin procedencia de respuesta del broker'
          : unboundIdentity(intent, statusResult);
      if (untrusted) {
        return {
          intent,
          reconciliation: { ...statusResult, status: 'UNKNOWN', errorMessage: `${statusResult.status} no acreditado (${untrusted}); la orden permanece sin cambios` },
        };
      }
      const brokerFilled = statusResult.filledQuantity;
      const quantityOk = Number.isSafeInteger(brokerFilled) && brokerFilled >= 0 && brokerFilled <= intent.contractsCount;
      if (!quantityOk || brokerFilled !== intent.filledQuantity || brokerFilled > 0 || intent.filledQuantity > 0) {
        const reason = !quantityOk
          ? 'cantidad ejecutada ausente o inválida'
          : brokerFilled !== intent.filledQuantity
            ? `cantidad ejecutada del broker (${brokerFilled}) distinta de la registrada (${intent.filledQuantity})`
            : 'ejecución parcial previa a la cancelación/rechazo';
        const updated = await this.advance(intent, 'UNKNOWN', {
          lastErrorMessage: `${statusResult.status} pendiente de conciliación (${reason}): no se libera colateral`,
        });
        const journalDurable = await this.record(updated);
        return { intent: updated, reconciliation: { ...statusResult, status: 'UNKNOWN', errorMessage: `${statusResult.status} pendiente de conciliación (${reason})` }, ...(journalDurable === undefined ? {} : { journalDurable }) };
      }
    }

    if (statusResult.status === 'CANCELLED' || statusResult.status === 'REJECTED') {
      if (intent.status !== 'CANCELLED' && intent.status !== 'REJECTED') {
        if (intent.requiredCollateralCents > 0) {
          await this.cashRepo.releaseCash(intent.accountId, intent.requiredCollateralCents);
          const cashAfter = await this.cashRepo.getAccountCash(intent.accountId);
          await this.cashRepo.recordLedgerEntry({
            id: this.idGenerator(),
            accountId: intent.accountId,
            ownerRef: intent.ownerRef,
            movementType: 'RELEASE_COLLATERAL',
            amountCents: intent.requiredCollateralCents,
            balanceAfterCents: cashAfter?.totalCashCents ?? 0,
            reservedAfterCents: cashAfter?.reservedCollateralCents ?? 0,
            referenceType: 'ORDER_INTENT',
            referenceId: intent.clientOrderId,
            description: `Liberación de colateral por orden ${statusResult.status}`,
            createdAt: this.clock(),
          });
        }
      }

      const updated = await this.advance(intent, statusResult.status, {
        brokerOrderId: statusResult.brokerOrderId ?? intent.brokerOrderId,
        lastErrorMessage: statusResult.errorMessage,
      });
      const journalDurable = await this.record(updated);
      return { intent: updated, reconciliation: statusResult, ...(journalDurable === undefined ? {} : { journalDurable }) };
    }

    if (statusResult.status === 'ACCEPTED' || statusResult.status === 'PENDING') {
      const updated = await this.advance(intent, 'ACCEPTED', {
        brokerOrderId: statusResult.brokerOrderId ?? intent.brokerOrderId,
      });
      const journalDurable = await this.record(updated);
      return { intent: updated, reconciliation: statusResult, ...(journalDurable === undefined ? {} : { journalDurable }) };
    }

    // statusResult.status === 'UNKNOWN'
    const updated = await this.advance(intent, 'UNKNOWN', {
      lastErrorMessage: statusResult.errorMessage ?? 'Estado desconocido en el broker',
    });
    const journalDurable = await this.record(updated);
    return { intent: updated, reconciliation: statusResult, ...(journalDurable === undefined ? {} : { journalDurable }) };
  }

  /**
   * Cancelación explícita (D0-06, diseño §14.8-A). Nunca es automática: la pide el dueño de la orden.
   * El colateral se libera solo tras confirmar el broker la cancelación; una cancelación ambigua deja `UNKNOWN`.
   * SELL_TO_OPEN libera el colateral de lo NO ejecutado; BUY_TO_CLOSE no reserva colateral propio y no libera nada
   * (las posiciones no cerradas siguen abiertas con su colateral).
   */
  async cancelOrder(intentId: string, credentials: BrokerCredentials): Promise<CancelOrderResult> {
    const intent = await this.orderRepo.findIntentById(intentId);
    if (!intent) throw new OrderIntentNotFoundError(`Order intent con ID '${intentId}' no encontrada`);
    if (intent.status === 'CANCELLED') return { intent, cancelled: true, releasedCollateralCents: 0 }; // idempotente
    if (intent.status !== 'ACCEPTED' || !intent.brokerOrderId) {
      throw new InvalidOrderStateTransitionError(
        `La orden está en estado '${intent.status}'${intent.brokerOrderId ? '' : ' sin identificador del broker'} y no puede cancelarse; concilie primero.`
      );
    }
    const adapter = this.adapters.get(intent.broker);
    if (!adapter) throw new BrokerAdapterNotFoundError(`No hay adaptador registrado para el broker '${intent.broker}'`);

    const unknown = async (message: string): Promise<CancelOrderResult> => {
      const updated = await this.advance(intent, 'UNKNOWN', { lastErrorMessage: message });
      const journalDurable = await this.record(updated);
      return { intent: updated, cancelled: false, releasedCollateralCents: 0, ...(journalDurable === undefined ? {} : { journalDurable }) };
    };

    let requested: boolean;
    try {
      requested = intent.broker === 'WEBULL'
        ? await (adapter as any).cancelOrder(intent.brokerOrderId, credentials, intent.clientOrderId)
        : await adapter.cancelOrder(intent.brokerOrderId, credentials);
    }
    catch { return unknown('Cancelación ambigua: el broker no respondió de forma interpretable'); }
    if (!requested) return { intent, cancelled: false, releasedCollateralCents: 0 }; // el broker la rechazó: nada cambia

    // La solicitud aceptada no es la confirmación: se consulta el estado real antes de tocar el colateral.
    let confirmation: BrokerOrderStatusResult;
    try { confirmation = await adapter.getOrderStatus(intent.clientOrderId, credentials, intent.brokerOrderId); }
    catch { return unknown('Cancelación sin confirmación: no se pudo consultar el estado de la orden'); }
    if (confirmation.status === 'UNKNOWN') return unknown('Cancelación sin confirmación: estado desconocido en el broker');
    if (confirmation.status !== 'CANCELLED' || confirmation.provenance !== 'BROKER_RESPONSE') {
      return { intent, cancelled: false, releasedCollateralCents: 0 }; // sigue viva o ya ejecutada: se concilia aparte
    }

    // Antes de liberar nada se contrasta la respuesta del broker con la intención (C-CANCEL-FILL): identidad de la
    // orden y cantidad ACUMULADA ejecutada confirmada por el broker. Si no coinciden con lo registrado (p. ej. un
    // fill llegó después de la última conciliación) o falta información, no se libera NADA y la orden queda
    // pendiente de conciliación; nunca se estima con la cantidad local desactualizada.
    const pending = async (reason: string): Promise<CancelOrderResult> => {
      const updated = await this.advance(intent, 'ACCEPTED', { lastErrorMessage: `Cancelación pendiente de conciliación: ${reason}` });
      const journalDurable = await this.record(updated);
      return { intent: updated, cancelled: false, releasedCollateralCents: 0, pendingReconciliation: true, reason, ...(journalDurable === undefined ? {} : { journalDurable }) };
    };
    if (!confirmation.brokerOrderId) return pending('el broker no informó el identificador de la orden');
    if (confirmation.clientOrderId !== intent.clientOrderId) return pending('el clientOrderId de la respuesta no coincide con el de la intención');
    if (confirmation.brokerOrderId !== intent.brokerOrderId) return pending('el identificador de la orden del broker no coincide con el registrado');
    const brokerFilled = confirmation.filledQuantity;
    if (!Number.isSafeInteger(brokerFilled) || brokerFilled < 0 || brokerFilled > intent.contractsCount) {
      return pending('la cantidad ejecutada informada por el broker no es válida');
    }
    if (brokerFilled !== intent.filledQuantity) {
      return pending(`la cantidad ejecutada del broker (${brokerFilled}) difiere de la registrada (${intent.filledQuantity}); concilie los fills antes de liberar`);
    }

    // Lo ya ejecutado conserva su colateral; solo se libera la fracción no ejecutada de una apertura vendida.
    const executed = brokerFilled;
    const releasable =
      intent.orderAction === 'SELL_TO_OPEN' && intent.requiredCollateralCents > 0
        ? Math.floor((intent.requiredCollateralCents * (intent.contractsCount - executed)) / intent.contractsCount)
        : 0;
    if (releasable > 0) {
      await this.cashRepo.releaseCash(intent.accountId, releasable);
      const cashAfter = await this.cashRepo.getAccountCash(intent.accountId);
      await this.cashRepo.recordLedgerEntry({
        id: this.idGenerator(),
        accountId: intent.accountId,
        ownerRef: intent.ownerRef,
        movementType: 'RELEASE_COLLATERAL',
        amountCents: releasable,
        balanceAfterCents: cashAfter?.totalCashCents ?? 0,
        reservedAfterCents: cashAfter?.reservedCollateralCents ?? 0,
        referenceType: 'ORDER_INTENT',
        referenceId: intent.clientOrderId,
        description: 'Liberación de colateral por cancelación confirmada por el broker',
        createdAt: this.clock(),
      });
    }
    const updated = await this.advance(intent, 'CANCELLED', { lastErrorMessage: null });
    const journalDurable = await this.record(updated);
    return { intent: updated, cancelled: true, releasedCollateralCents: releasable, ...(journalDurable === undefined ? {} : { journalDurable }) };
  }

  async detectWebullAccount(appKey: string, appSecret: string): Promise<WebullAccountDetectionResult> {
    return WebullSandboxService.getInstance().detectAccount(appKey, appSecret);
  }

  async detectIbkrAccount(params: {
    channel: 'TWS' | 'GATEWAY';
    accountNumber?: string | undefined;
    host?: string | undefined;
    port?: number | undefined;
    gatewayUrl?: string | undefined;
    apiKey?: string | undefined;
    secretKey?: string | undefined;
  }): Promise<{
    accountNumber: string;
    totalCashUSD: number;
    buyingPowerUSD: number;
    currency: string;
    status: string;
  }> {
    const adapter = this.adapters.get('IBKR');
    if (!adapter) {
      throw new BrokerAdapterNotFoundError('Adaptador de IBKR no configurado');
    }

    const credentials: BrokerCredentials = {
      // TWS: `apiKey` de la pantalla es el host, nunca la cuenta; la cuenta es `accountNumber` (o 'AUTO').
      apiKey: params.channel === 'TWS' ? (params.accountNumber || 'AUTO') : (params.apiKey || params.accountNumber || 'detected'),
      secretKey: params.secretKey || 'detected',
      baseUrl: params.channel === 'GATEWAY'
        ? (params.gatewayUrl || (params.host?.startsWith('http') ? params.host : 'http://localhost:5000'))
        : (params.host ? (params.host.includes(':') ? params.host : `${params.host}:${params.port || 7497}`) : undefined),
      paper: true,
      ibkrChannel: params.channel,
    };

    const snapshot = await adapter.getAccount(credentials);
    return {
      accountNumber: snapshot.accountNumber || snapshot.accountId,
      totalCashUSD: snapshot.cashCents / 100,
      buyingPowerUSD: snapshot.buyingPowerCents / 100,
      currency: snapshot.currency || 'USD',
      status: snapshot.status,
    };
  }
}
