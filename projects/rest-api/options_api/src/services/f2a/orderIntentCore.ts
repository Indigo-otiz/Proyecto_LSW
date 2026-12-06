import { randomUUID } from 'node:crypto';
import type {
  BrokerOrderIntent,
  CreateOrderIntentInput,
} from '@sixseven/contracts';
import {
  calculateCspCollateral,
  validateCspCashAdequacy,
} from '@sixseven/quant-core/f2a';
import type {
  F2AOrderIntentRepositoryPort,
  F2ACashRepositoryPort,
  F2AAccountRepositoryPort,
} from '../../repositories/f2a/ports.js';
import { assertOptionIntentRules } from './optionOrderRules.js';

// Núcleo de las reglas de creación de intenciones (OJP-13). NO importa persistencia ni el gestor heredado: lo que el
// camino legado hace con el gestor entra por los ganchos protegidos que `OrderIntentService` sobrescribe. El camino
// aislado extiende este núcleo sin sobrescribirlos.

export class ClientOrderIdConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClientOrderIdConflictError';
  }
}

export class InsufficientFundsError extends Error {
  constructor(
    message: string,
    public readonly deficitCents: number,
    public readonly requiredCollateralCents: number,
    public readonly availableFreeCashCents: number
  ) {
    super(message);
    this.name = 'InsufficientFundsError';
  }
}

export class AccountNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountNotFoundError';
  }
}

export interface CreateOrderIntentResult {
  intent: BrokerOrderIntent;
  isExisting: boolean;
}

export class OrderIntentCore {

  constructor(
    protected readonly orderRepo: F2AOrderIntentRepositoryPort,
    protected readonly cashRepo: F2ACashRepositoryPort,
    protected readonly accountRepo: F2AAccountRepositoryPort,
    protected readonly clock: () => string = () => new Date().toISOString(),
    protected readonly idGenerator: () => string = () => randomUUID()
  ) {}

  /** Gancho: importar una cuenta ausente desde otra fuente. Por defecto no hay ninguna (el camino aislado nunca la importa). */
  protected async importMissingAccount(_accountId: string, _ownerRef: string): Promise<void> {}

  /** Gancho: efecto posterior a la creación durable. Por defecto ninguno. */
  protected async afterCreate(_saved: BrokerOrderIntent): Promise<void> {}

  /** Gancho (ISO-09): si es true, la idempotencia compara también el precio límite normalizado. Por defecto false: el legado no cambia. */
  protected comparesLimitPrice(): boolean { return false; }

  /** Gancho: el camino aislado rechaza aquí, antes de leer caja, reservar, asentar o escribir en el journal. */
  protected assertFinancialEffectsAllowed(_input: CreateOrderIntentInput): void {}

