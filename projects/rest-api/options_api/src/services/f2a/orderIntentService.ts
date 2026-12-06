import {UNCONFIGURED_SHARED_PERSISTENCE,type SharedPersistencePort,type ListedOrder,type OrderListScope} from './sharedPersistencePort.js';
import { cashCentsFromStored } from './cashRules.js';
import { randomUUID } from 'node:crypto';
import type { BrokerOrderIntent } from '@sixseven/contracts';
import type {
  F2AOrderIntentRepositoryPort,
  F2ACashRepositoryPort,
  F2AAccountRepositoryPort,
} from '../../repositories/f2a/ports.js';
import { OrderIntentCore } from './orderIntentCore.js';

// Las reglas de creación y los errores viven en `orderIntentCore.ts` (sin gestor heredado, OJP-13); se reexportan aquí
// para que los importadores existentes no cambien.
export {
  ClientOrderIdConflictError,
  InsufficientFundsError,
  AccountNotFoundError,
  OrderIntentCore,
} from './orderIntentCore.js';
export type { CreateOrderIntentResult } from './orderIntentCore.js';

/** Servicio LEGADO: añade al núcleo el gestor heredado (importación de cuentas, `saveOrderIntent`, listado combinado). */
export class OrderIntentService extends OrderIntentCore {
  constructor(
    orderRepo: F2AOrderIntentRepositoryPort,
    cashRepo: F2ACashRepositoryPort,
    accountRepo: F2AAccountRepositoryPort,
    clock: () => string = () => new Date().toISOString(),
    idGenerator: () => string = () => randomUUID(),
    private readonly persistence: SharedPersistencePort = UNCONFIGURED_SHARED_PERSISTENCE
  ) {
    super(orderRepo, cashRepo, accountRepo, clock, idGenerator);
  }

  async listCombinedIntents(accountId?: string): Promise<ListedOrder[]> {
    const memory=await this.listIntents(accountId || '');
    let persisted: ListedOrder[]=[];
    try { persisted=await this.persistence.listOrderIntents(accountId); } catch { /* Preserve memory fallback. */ }
    return this.mergeListed(memory,persisted);
  }

  /** Listado con sesión verificada: memoria + SOLO el almacén y el dueño del alcance. Informa si el almacén respondió (nunca un vacío silencioso). */
  async listCombinedIntentsScoped(accountId: string, scope: OrderListScope): Promise<{ items: ListedOrder[]; persistence: 'OK' | 'UNAVAILABLE' }> {
    const memory=await this.listIntents(accountId);
    let persisted: ListedOrder[]=[]; let persistence: 'OK' | 'UNAVAILABLE'='OK';
    try { persisted=await this.persistence.listOrderIntents(accountId, scope); } catch { persistence='UNAVAILABLE'; }
    return { items: this.mergeListed(memory,persisted), persistence };
  }

  private mergeListed(memory: readonly ListedOrder[], persisted: readonly ListedOrder[]): ListedOrder[] {
    const seen=new Set<string>(), combined:ListedOrder[]=[];
    for(const item of [...memory,...persisted]){
      const key=item.clientOrderId || item.id;
      if(key && !seen.has(key)){seen.add(key);combined.push(item);}
    }
    return combined;
  }

  protected override async importMissingAccount(accountId: string, ownerRef: string): Promise<void> {
    try {
      const { DualDatabaseManager } = await import('../../persistence/dualDatabaseManager.js');
      const dbAcc = await DualDatabaseManager.getInstance().getBrokerAccountById(accountId);
      if (dbAcc) {
        const cashCents = cashCentsFromStored(dbAcc.totalCashUSD);
        await this.accountRepo.save({
          id: dbAcc.id,
          userId: ownerRef || 'user-db',
          broker: (dbAcc.broker.includes('WEBULL') ? 'WEBULL' : dbAcc.broker.includes('IBKR') ? 'IBKR' : 'ALPACA') as any,
          accountNumber: dbAcc.accountNumber,
          environment: 'PAPER',
          totalCashCents: cashCents,
          reservedCollateralCents: 0,
          availableFreeCashCents: cashCents,
          isActive: true,
          cashSource: dbAcc.cashSource === 'BROKER' ? 'BROKER' : 'DEFAULT',
        });
      }
    } catch {
      // DB fallback
    }
  }

  protected override async afterCreate(saved: BrokerOrderIntent): Promise<void> {
    try {
      const { DualDatabaseManager } = await import('../../persistence/dualDatabaseManager.js');
      void DualDatabaseManager.getInstance().saveOrderIntent(saved);
    } catch {}
  }
}
