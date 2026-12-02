import type {
  F2ACashRepositoryPort,
  F2AAccountRepositoryPort,
} from '../../repositories/f2a/ports.js';
import type { CashLedgerEntry } from '@sixseven/contracts';
import type { CashSource } from '../../repositories/f2a/ports.js';

import { cashCentsFromStored, isCollateralApprovedForTransmission } from './cashRules.js';
export { cashCentsFromStored, isCollateralApprovedForTransmission };

export interface AccountCashSummary {
  accountId: string;
  broker: string;
  accountNumber: string;
  totalCashCents: number;
  reservedCollateralCents: number;
  availableFreeCashCents: number;
  cashSource: CashSource;
}

export class CashService {
  constructor(
    private readonly cashRepo: F2ACashRepositoryPort,
    private readonly accountRepo: F2AAccountRepositoryPort
  ) {}

  async getAccountCashSummary(accountId: string): Promise<AccountCashSummary | null> {
    let account = await this.accountRepo.findAccountById(accountId);
    if (!account) {
      try {
        const { DualDatabaseManager } = await import('../../persistence/dualDatabaseManager.js');
        const dbAcc = await DualDatabaseManager.getInstance().getBrokerAccountById(accountId);
        if (dbAcc) {
          const cashCents = cashCentsFromStored(dbAcc.totalCashUSD);
          await this.accountRepo.save({
            id: dbAcc.id,
            userId: 'user-db',
            broker: (dbAcc.broker.includes('WEBULL') ? 'WEBULL' : dbAcc.broker.includes('IBKR') ? 'IBKR' : 'ALPACA') as any,
            accountNumber: dbAcc.accountNumber,
            environment: 'PAPER',
            totalCashCents: cashCents,
            reservedCollateralCents: 0,
            availableFreeCashCents: cashCents,
            isActive: true,
            cashSource: dbAcc.cashSource === 'BROKER' ? 'BROKER' : 'DEFAULT',
          });
          account = await this.accountRepo.findAccountById(dbAcc.id);
        }
      } catch {}
    }
    if (!account) return null;

    const cash = await this.cashRepo.getAccountCash(account.id);
    return {
      accountId: account.id,
      broker: account.broker,
      accountNumber: account.accountNumber,
      totalCashCents: cash?.totalCashCents ?? account.totalCashCents,
      reservedCollateralCents: cash?.reservedCollateralCents ?? account.reservedCollateralCents,
      availableFreeCashCents: cash?.availableFreeCashCents ?? account.availableFreeCashCents,
      cashSource: account.cashSource ?? 'DEFAULT',
    };
  }

  /**
   * Aplica el saldo devuelto por una verificación de solo lectura del broker: pasa a BROKER y conserva el colateral
   * ya reservado. Es la única vía que promueve una cuenta a BROKER; un saldo guardado sin verificar no la sobrescribe.
   */
  async applyVerifiedBalance(accountId: string, brokerCashCents: number): Promise<boolean> {
    const account = await this.accountRepo.findAccountById(accountId);
    if (!account || !Number.isSafeInteger(brokerCashCents) || brokerCashCents < 0) return false;
    const reserved = account.reservedCollateralCents;
    await this.accountRepo.save({
      ...account,
      totalCashCents: brokerCashCents,
      availableFreeCashCents: Math.max(0, brokerCashCents - reserved),
      cashSource: 'BROKER',
    });
    return true;
  }

  async listLedgerEntries(accountId: string): Promise<CashLedgerEntry[]> {
    return this.cashRepo.listLedgerEntries(accountId);
  }
}