  async createIntent(
    input: CreateOrderIntentInput,
    ownerRef: string
  ): Promise<CreateOrderIntentResult> {
    // 0. [BRK-05], [BRK-06] (D1): contrato OCC coherente y vigente, LIMIT con precio positivo. Sin I/O: una intención de
    // opción inválida se rechaza antes de la idempotencia, de leer caja o de reservar, y nunca se trata como acciones.
    assertOptionIntentRules(input, this.clock());

    // 0b. Efectos financieros (sin I/O): el modo aislado rechaza antes de cualquier lectura o escritura.
    this.assertFinancialEffectsAllowed(input);

    // 1. Idempotency Check
    const existing = await this.orderRepo.findByClientOrderId(input.clientOrderId);
    if (existing) {
      const isMatch =
        existing.accountId === input.accountId &&
        existing.broker === input.broker &&
        existing.strategyType === input.strategyType &&
        existing.symbol === input.symbol &&
        existing.optionSymbol === input.optionSymbol &&
        existing.orderAction === input.orderAction &&
        existing.contractsCount === input.contractsCount &&
        existing.strikeCents === input.strikeCents &&
        existing.orderType === input.orderType &&
        (!this.comparesLimitPrice() || (existing.limitPriceCents ?? null) === (input.limitPriceCents ?? null));

      if (!isMatch) {
        throw new ClientOrderIdConflictError(
          `clientOrderId '${input.clientOrderId}' ya existe con diferentes parámetros`
        );
      }
      return { intent: existing, isExisting: true };
    }

    // 2. Account Existence Check
    let account = await this.accountRepo.findAccountById(input.accountId);
    if (!account) {
      await this.importMissingAccount(input.accountId, ownerRef);
      account = await this.accountRepo.findAccountById(input.accountId);
    }

    // [BRK-09] (D1): solo cuentas PAPER. Una cuenta de otro entorno responde igual que una inexistente o ajena (404).
    if (!account || String(account.environment ?? '').toUpperCase() !== 'PAPER') {
      throw new AccountNotFoundError(`Cuenta de broker con ID '${input.accountId}' no encontrada`);
    }

    // 3. Strategy Financial Preconditions
    let requiredCollateralCents = 0;
    // Covered Call de apertura: 100 acciones por contrato (se verifican en el broker al transmitir, 3.6).
    let requiredShares = input.strategyType === 'COVERED_CALL' && input.orderAction === 'SELL_TO_OPEN' ? input.contractsCount * 100 : 0;

    if (input.strategyType === 'SPOT_STOCK') {
      if (input.orderAction === 'BUY') {
        const sharePriceCents = input.limitPriceCents ?? input.strikeCents ?? 0;
        if (sharePriceCents <= 0) {
          throw new InsufficientFundsError(
            'La compra de acciones directas (SPOT_STOCK) requiere un precio límite positivo para calcular y reservar el efectivo necesario.',
            0,
            0,
            0
          );
        }
        requiredCollateralCents = sharePriceCents * input.contractsCount;
        requiredShares = 0;
        const cash = await this.cashRepo.getAccountCash(input.accountId);
        const totalCash = cash?.totalCashCents ?? 0;
        const reserved = cash?.reservedCollateralCents ?? 0;
        const free = totalCash - reserved;
        if (free < requiredCollateralCents) {
          throw new InsufficientFundsError(
            `Fondos insuficientes para compra de acciones. Requiere $${(requiredCollateralCents / 100).toFixed(2)}, disponible $${(free / 100).toFixed(2)}`,
            requiredCollateralCents - free,
            requiredCollateralCents,
            free
          );
        }
        const reservedOk = await this.cashRepo.reserveCash(input.accountId, requiredCollateralCents);
        if (!reservedOk) {
          throw new InsufficientFundsError(
            'No fue posible reservar el efectivo necesario en la cuenta',
            requiredCollateralCents,
            requiredCollateralCents,
            free
          );
        }
        const now = this.clock();
        await this.cashRepo.recordLedgerEntry({
          id: this.idGenerator(),
          accountId: input.accountId,
          ownerRef,
          movementType: 'RESERVE_COLLATERAL',
          amountCents: requiredCollateralCents,
          balanceAfterCents: totalCash,
          reservedAfterCents: reserved + requiredCollateralCents,
          referenceType: 'ORDER_INTENT',
          referenceId: input.clientOrderId,
          description: `Reserva compra spot ${input.contractsCount}x ${input.symbol}`,
          createdAt: now,
        });
      } else {
        // Venta spot: las acciones requeridas son exactamente la cantidad de acciones a vender
        requiredShares = input.contractsCount;
        requiredCollateralCents = 0;
      }
    } else if (input.strategyType === 'CASH_SECURED_PUT' && input.orderAction === 'SELL_TO_OPEN') {
      requiredCollateralCents = calculateCspCollateral(input.strikeCents ?? 0, input.contractsCount);

      const cash = await this.cashRepo.getAccountCash(input.accountId);
      const totalCash = cash?.totalCashCents ?? 0;
      const reserved = cash?.reservedCollateralCents ?? 0;

      const check = validateCspCashAdequacy(totalCash, reserved, requiredCollateralCents);
      if (!check.isAdequate) {
        throw new InsufficientFundsError(
          `Fondos insuficientes para colateral CSP. Requiere $${(requiredCollateralCents / 100).toFixed(
            2
          )}, disponible $${(check.availableFreeCashCents / 100).toFixed(2)}`,
          check.deficitCents,
          requiredCollateralCents,
          check.availableFreeCashCents
        );
      }

      // Reserve cash immediately
      const reservedOk = await this.cashRepo.reserveCash(input.accountId, requiredCollateralCents);
      if (!reservedOk) {
        throw new InsufficientFundsError(
          'No fue posible reservar el colateral en la cuenta',
          requiredCollateralCents,
          requiredCollateralCents,
          check.availableFreeCashCents
        );
      }

      // Record in Ledger
      const now = this.clock();
      await this.cashRepo.recordLedgerEntry({
        id: this.idGenerator(),
        accountId: input.accountId,
        ownerRef,
        movementType: 'RESERVE_COLLATERAL',
        amountCents: requiredCollateralCents,
        balanceAfterCents: totalCash,
        reservedAfterCents: reserved + requiredCollateralCents,
        referenceType: 'ORDER_INTENT',
        referenceId: input.clientOrderId,
        description: `Reserva colateral CSP ${input.contractsCount}x ${input.optionSymbol}`,
        createdAt: now,
      });
    }

    // 4. Create Durable OrderIntent
    const now = this.clock();
    const newIntent: BrokerOrderIntent = {
      id: this.idGenerator(),
      clientOrderId: input.clientOrderId,
      accountId: input.accountId,
      ownerRef,
      broker: input.broker,
      strategyType: input.strategyType,
      symbol: input.symbol,
      optionSymbol: input.optionSymbol ?? '',
      orderAction: input.orderAction,
      contractsCount: input.contractsCount,
      strikeCents: input.strikeCents ?? 0,
      limitPriceCents: input.limitPriceCents ?? null,
      orderType: input.orderType ?? 'LIMIT',
      requiredCollateralCents,
      requiredShares,
      status: 'CREATED',
      brokerOrderId: null,
      filledQuantity: 0,
      filledAvgPriceCents: null,
      lastErrorMessage: null,
      createdAt: now,
      updatedAt: now,
    };

    const saved = await this.orderRepo.create(newIntent);

    await this.afterCreate(saved);

    return { intent: saved, isExisting: false };
  }

  async getIntentByClientId(clientOrderId: string): Promise<BrokerOrderIntent | null> {
    return this.orderRepo.findByClientOrderId(clientOrderId);
  }

  async getIntentById(id: string): Promise<BrokerOrderIntent | null> {
    return this.orderRepo.findIntentById(id);
  }

  async listIntents(accountId: string): Promise<BrokerOrderIntent[]> {
    return this.orderRepo.listByAccount(accountId);
  }

}
