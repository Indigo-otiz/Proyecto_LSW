import crypto from 'node:crypto';
import { calculateCoveredCallSimulationMetrics } from '@sixseven/quant-core/f2a';
import type {
  CoveredCallSimulationInput,
  CoveredCallSimulationResult,
  SimulationSnapshot,
  CashLedgerEntry,
} from '@sixseven/contracts';
import type {
  F2ASimulationRepositoryPort,
  F2ACashRepositoryPort,
  F2AAccountRepositoryPort,
  F2AOrderIntentRepositoryPort,
} from '../../repositories/f2a/ports.js';

export interface PortfolioSummary {
  accountId: string;
  ownerRef: string;
  broker: string;
  accountNumber: string;
  environment: 'PAPER';
  totalCashCents: number;
  reservedCollateralCents: number;
  availableFreeCashCents: number;
  utilizationRateBasisPoints: number;
}

// Journal entries are not broker holdings or proof of fills.
export interface PortfolioPosition {
  recordKind: 'ORDER_INTENT';
  source: 'PLATFORM_ORDER_JOURNAL';
  brokerHoldingVerified: false;
  id: string;
  clientOrderId: string;
  symbol: string;
  strategyType: string;
  status: string;
  contractsCount: number;
  strikeCents: number;
  limitPriceCents?: number | null | undefined;
  createdAt: string;
}

export class CcPortfolioService {
  constructor(
    private readonly simulationRepo: F2ASimulationRepositoryPort,
    private readonly cashRepo: F2ACashRepositoryPort,
    private readonly accountRepo: F2AAccountRepositoryPort,
    private readonly orderIntentRepo?: F2AOrderIntentRepositoryPort
  ) {}

  calculateCoveredCall(input: CoveredCallSimulationInput): CoveredCallSimulationResult {
    return calculateCoveredCallSimulationMetrics(input);
  }

  async saveSnapshot(
    ownerRef: string,
    input: CoveredCallSimulationInput,
    note?: string
  ): Promise<SimulationSnapshot> {
    const result = this.calculateCoveredCall(input);
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const snapshot: SimulationSnapshot = {
      id,
      ownerRef,
      strategyType: 'COVERED_CALL',
      symbol: input.symbol,
      input: { ...input },
      result: { ...result },
      note,
      createdAt,
    };

    return this.simulationRepo.saveSnapshot(snapshot);
  }

  async getSnapshotById(id: string): Promise<SimulationSnapshot | null> {
    return this.simulationRepo.findById(id);
  }

  async listSnapshotsByOwner(ownerRef: string): Promise<SimulationSnapshot[]> {
    return this.simulationRepo.listByOwner(ownerRef);
  }

  async getPortfolioSummary(accountId: string): Promise<PortfolioSummary | null> {
    const account = await this.accountRepo.findAccountById(accountId);
    if (!account) return null;

    const cash = await this.cashRepo.getAccountCash(accountId);
    const totalCashCents = cash?.totalCashCents ?? 0;
    const reservedCollateralCents = cash?.reservedCollateralCents ?? 0;
    const availableFreeCashCents = cash?.availableFreeCashCents ?? 0;
    const utilizationRateBasisPoints =
      totalCashCents > 0
        ? Math.round((reservedCollateralCents / totalCashCents) * 10000)
        : 0;

    return {
      accountId,
      ownerRef: account.userId,
      broker: account.broker,
      accountNumber: account.accountNumber,
      environment: account.environment,
      totalCashCents,
      reservedCollateralCents,
      availableFreeCashCents,
      utilizationRateBasisPoints,
    };
  }

  async getPositions(accountId: string): Promise<PortfolioPosition[]> {
    if (!this.orderIntentRepo) {
      return [];
    }

    const intents = await this.orderIntentRepo.listByAccount(accountId);
    return intents.map((i) => ({
      recordKind: 'ORDER_INTENT',
      source: 'PLATFORM_ORDER_JOURNAL',
      brokerHoldingVerified: false,
      id: i.id,
      clientOrderId: i.clientOrderId,
      symbol: i.symbol,
      strategyType: i.strategyType,
      status: i.status,
      contractsCount: i.contractsCount,
      strikeCents: i.strikeCents,
      limitPriceCents: i.limitPriceCents,
      createdAt: i.createdAt,
    }));
  }

  async depositCash(
    accountId: string,
    amountCents: number,
    description?: string
  ): Promise<{
    accountId: string;
    creditedAmountCents: number;
    newTotalCashCents: number;
    newAvailableFreeCashCents: number;
    ledgerEntry: CashLedgerEntry;
  }> {
    if (amountCents <= 0) {
      throw new RangeError('El monto de depósito debe ser mayor a 0');
    }

    const account = await this.accountRepo.findAccountById(accountId);
    if (!account) {
      throw new Error(`Cuenta '${accountId}' no encontrada`);
    }

    await this.cashRepo.creditCash(accountId, amountCents);
    const updatedCash = await this.cashRepo.getAccountCash(accountId);

    const ledgerEntry: CashLedgerEntry = {
      id: crypto.randomUUID(),
      accountId,
      ownerRef: account.userId,
      movementType: 'DEPOSIT_CASH',
      amountCents,
      balanceAfterCents: updatedCash?.totalCashCents ?? amountCents,
      reservedAfterCents: updatedCash?.reservedCollateralCents ?? 0,
      referenceType: 'MANUAL_DEPOSIT',
      referenceId: crypto.randomUUID(),
      description: description ?? 'Depósito de fondos PAPER',
      createdAt: new Date().toISOString(),
    };

    await this.cashRepo.recordLedgerEntry(ledgerEntry);

    return {
      accountId,
      creditedAmountCents: amountCents,
      newTotalCashCents: updatedCash?.totalCashCents ?? 0,
      newAvailableFreeCashCents: updatedCash?.availableFreeCashCents ?? 0,
      ledgerEntry,
    };
  }

  async getLedger(accountId: string): Promise<CashLedgerEntry[]> {
    return this.cashRepo.listLedgerEntries(accountId);
  }
}
